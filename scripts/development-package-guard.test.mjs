import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import {
  assertDebianBundledBinary,
  assertDevelopmentHost,
  developmentPublicFixture,
  developmentPublicRelease,
  developmentTransition,
  developmentVersions,
  prepareUnsignedConfig,
  regularFile,
  requireContained,
  selectDevelopmentPublicPackage,
  selectPublicPackage,
  sha256,
  unsignedConfig,
  verifyPublicPackage,
} from "./development-package-guard.mjs";

import {
  candidateSwitchReviewPending,
  DevelopmentPackageSession,
  ownedDialogDismissal,
  selectOwnedDialog,
  verifyAppImageMount,
  waitForDialogState,
  waitForOwnedDialogDismissal,
} from "./development-package-native.mjs";
import {
  assertNoPlayerProcesses,
  candidateName,
  finishPackageCase,
} from "./development-package-smoke.mjs";

test("Debian package identity accepts only Tauri's bundle marker patch", () => {
  const build = Buffer.from("ELF:before:__TAURI_BUNDLE_TYPE_VAR_UNK:after");
  const packaged = Buffer.from("ELF:before:__TAURI_BUNDLE_TYPE_VAR_DEB:after");
  const proof = assertDebianBundledBinary(build, packaged);
  assert.equal(proof.buildSha256, sha256(build));
  assert.equal(proof.packagedSha256, sha256(packaged));
  assert.equal(proof.markerOffset, "ELF:before:".length);
  assert.throws(() => assertDebianBundledBinary(build, build), /bundle-kind marker/);
  assert.throws(
    () =>
      assertDebianBundledBinary(build, Buffer.from("ELF:before:__TAURI_BUNDLE_TYPE_VAR_APP:after")),
    /bundle-kind marker/,
  );
  const unrelated = Buffer.from(packaged);
  unrelated[0] ^= 1;
  assert.throws(() => assertDebianBundledBinary(build, unrelated), /bundle-kind marker/);
  assert.throws(() => assertDebianBundledBinary(build, packaged.subarray(1)), /size changed/);
  assert.throws(
    () => assertDebianBundledBinary(Buffer.alloc(build.length), packaged),
    /lacks Tauri/,
  );
  const duplicate = Buffer.concat([build, build]);
  assert.throws(
    () => assertDebianBundledBinary(duplicate, Buffer.concat([packaged, packaged])),
    /Ambiguous/,
  );
});

function fixture(fn) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "execs-development-guard-test-")));
  try {
    fn(root);
  } finally {
    assert.equal(dirname(root), realpathSync(tmpdir()));
    assert.ok(basename(root).startsWith("execs-development-guard-test-"));
    assert.equal(realpathSync(root), root);
    rmSync(root, { recursive: true, force: true });
  }
}

test("development host gate rejects player hosts, tags, forks and signing secrets before work", () => {
  const env = {
    CI: "true",
    GITHUB_ACTIONS: "true",
    RUNNER_ENVIRONMENT: "github-hosted",
    GITHUB_REPOSITORY: "rndaom/execs",
    RUNNER_TEMP: resolve(tmpdir()),
    GITHUB_REF: "refs/pull/60/merge",
  };
  assertDevelopmentHost(env, "linux");
  for (const change of [
    { CI: "false" },
    { GITHUB_ACTIONS: "false" },
    { RUNNER_ENVIRONMENT: "self-hosted" },
    { GITHUB_REPOSITORY: "other/execs" },
    { RUNNER_TEMP: "relative" },
    { GITHUB_REF: "refs/tags/v0.2.0" },
    { TAURI_SIGNING_PRIVATE_KEY: "test-only-not-a-key" },
    { TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "test-password" },
  ])
    assert.throws(() => assertDevelopmentHost({ ...env, ...change }, "linux"));
  assert.throws(() => assertDevelopmentHost(env, "win32"), /Linux only/);
});

