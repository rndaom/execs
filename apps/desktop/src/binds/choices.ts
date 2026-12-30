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
  label: string;
  /** The keys that do it now, as they are drawn. */
  keys: readonly string[];
  /** How those are called. */
  names: readonly string[];
  /** Typed just now, not something a key does already. */
  typed?: boolean;
};

export type ChoiceGroup<C extends Choice = Choice> = { title: string | null; choices: C[] };

/** What a check of the typed text as a command says. */
export type TypedCommand = ReturnType<typeof validateCustomBind>;

/** What a search offers, and what there is to say about the typed text as a command. */
export type Found<C extends Choice = Choice> = {
  groups: ChoiceGroup<C>[];
  typed: TypedCommand;
};

export type BindChoice = Choice & { actionId: BindActionId | "custom"; command: string };

/**
 * The closest names first. A search that is a command itself offers that as
 * well: `own` is null when it is one of those found. A search by key offers one
 * that isn't known only when it finds nothing.
 */
export function rankChoices<C extends Choice>(
  term: string,
  found: readonly C[],
  {
    typed,
    own,
    isCommand,
    byKey = false,
  }: { typed: TypedCommand; own: C | null; isCommand: (choice: C) => boolean; byKey?: boolean },
): ChoiceGroup<C>[] {
  const search = term.trim().toLowerCase();
  const words = search.split(/\s+/);
  const rank = ({ label, keys, names }: C) => {
    const name = label.toLowerCase();
    if (byKey && (keys.includes(search) || names.some((key) => key.toLowerCase() === search)))
      return 0;
    if (name.startsWith(search)) return 1;
    return words.every((word) => name.includes(word)) ? 2 : 3;
  };
  const choices = [...found].sort((a, b) => rank(a) - rank(b));
  const known = !typed.findings.some(({ ruleId }) => ruleId === "unknown-command");
  if (own && !typed.problem && (known || !byKey || choices.length === 0)) {
    // Longer commands that start the same way come after it, actions before.
    // One that isn't known, such as an alias, comes last on a key.
    if (known && choices.every(isCommand)) choices.unshift(own);
    else choices.push(own);
  }
  return choices.length > 0 ? [{ title: null, choices }] : [];
}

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
  typed: TypedCommand,
  { byKey = false }: { byKey?: boolean } = {},
): ChoiceGroup<BindChoice>[] {
  const search = term.trim().toLowerCase();
  const keys = keysByCommand(binds);
  const keysOf = (command: string, not?: string) => {
    const its = (keys.get(normalizeBindCommand(command)) ?? []).filter((key) => key !== not);
    return { keys: its, names: its.map(bindKeyLabel) };
  };
  const choice = (id: BindActionId): BindChoice[] => {
    const action = bindActionById(id);
    return action
      ? [
          {
            id,
            actionId: id,
            label: action.label,
            command: action.command,
            ...keysOf(action.command),
          },
        ]
      : [];
  };
  const commands: BindChoice[] = [];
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
      ...keysOf(command, "escape"),
    });
  }
  if (!search) {
    return [
      ...BIND_GROUPS.map(({ title, ids }) => ({ title, choices: ids.flatMap(choice) })),
      { title: "Commands", choices: commands },
    ].filter(({ choices }) => choices.length > 0);
  }

  const words = search.split(/\s+/);
  const found = [
    ...[
      ...searchBindActions(term, (id) => (byKey ? choice(id).flatMap(({ keys }) => keys) : [])),
    ].flatMap(choice),
    ...commands.filter(({ label, command, keys, names }) => {
      const text = [label, command, ...(byKey ? [...keys, ...names] : [])].join(" ").toLowerCase();
      return words.every((word) => text.includes(word));
    }),
  ];
  const command = term.trim();
  const same = normalizeBindCommand(command);
  return rankChoices(term, found, {
    typed,
    own: found.some((entry) => normalizeBindCommand(entry.command) === same)
      ? null
      : {
          id: "typed",
          actionId: bindActionForCommand(command)?.id ?? "custom",
          label: command,
          command,
          keys: [],
          names: [],
          typed: true,
        },
    isCommand: ({ actionId }) => actionId === "custom",
    byKey,
  });
}
