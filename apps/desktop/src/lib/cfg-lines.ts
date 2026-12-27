import {
  clampGameplay,
  defaultGameplay,
  type ManagedCfgScope,
  managedCfgScopeOf,
  parseCvarMap,
  seedGameplay,
} from "./gameplay-ui";
import type { Parts } from "./setting";

/**
 * The cvars the managed cfg has a line for. The others follow `config.cfg`,
 * and taking back the change that added their lines removes the lines again.
 */
export type CfgLines = Readonly<Record<string, true>>;

const LINE = "line ";

const linesFor = (names: string[], scope: ManagedCfgScope): CfgLines =>
  Object.fromEntries(
    names.filter((name) => managedCfgScopeOf(name) === scope).map((name) => [name, true]),
  );

/** The lines of one scope in the managed cfg as it was read. */
export function cfgLines(managedText: string, scope: ManagedCfgScope): CfgLines {
  return linesFor(
    Object.keys(parseCvarMap(managedText)).map((name) => name.toLowerCase()),
    scope,
  );
}

/** What a save writes: a line for every cvar of its scope. */
export function allCfgLines(scope: ManagedCfgScope): CfgLines {
  return linesFor(Object.keys(defaultGameplay()), scope);
}

/** The cvars of a scope that are to have no line. */
export function unsetCvars(lines: CfgLines, scope: ManagedCfgScope): string[] {
  return Object.keys(allCfgLines(scope)).filter((name) => !lines[name]);
}

/** Lines as parts of a setting; they follow the values and are no change of their own. */
export const lineParts = (lines: CfgLines): Parts =>
  Object.fromEntries(Object.keys(lines).map((name) => [LINE + name, true]));

export const isLinePart = (part: string) => part.startsWith(LINE);

export const linesFromParts = (parts: Parts): CfgLines =>
  Object.fromEntries(
    Object.keys(parts)
      .filter(isLinePart)
      .map((part) => [part.slice(LINE.length), true]),
  );

/**
 * `text` without the lines of `unset`. A line stays where the value would be
 * another one without it: TF2 may have saved the newer value to `config.cfg`
 * since. `inherited` is what applies without the managed cfg.
 */
export function withoutLines(
  text: string,
  unset: readonly string[],
  inherited: () => Record<string, string>,
): string {
  if (unset.length === 0) return text;
  const wanted = clampGameplay(seedGameplay(text, {}));
  const left = clampGameplay(seedGameplay("", inherited()));
  const gone = new Set(
    unset.filter((name) => {
      const cvar = name as keyof typeof wanted;
      return wanted[cvar] === left[cvar];
    }),
  );
  return text
    .split("\n")
    .filter((line) => !gone.has(line.split(" ", 1)[0]))
    .join("\n");
}