test("unsigned configuration is a fresh contained file and cannot reuse or redirect a destination", () =>
  fixture((root) => {
    const path = prepareUnsignedConfig(root);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), unsignedConfig);
    assert.throws(() => prepareUnsignedConfig(root));
    assert.throws(() => requireContained(root, root));
    assert.throws(() => requireContained(root, join(root, "..", "elsewhere")));
    const target = join(root, "target");
    mkdirSync(target);
    const link = join(root, "linked");
    symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => prepareUnsignedConfig(link), /redirected/);
  }));

test("development version rehearsal uses actual repository history without changing it", () =>
  fixture((root) => {
    const repository = resolve(".");
    const original = readFileSync(join(repository, "CHANGELOG.md"));
    const versions = developmentVersions(repository, root);
    assert.equal(`v${versions.publicVersion}`, developmentPublicFixture.exporterTag);
    assert.equal(
      versions.version,
      JSON.parse(readFileSync(join(repository, "apps/desktop/package.json"))).version,
    );
    assert.equal(versions.historySha256, sha256(original));
    assert.ok(readFileSync(join(repository, "CHANGELOG.md")).equals(original));
    assert.ok(
      readFileSync(join(root, "version-inputs/CHANGELOG.md"), "utf8").includes(
        `## [${versions.version}]`,
      ),
    );
  }));

function release(kind = "deb", version = "0.1.8") {
  const name = `execs_${version}_amd64.${kind === "deb" ? "deb" : "AppImage"}`;
  return {
    tagName: `v${version}`,
    isDraft: false,
    isPrerelease: false,
    publishedAt: "2026-09-21T02:26:18Z",
    assets: [name, `${name}.sig`].map((name) => ({
      name,
      size: 100,
      url: `https://github.com/rndaom/execs/releases/download/v${version}/${name}`,
    })),
  };
}

test("public package selection binds exact version, public state, signature and asset origin", () => {
  for (const kind of ["appimage", "deb"]) {
    const value = release(kind);
    assert.equal(selectPublicPackage(value, "0.1.8", kind).artifact.name, value.assets[0].name);
    for (const patch of [
      { isDraft: true },
      { isPrerelease: true },
      { tagName: "v0.1.7" },
      { publishedAt: "" },
      { assets: value.assets.slice(0, 1) },
      { assets: [...value.assets, value.assets[0]] },
      {
        assets: value.assets.map((asset) => ({
          ...asset,
          url: asset.url.replace("github.com", "example.com"),
        })),
      },
      { assets: value.assets.map((asset) => ({ ...asset, url: `${asset.url}?mutable=true` })) },
      { assets: value.assets.map((asset) => ({ ...asset, size: 0 })) },
    ])
      assert.throws(() => selectPublicPackage({ ...value, ...patch }, "0.1.8", kind));
  }
});

test("package authenticity refuses tampered downloaded bytes before any executable use", () =>
  fixture((root) => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const bytes = Buffer.from("authored test package bytes");
    const id = Buffer.alloc(8, 7);
    const signature = sign(null, bytes, privateKey);
    const comment = "timestamp:1";
    const encodedSignature = Buffer.from(
      `untrusted comment: test\n${Buffer.concat([Buffer.from("Ed"), id, signature]).toString("base64")}\ntrusted comment: ${comment}\n${sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey).toString("base64")}\n`,
    ).toString("base64");
    const key = publicKey.export({ type: "spki", format: "der" }).subarray(-32);
    const encodedKey = Buffer.from(
      `untrusted comment: test\n${Buffer.concat([Buffer.from("Ed"), id, key]).toString("base64")}\n`,
    ).toString("base64");
    const selected = {
      kind: "deb",
      artifact: { name: "fixture.deb", size: bytes.length },
      signature: { name: "fixture.deb.sig", size: Buffer.byteLength(encodedSignature) },
    };
    writeFileSync(join(root, "fixture.deb"), bytes);
    writeFileSync(join(root, "fixture.deb.sig"), encodedSignature);
    assert.equal(verifyPublicPackage(root, selected, encodedKey).signatureVerified, true);
    writeFileSync(join(root, "fixture.deb"), Buffer.alloc(bytes.length, 1));
    assert.throws(() => verifyPublicPackage(root, selected, encodedKey), /signature is invalid/);
    assert.throws(() => regularFile(join(root, "fixture.deb"), 2), /size/);
  }));

