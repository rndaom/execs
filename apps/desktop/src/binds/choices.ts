import {
  BIND_GROUPS,
  type BindActionId,
  bindActionById,
  bindActionForCommand,
  bindKeyLabel,
  normalizeBindCommand,
  searchBindActions,
  type validateCustomBind,
} from "../lib/binds-ui";
import { bindName } from "./keys";

/** Something a key can do. */
export type Choice = {
  id: string;
  actionId: BindActionId | "custom";
  label: string;
  command: string;
  /** The keys that do it now. */
  keys: readonly string[];
  /** Typed just now, not something a key does already. */
  typed?: boolean;
};

export type ChoiceGroup = { title: string | null; choices: Choice[] };

/** The keys of every command, by the command as it is compared. */
export function keysByCommand(binds: Readonly<Record<string, string>>): Map<string, string[]> {
  const keys = new Map<string, string[]>();
  for (const [key, command] of Object.entries(binds)) {
    const name = normalizeBindCommand(command);
    keys.set(name, [...(keys.get(name) ?? []), key]);
  }
  return keys;
}

/**
 * Everything a key can do, by kind, and with a search the closest names first.
 * A search that is a command itself offers that command as well.
 */
export function findChoices(
  term: string,
  binds: Readonly<Record<string, string>>,
  typed: ReturnType<typeof validateCustomBind>,
  { byKey = false }: { byKey?: boolean } = {},
): ChoiceGroup[] {
  const search = term.trim().toLowerCase();
  const keys = keysByCommand(binds);
  const keysOf = (command: string) => keys.get(normalizeBindCommand(command)) ?? [];
  const choice = (id: BindActionId): Choice[] => {
    const action = bindActionById(id);
    return action
      ? [
          {
            id,
            actionId: id,
            label: action.label,
            command: action.command,
            keys: keysOf(action.command),
          },
        ]
      : [];
  };
  const commands: Choice[] = [];
  const used = new Set<string>();
  for (const [key, command] of Object.entries(binds)) {
    const name = normalizeBindCommand(command);
    if (key === "escape" || used.has(name) || bindActionForCommand(command)) continue;
    used.add(name);
    commands.push({
      id: `command:${name}`,
      actionId: "custom",
      label: bindName(command),
      command,
      keys: keysOf(command).filter((other) => other !== "escape"),
    });
  }
  if (!search) {
    return [
      ...BIND_GROUPS.map(({ title, ids }) => ({ title, choices: ids.flatMap(choice) })),
      { title: "Commands", choices: commands },
    ].filter(({ choices }) => choices.length > 0);
  }

  const words = search.split(/\s+/);
  const rank = ({ label, keys }: Choice) => {
    const name = label.toLowerCase();
    if (byKey && keys.some((key) => bindKeyLabel(key).toLowerCase() === search || key === search))
      return 0;
    if (name.startsWith(search)) return 1;
    return words.every((word) => name.includes(word)) ? 2 : 3;
  };
  const found = [
    ...[
      ...searchBindActions(term, (id) => (byKey ? choice(id).flatMap(({ keys }) => keys) : [])),
    ].flatMap(choice),
    ...commands.filter(({ label, command, keys }) => {
      const text = [
        label,
        command,
        ...(byKey ? keys.flatMap((key) => [key, bindKeyLabel(key)]) : []),
      ]
        .join(" ")
        .toLowerCase();
      return words.every((word) => text.includes(word));
    }),
  ].sort((a, b) => rank(a) - rank(b));
  const known = !typed.findings.some(({ ruleId }) => ruleId === "unknown-command");
  const command = term.trim();
  const same = normalizeBindCommand(command);
  if (
    !typed.problem &&
    (known || found.length === 0) &&
    !found.some((entry) => normalizeBindCommand(entry.command) === same)
  ) {
    const own: Choice = {
      id: "typed",
      actionId: bindActionForCommand(command)?.id ?? "custom",
      label: command,
      command,
      keys: [],
      typed: true,
    };
    // Longer commands that start the same way come after it, actions before.
    const actions = found.filter(({ actionId }) => actionId !== "custom").length;
    if (actions === 0) found.unshift(own);
    else found.push(own);
  }
  return found.length > 0 ? [{ title: null, choices: found }] : [];
}
