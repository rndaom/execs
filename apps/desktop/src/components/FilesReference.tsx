import { lookupCommand } from "@execs/cfglint";
import { useEffect, useState } from "react";
import { REFERENCE_REVIEWED, searchCfgCommands } from "../lib/files-reference";
import { PanelFind } from "../scene/panel/Panel";

type FilesReferenceProps = {
  command: string | null;
};

function argumentDetail(argument: {
  name: string;
  type?: string;
  optional?: boolean;
  rest?: boolean;
  values?: readonly string[];
  min?: number;
  max?: number;
}) {
  return [
    argument.type,
    argument.optional ? "optional" : null,
    argument.rest ? "accepts more than one value" : null,
    argument.values ? `choices: ${argument.values.join(", ")}` : null,
    argument.min === undefined ? null : `minimum ${argument.min}`,
    argument.max === undefined ? null : `maximum ${argument.max}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function FilesReference({ command }: FilesReferenceProps) {
  const [commandQuery, setCommandQuery] = useState("");
  const [chosenCommand, setChosenCommand] = useState<{
    name: string;
    cursor: string | null;
  } | null>(null);
  useEffect(() => {
    setChosenCommand((chosen) => (chosen?.cursor === command ? chosen : null));
  }, [command]);
  const name = chosenCommand?.name ?? command;
  const entry = name ? lookupCommand(name) : undefined;
  const commands = searchCfgCommands(commandQuery);

  return (
    <section aria-label="Offline cfg reference" className="files-reference">
      <PanelFind term={commandQuery} placeholder="Search commands" onTerm={setCommandQuery} />
      {commandQuery.trim() ? (
        commands.length ? (
          <ul className="panel-rows">
            {commands.map((match) => (
              <li key={match.name}>
                <button
                  type="button"
                  className="files-command"
                  onClick={() => {
                    setChosenCommand({ name: match.name, cursor: command });
                    setCommandQuery("");
                  }}
                >
                  <code>{match.name}</code>
                  {match.help && <span>{match.help}</span>}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="panel-note">{`Nothing found for "${commandQuery.trim()}".`}</p>
        )
      ) : !name ? (
        <p className="panel-note">
          Place the cursor on a command or search above to see its details.
        </p>
      ) : !entry ? (
        <p className="panel-note">
          No offline details are available for <code>{name}</code>. It may be a custom alias or a
          command from a plugin or a newer game build.
        </p>
      ) : (
        <article aria-label="Command details">
          <h3>
            <code>{entry.name}</code>{" "}
            <small>
              {entry.kind === "cvar" ? "Setting" : entry.kind === "alias" ? "Alias" : "Command"}
            </small>
          </h3>
          <p>{entry.help || "No description is documented in this reference."}</p>
          <dl>
            <div>
              <dt>Syntax</dt>
              <dd>{entry.syntax ? <code>{entry.syntax}</code> : "Not documented"}</dd>
            </div>
            <div>
              <dt>Default</dt>
              <dd>
                {entry.defaultValue === undefined ? (
                  "Not documented"
                ) : (
                  <code>{entry.defaultValue || '""'}</code>
                )}
              </dd>
            </div>
            {entry.value && (
              <div>
                <dt>Value</dt>
                <dd>{argumentDetail(entry.value) || "Value"}</dd>
              </div>
            )}
            <div>
              <dt>Parameters</dt>
              <dd>
                {entry.arguments?.length ? (
                  <ul>
                    {entry.arguments.map((argument) => (
                      <li key={argument.name}>
                        <code>{argument.name}</code>
                        {argumentDetail(argument) && <span> {argumentDetail(argument)}</span>}
                      </li>
                    ))}
                  </ul>
                ) : (
                  "Not documented"
                )}
              </dd>
            </div>
            <div>
              <dt>Availability and restrictions</dt>
              <dd>
                {entry.applicability}
                {entry.flags.length > 0 && <p>Flags: {entry.flags.join(", ")}</p>}
              </dd>
            </div>
            <div>
              <dt>Reference sources</dt>
              <dd>
                {entry.sources.map((source) => (
                  <p key={`${source.url}-${source.revision}`}>
                    {source.description} · {source.revision} · {source.date}
                  </p>
                ))}
              </dd>
            </div>
          </dl>
        </article>
      )}
      <p className="panel-note">Reference from {REFERENCE_REVIEWED}.</p>
    </section>
  );
}