const mainWindow = {
  id: 100,
  pid: 700,
  title: "execs",
  deleteProtocol: true,
  mapState: 2,
  windowClass: 1,
  overrideRedirect: false,
  parent: 1,
  root: 1,
  transientFor: null,
  geometry: { width: 1200, height: 800 },
};
const gtkDialog = { ...mainWindow, id: 123, title: "Export profile", transientFor: 100 };
const observe = (windows) => ({
  pid: 700,
  windows,
  treeWindowIds: [1, ...windows.map(({ id }) => id)],
});

test("GTK dialog selection requires one viewable owned input window and retained main", () => {
  assert.equal(selectOwnedDialog(observe([mainWindow, gtkDialog]), 700, "Export profile").id, 123);
  assert.throws(() => selectOwnedDialog(observe([mainWindow, gtkDialog]), 701, "Export profile"));
  assert.throws(() => selectOwnedDialog(observe([mainWindow, gtkDialog]), 700, "Import profile"));
  assert.throws(() => selectOwnedDialog(observe([gtkDialog]), 700, "Export profile"));
  for (const patch of [
    { pid: 701 },
    { id: -1 },
    { deleteProtocol: false },
    { mapState: 0 },
    { mapState: 1 },
    { mapState: undefined },
    { windowClass: 2 },
    { overrideRedirect: true },
    { root: 2 },
    { parent: 100 },
    { transientFor: 999 },
    { geometry: { width: 0, height: 800 } },
  ])
    assert.throws(() =>
      selectOwnedDialog(observe([mainWindow, { ...gtkDialog, ...patch }]), 700, "Export profile"),
    );
  assert.throws(() =>
    selectOwnedDialog(
      observe([mainWindow, gtkDialog, { ...gtkDialog, id: 124 }]),
      700,
      "Export profile",
    ),
  );
  assert.throws(() =>
    selectOwnedDialog(observe([mainWindow, gtkDialog, gtkDialog]), 700, "Export profile"),
  );
  assert.throws(() =>
    selectOwnedDialog(
      observe([mainWindow, gtkDialog, { ...gtkDialog, id: 124, title: "Overwrite?" }]),
      700,
      "Export profile",
    ),
  );
});

test("hidden GTK instances cannot receive input or make one visible dialog ambiguous", () => {
  const hidden = { ...gtkDialog, id: 124, mapState: 0 };
  assert.equal(
    selectOwnedDialog(observe([mainWindow, hidden]), 700, "Export profile", { allowAbsent: true }),
    null,
  );
  assert.equal(
    selectOwnedDialog(observe([mainWindow, hidden, gtkDialog]), 700, "Export profile").id,
    gtkDialog.id,
  );
});

test("GTK response accepts observed unmapping or full-tree absence, not mere filtered absence", () => {
  const initial = selectOwnedDialog(observe([mainWindow, gtkDialog]), 700, "Export profile");
  assert.equal(ownedDialogDismissal(observe([mainWindow, gtkDialog]), 700, initial), null);
  assert.deepEqual(
    ownedDialogDismissal(observe([mainWindow, { ...gtkDialog, mapState: 0 }]), 700, initial),
    { state: "unmapped", dialogId: 123, mainWindowId: 100 },
  );
  assert.deepEqual(ownedDialogDismissal(observe([mainWindow]), 700, initial), {
    state: "absent-from-observed-tree",
    dialogId: 123,
    mainWindowId: 100,
  });
  assert.throws(
    () =>
      ownedDialogDismissal(
        { ...observe([mainWindow]), treeWindowIds: [1, 100, 123] },
        700,
        initial,
      ),
    /remains in tree without verified ownership/,
  );
  for (const patch of [
    { mapState: 1 },
    { mapState: undefined },
    { mapState: 0, pid: 701 },
    { mapState: 0, title: "Different dialog" },
    { mapState: 0, deleteProtocol: false },
    { mapState: 0, windowClass: 2 },
    { mapState: 0, transientFor: null },
  ])
    assert.throws(() =>
      ownedDialogDismissal(observe([mainWindow, { ...gtkDialog, ...patch }]), 700, initial),
    );
});

