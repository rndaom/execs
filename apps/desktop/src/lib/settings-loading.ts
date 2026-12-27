import type { Api } from "./api";
import { bindsFilePath, syncTrackedBindsFromConfig } from "./binds-ui";
import type { FilesContext, FilesSource, ProfileDetail } from "./bridge";
import { addEditorTextToBudget, editorCfgCandidates } from "./files-limits";
import { gameplayPath, syncGameOptionsFromConfig } from "./gameplay-ui";

export type CfgText = { path: string; text: string; source?: FilesSource };

export type SettingsLoadSnapshot = {
  detail: ProfileDetail | null;
  context: FilesContext | null;
  files: CfgText[];
  inspectedFiles: CfgText[];
  missing: string[];
  incomplete: boolean;
  incompleteReason: string | null;
  comfigState: Awaited<ReturnType<Api["getComfigState"]>>;
  launchOptions: string;
};

/** Read and verify one profile snapshot before the host publishes any pane seeds. */
export async function readSettingsSnapshot(
  api: Api,
  {
    isStale,
    syncBinds,
    bindChanges = {},
  }: {
    isStale: () => boolean;
    syncBinds: boolean;
    /** Keys whose bind TF2 changed in config.cfg during the absorbed session. */
    bindChanges?: Readonly<Record<string, string | null>>;
  },
): Promise<SettingsLoadSnapshot | undefined> {
  const detail = await api.getActiveProfileDetail();
  if (isStale()) return;
  const context = detail ? await api.getFilesContext() : null;
  if (isStale()) return;
  if (context && context.profileId !== detail?.id)
    throw new Error("The profile changed while loading Files.");

  const candidates = editorCfgCandidates(detail?.files ?? []);
  const inspectedFiles: CfgText[] = [];
  let totalBytes = 0;
  const missing: string[] = [];
  let wasLimited = candidates.limited;
  for (const file of candidates.files) {
    let content: Awaited<ReturnType<Api["readProfileFile"]>>;
    try {
      content = await api.readProfileFile(file.path);
    } catch {
      if (isStale()) return;
      missing.push(file.path);
      continue;
    }
    if (isStale()) return;
    if (
      content.source &&
      context &&
      (content.source.profileId !== context.profileId ||
        content.source.root !== context.root ||
        content.source.layer !== context.layer)
    )
      throw new Error("The Files source identity changed during loading.");
    if (content.text === null) {
      if (content.source?.sha256 === null && content.source.librarySha256 !== null) {
        inspectedFiles.push({ path: content.path, text: "", source: content.source });
      }
      missing.push(file.path);
      continue;
    }
    const nextTotal = addEditorTextToBudget(totalBytes, content.text);
    if (nextTotal === null) {
      wasLimited = true;
      break;
    }
    totalBytes = nextTotal;
    inspectedFiles.push({ path: content.path, text: content.text, source: content.source });
  }

  const incomplete = wasLimited || missing.length > 0;
  const incompleteReason = !incomplete
    ? null
    : missing.length > 0
      ? `Could not read settings: ${missing.join(", ")}. Retry before saving CFG settings.`
      : "Some cfg files exceed the editor limits. CFG settings cannot be saved from an incomplete load.";
  const comfigState = await api.getComfigState();
  if (isStale()) return;
  const launchOptions = detail?.launchOptions ?? (await api.getProfileLaunchOptions());
  if (isStale()) return;
  const verified = await api.getActiveProfileDetail();
  if (isStale()) return;
  if (verified?.id !== detail?.id)
    throw new Error("The active profile changed. Retry loading settings.");

  let files = inspectedFiles;
  // Only binds execs already manages follow TF2's config.cfg, and only for keys
  // TF2 changed. A profile without the managed binds file has none, so
  // config.cfg stays in charge of every key.
  if (syncBinds && !incomplete) {
    const bindsPath = bindsFilePath(detail?.layer ?? "comfig");
    const managed = files.find((file) => file.path === bindsPath);
    const synced = managed ? syncTrackedBindsFromConfig(managed.text, bindChanges) : null;
    if (managed && synced !== null && synced !== managed.text) {
      if (!managed.source)
        throw new Error("The Binds source identity is unavailable. Retry loading settings.");
      await api.writeOwnedFile(bindsPath, synced, managed.source);
      if (isStale()) return;
      const refreshed = await api.readProfileFile(bindsPath);
      if (isStale()) return;
      files = files.map((file) =>
        file.path === bindsPath
          ? { path: bindsPath, text: refreshed.text ?? synced, source: refreshed.source }
          : file,
      );
    }
  }

  // The same config.cfg drift can carry Gameplay values changed in TF2's options.
  if (syncBinds && !incomplete) {
    const gameplayFile = gameplayPath(detail?.layer ?? "comfig");
    const managed = files.find((file) => file.path === gameplayFile);
    const config = files.find((file) => file.path.toLowerCase() === "tf/cfg/config.cfg");
    const synced = managed && config ? syncGameOptionsFromConfig(managed.text, config.text) : null;
    if (managed && synced !== null && synced !== managed.text) {
      if (!managed.source)
        throw new Error("The Gameplay source identity is unavailable. Retry loading settings.");
      await api.writeOwnedFile(gameplayFile, synced, managed.source);
      if (isStale()) return;
      const refreshed = await api.readProfileFile(gameplayFile);
      if (isStale()) return;
      files = files.map((file) =>
        file.path === gameplayFile
          ? { path: gameplayFile, text: refreshed.text ?? synced, source: refreshed.source }
          : file,
      );
    }
  }

  return {
    detail,
    context,
    files,
    inspectedFiles,
    missing,
    incomplete,
    incompleteReason,
    comfigState,
    launchOptions,
  };
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** `next` with everything that did not change taken from `now`, or `now` when nothing did. */
export function withUnchanged(
  now: SettingsLoadSnapshot | null,
  next: SettingsLoadSnapshot,
): SettingsLoadSnapshot {
  if (!now) return next;
  const files = (before: CfgText[], after: CfgText[]) => {
    const kept = after.map((file) => {
      const old = before.find(({ path }) => path === file.path);
      return old && same(old, file) ? old : file;
    });
    return kept.length === before.length && kept.every((file, at) => file === before[at])
      ? before
      : kept;
  };
  const merged = Object.fromEntries(
    Object.entries({
      ...next,
      files: files(now.files, next.files),
      inspectedFiles: files(now.inspectedFiles, next.inspectedFiles),
    }).map(([name, value]) => {
      const old = now[name as keyof SettingsLoadSnapshot];
      return [name, same(old, value) ? old : value];
    }),
  ) as SettingsLoadSnapshot;
  return Object.entries(merged).every(
    ([name, value]) => now[name as keyof SettingsLoadSnapshot] === value,
  )
    ? now
    : merged;
}
