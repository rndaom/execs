import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const script = join(import.meta.dirname, "verify-pinned-huds.mjs");
const offline = `data:text/javascript,${encodeURIComponent(
  'globalThis.fetch = async () => { throw new Error("offline"); };',
)}`;

function leftovers(root, args) {
  const temp = join(root, `temp${args.length}`);
  mkdirSync(temp);
  const run = spawnSync(process.execPath, ["--import", offline, script, ...args], {
    encoding: "utf8",
    env: { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp },
  });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /offline/);
  return readdirSync(temp).filter((name) => name.startsWith("execs-pinned-huds-"));
}

test("a failed run removes its downloads unless asked to keep them", (t) => {
  const root = mkdtempSync(join(tmpdir(), "execs-pinned-huds-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(leftovers(root, []), []);
  assert.equal(leftovers(root, ["--keep"]).length, 1);
});