test("GTK dismissal refuses main-window loss/replacement or another visible dialog", () => {
  const initial = selectOwnedDialog(observe([mainWindow, gtkDialog]), 700, "Export profile");
  for (const windows of [
    [],
    [{ ...mainWindow, mapState: 0 }],
    [{ ...mainWindow, id: 101 }],
    [mainWindow, { ...gtkDialog, id: 124 }],
    [mainWindow, { ...gtkDialog, mapState: 0 }, { ...gtkDialog, id: 124, title: "Error" }],
  ])
    assert.throws(() => ownedDialogDismissal(observe(windows), 700, initial));
  assert.throws(() =>
    ownedDialogDismissal(observe([mainWindow]), 700, { ...initial, mapState: 0 }),
  );
  for (const patch of [
    { treeWindowIds: undefined },
    { treeWindowIds: [1, 100, 100] },
    { treeWindowIds: [1] },
  ])
    assert.throws(() => ownedDialogDismissal({ ...observe([mainWindow]), ...patch }, 700, initial));
});

test("GTK state polling settles real transitions and does not swallow ownership failures", async () => {
  const initial = selectOwnedDialog(observe([mainWindow, gtkDialog]), 700, "Export profile");
  let reads = 0;
  const snapshots = [
    observe([mainWindow, gtkDialog]),
    observe([mainWindow, { ...gtkDialog, mapState: 0 }]),
  ];
  const result = await waitForDialogState(
    "GTK response",
    () => snapshots[reads++],
    (value) => ownedDialogDismissal(value, 700, initial),
    { pause: async () => {} },
  );
  assert.equal(result.state, "unmapped");
  assert.equal(reads, 2);
  reads = 0;
  await assert.rejects(
    waitForDialogState(
      "GTK response",
      () => {
        reads++;
        return observe([mainWindow, { ...gtkDialog, pid: 701 }]);
      },
      (value) => ownedDialogDismissal(value, 700, initial),
      { pause: async () => assert.fail("Ownership errors must not be retried") },
    ),
    /foreign process/,
  );
  assert.equal(reads, 1);
});

test("GTK state polling times out a still-viewable dialog", async () => {
  const initial = selectOwnedDialog(observe([mainWindow, gtkDialog]), 700, "Export profile");
  let time = 0;
  await assert.rejects(
    waitForDialogState(
      "GTK response",
      () => observe([mainWindow, gtkDialog]),
      (value) => ownedDialogDismissal(value, 700, initial),
      { timeout: 2, now: () => time++, pause: async () => {} },
    ),
    /Timed out: GTK response/,
  );
  time = 0;
  assert.equal(
    await waitForDialogState(
      "GTK response",
      () => observe([mainWindow, gtkDialog]),
      (value) => ownedDialogDismissal(value, 700, initial),
      { timeout: 2, now: () => time++, pause: async () => {}, allowTimeout: true },
    ),
    null,
  );
});

test("a retained import dialog gets one guarded Return retry", async () => {
  const importDialog = { ...gtkDialog, title: "Import profile" };
  const initial = selectOwnedDialog(observe([mainWindow, importDialog]), 700, "Import profile");
  let presses = 1;
  let retryCalls = 0;
  const waits = [];
  const wait = async (_label, inspect, decide, options) => {
    waits.push(options);
    return options?.allowTimeout ? null : decide(inspect());
  };
  const result = await waitForOwnedDialogDismissal(
    700,
    initial,
    () => observe([mainWindow, { ...importDialog, mapState: presses === 2 ? 0 : 2 }]),
    () => {
      retryCalls++;
      presses++;
    },
    { wait },
  );
  assert.deepEqual(result, {
    dismissal: { state: "unmapped", dialogId: 123, mainWindowId: 100 },
    returnPresses: 2,
  });
  assert.equal(retryCalls, 1);
  assert.equal(waits.length, 2);
  assert.deepEqual(waits[0], { timeout: 5_000, allowTimeout: true });
  assert.equal(waits[1], undefined);
});

test("a dismissed import or export dialog never receives a second Return", async () => {
  for (const title of ["Import profile", "Export profile"]) {
    const current = { ...gtkDialog, title };
    const initial = selectOwnedDialog(observe([mainWindow, current]), 700, title);
    let retries = 0;
    const result = await waitForOwnedDialogDismissal(
      700,
      initial,
      () => observe([mainWindow, { ...current, mapState: 0 }]),
      () => retries++,
      { wait: async (_label, inspect, decide) => decide(inspect()) },
    );
    assert.equal(result.dismissal.state, "unmapped");
    assert.equal(result.returnPresses, 1);
    assert.equal(retries, 0);
  }
});

test("import Return retry refuses a changed dialog and never masks an undismissed one", async () => {
  const importDialog = { ...gtkDialog, title: "Import profile" };
  const initial = selectOwnedDialog(observe([mainWindow, importDialog]), 700, "Import profile");
  let retryCalls = 0;
  const retry = () => retryCalls++;
  const timedOutFirst = async (_label, _inspect, _decide, options) => {
    if (options?.allowTimeout) return null;
    throw new Error("Timed out: still viewable after retry");
  };
  await assert.rejects(
    waitForOwnedDialogDismissal(
      700,
      initial,
      () => observe([mainWindow, { ...importDialog, id: 124 }]),
      retry,
      { wait: timedOutFirst },
    ),
    /Another visible owned window/,
  );
  assert.equal(retryCalls, 0);
  await assert.rejects(
    waitForOwnedDialogDismissal(700, initial, () => observe([mainWindow, importDialog]), retry, {
      wait: timedOutFirst,
    }),
    /Timed out: still viewable after retry/,
  );
  assert.equal(retryCalls, 1);
});

test("configuration entrypoint refuses a local host before creating any file", () => {
  const result = spawnSync(
    process.execPath,
    [resolve("scripts/development-package-guard.mjs"), "--prepare"],
    { env: { ...process.env, CI: "false" }, encoding: "utf8", timeout: 5_000 },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /implements Linux only|requires CI/);
});

test("runtime entrypoint refuses a player host before package or native commands", () => {
  const result = spawnSync(process.execPath, [resolve("scripts/development-package-smoke.mjs")], {
    env: { ...process.env, CI: "false" },
    encoding: "utf8",
    timeout: 5_000,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /implements Linux only|requires CI/);
});

test("candidate and process selection refuses ambiguity, wrong revision and player processes", () => {
  assert.equal(
    candidateName(["execs_0.2.0_amd64.deb", "execs_0.1.8_amd64.deb"], "0.2.0", "deb"),
    "execs_0.2.0_amd64.deb",
  );
  assert.throws(() => candidateName(["execs_0.1.8_amd64.deb"], "0.2.0", "deb"));
  assert.throws(() =>
    candidateName(["execs_0.2.0_amd64.deb", "execs_0.2.0_amd64.deb"], "0.2.0", "deb"),
  );
  assertNoPlayerProcesses("node\nWebKitWebProcess\n");
  for (const processName of ["execs", "steam", "tf_linux64", "tf_win64.exe"])
    assert.throws(() => assertNoPlayerProcesses(`node\n ${processName}\n`));
});

test("normal AppImage identity requires its exact private read-only FUSE mount", () => {
  const path = "/owned/tmp/.mount_execs123/usr/bin/execs";
  const line =
    "100 24 0:45 / /owned/tmp/.mount_execs123 ro,nosuid,nodev - fuse.AppImage execs ro,user_id=1001";
  assert.equal(verifyAppImageMount(path, "/owned/tmp", line).filesystem, "fuse.AppImage");
  for (const changed of [
    line.replace("fuse.AppImage", "ext4"),
    line.replace("ro,nosuid,nodev", "rw,nosuid,nodev"),
    line.replace(".mount_execs123", ".mount_other"),
    `${line}\n${line}`,
  ])
    assert.throws(() => verifyAppImageMount(path, "/owned/tmp", changed));
  assert.throws(() =>
    verifyAppImageMount("/owned/tmp/extracted/usr/bin/execs", "/owned/tmp", line),
  );
  assert.throws(() => verifyAppImageMount(path, "/different/tmp", line));
});

test("failed native work retains its original failure and still detects post-cleanup corruption", async () => {
  const original = new Error("native selector unavailable");
  const cleanup = new AggregateError([new Error("driver cleanup failed")], "cleanup wrapper");
  const row = {};
  const events = [];
  const expected = Buffer.from("original fixture payload");
  const actual = Buffer.from(expected);
  const error = await finishPackageCase({
    primaryError: original,
    row,
    cleanup: () => {
      events.push("cleanup");
      actual[0] ^= 1;
      throw cleanup;
    },
    compare: () => {
      events.push("compare");
      assert.deepEqual(actual, expected, "fixture corruption");
    },
    save: () => {
      events.push("save");
      assert.equal(row.status, "failed");
    },
  });
  assert.ok(error instanceof AggregateError);
  assert.equal(error.cause, original);
  assert.equal(error.errors[0], original);
  assert.equal(error.errors[1], cleanup);
  assert.match(error.errors[2].message, /fixture corruption/);
  assert.deepEqual(events, ["cleanup", "compare", "save"]);
  assert.deepEqual(
    row.finalization.map(({ status }) => status),
    ["failed", "failed"],
  );
  assert.match(row.finalization[0].causes[0], /driver cleanup failed/);
});

test("successful native work cannot mask cleanup, comparison or evidence-write failure", async () => {
  for (const failedStage of ["cleanup", "compare", "save"]) {
    const failure = new Error(failedStage);
    const events = [];
    const action = (stage) => () => {
      events.push(stage);
      if (stage === failedStage) throw failure;
    };
    const row = {};
    assert.equal(
      await finishPackageCase({
        row,
        cleanup: action("cleanup"),
        compare: action("compare"),
        save: action("save"),
      }),
      failure,
    );
    assert.equal(row.status, "failed");
    assert.deepEqual(events, ["cleanup", "compare", "save"]);
  }
  const row = {};
  assert.equal(
    await finishPackageCase({ row, cleanup: () => {}, compare: () => {}, save: () => {} }),
    undefined,
  );
  assert.equal(row.status, "passed");
});

test("driver cleanup reports an unexplained close failure without a native process", async () => {
  const report = { checks: [] };
  const session = new DevelopmentPackageSession({ report });
  const failure = new Error("driver unavailable");
  session.driver = {
    close: async () => {
      throw failure;
    },
  };
  await assert.rejects(
    session.stop(),
    (error) => error instanceof AggregateError && error.errors[0] === failure,
  );
  assert.equal(report.checks[0].nativeAlreadyExited, false);
  assert.match(report.checks[0].error, /driver unavailable/);
  await session.stop();
});

test("development transitions distinguish same-version replacement and refuse downgrade", () => {
  assert.equal(developmentTransition("0.2.1", "0.2.1"), "same-version-replacement");
  assert.equal(developmentTransition("0.2.1", "0.2.2"), "upgrade");
  assert.equal(developmentTransition("0.2.1", "0.3.0"), "upgrade");
  assert.equal(developmentTransition("0.2.1", "0.2.1+1"), "upgrade");
  assert.throws(() => developmentTransition("0.2.1", "0.2.0"), /downgrade/);
  assert.throws(() => developmentTransition("0.2.1+2", "0.2.1+1"), /downgrade/);
});

test("development Linux baseline pins current public assets and refuses metadata drift", () => {
  const version = developmentPublicFixture.exporterTag.slice(1);
  assert.equal(developmentPublicRelease.tagName, "v0.3.0");
  assert.equal(developmentPublicRelease.publishedAt, "2026-11-15T21:03:07Z");
  assert.equal(
    developmentPublicRelease.exporterRevision,
    "e1eb7148aecc8f6c42114451681a22172f347f68",
  );
  for (const kind of ["appimage", "deb"]) {
    const pins = developmentPublicRelease.packages[kind];
    const value = {
      tagName: developmentPublicFixture.exporterTag,
      isDraft: false,
      isPrerelease: false,
      publishedAt: developmentPublicRelease.publishedAt,
      assets: [pins.artifact, pins.signature].map((p) => ({
        name: p.name,
        size: p.bytes,
        digest: `sha256:${p.sha256}`,
        url: `https://github.com/rndaom/execs/releases/download/v${version}/${p.name}`,
      })),
    };
    assert.equal(
      selectDevelopmentPublicPackage(value, version, kind).artifact.name,
      pins.artifact.name,
    );
    for (const edit of [
      (r) => {
        r.tagName = "v0.2.2";
      },
      (r) => {
        r.tagName = "v0.3.1";
      },
      (r) => {
        r.isDraft = true;
      },
      (r) => {
        r.isPrerelease = true;
      },
      (r) => {
        r.assets[0].size += 1;
      },
      (r) => {
        r.assets[0].digest = `sha256:${"0".repeat(64)}`;
      },
      (r) => {
        r.assets[1].digest = `sha256:${"0".repeat(64)}`;
      },
      (r) => {
        r.publishedAt = "2026-09-29T00:00:00Z";
      },
    ]) {
      const changed = structuredClone(value);
      edit(changed);
      assert.throws(() => selectDevelopmentPublicPackage(changed, version, kind));
    }
  }
});

test("candidate switch requires the active profile and exact native pending-review outcome", () => {
  const ready = {
    native: true,
    profile: "Package smoke - active",
    switchDetail:
      "Launch options not written to Steam; review them in Launch before updating Steam.",
  };
  assert.equal(candidateSwitchReviewPending(ready, ready.profile), true);
  for (const state of [
    null,
    { ...ready, native: false },
    { ...ready, profile: "Another profile" },
    { ...ready, switchDetail: null },
    { ...ready, switchDetail: "Applying profile" },
    {
      ...ready,
      switchDetail: "No Steam account config was found, so the launch options were not written.",
    },
    { ...ready, switchDetail: "Launch options written to Steam." },
    { ...ready, switchDetail: `${ready.switchDetail} Unexpected error` },
  ]) {
    assert.equal(candidateSwitchReviewPending(state, ready.profile), false);
  }
});

test("native switch flow records deferred Steam sync before the disk checkpoint", async () => {
  const report = { checks: [] };
  const session = new DevelopmentPackageSession({ report });
  const clicks = [];
  const captures = [];
  session.driver = {
    click: async (...args) => clicks.push(args),
    read: async () => ({
      native: true,
      profile: "Imported profile",
      switchDetail:
        "Launch options not written to Steam; review them in Launch before updating Steam.",
    }),
  };
  session.capture = async (label) => captures.push(label);
  await session.switchImported("Imported profile");
  assert.equal(clicks.length, 1);
  assert.match(clicks[0][0], /Switch to profile/);
  assert.deepEqual(report.checks, [
    {
      label: "candidate-switch-outcome",
      expectedProfile: "Imported profile",
      nativeCompletionDetail:
        "Launch options not written to Steam; review them in Launch before updating Steam.",
      steamWriteExpected: "not_requested",
      launchSyncPendingExpected: true,
    },
  ]);
  assert.deepEqual(captures, ["candidate-switch-complete"]);
});

test("a settings page is opened through the list its version has, without a fallback", async () => {
  const open = async (settingsList, missing) => {
    const session = new DevelopmentPackageSession({ settingsList });
    const clicks = [];
    session.driver = {
      click: async (selector) => {
        if (selector === missing) throw new Error("no such element");
        clicks.push(selector);
      },
    };
    await session.openSettings("files");
    return clicks;
  };
  const allSettings = '[data-testid="all-settings"]';
  const files = '[data-testid="settings-tab-files"]';
  assert.deepEqual(await open("sidebar"), [files]);
  assert.deepEqual(await open("all-settings"), [allSettings, files]);
  await assert.rejects(open("all-settings", allSettings), /no such element/);
  await assert.rejects(open(undefined), /Unknown settings list/);
});
