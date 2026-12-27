import type { ModRecord, PreloaderStatusPayload } from "../lib/bridge";
import { fileCheckFindings, packCasualNote } from "../lib/mod-audit-ui";
import { PanelGroup, PanelItem, PanelRows } from "../scene/panel/Panel";
import { Alert } from "./ui/Alert";

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * What the installed packs' files mean in game: shared files and mixed models
 * under Custom packs, in one line when there are none, and each pack's Casual
 * note under Casual setup.
 */
export function ModContentAudit({
  payload,
  mods,
  casual = false,
}: {
  payload: PreloaderStatusPayload | null;
  mods: ModRecord[];
  casual?: boolean;
}) {
  const audit = payload?.contentAudit;
  if (!audit) return <p className="panel-note">The installed files could not be checked.</p>;
  if (casual && audit.packs.length === 0) return null;
  const scriptPacks = audit.packs.filter((pack) => pack.soundScripts.length > 0);
  const findings = fileCheckFindings(audit);
  const incomplete =
    audit.incomplete.length > 0 ? (
      <Alert tone="warn" className="my-3">
        <p>
          Some files could not be checked, so there may be more shared files or Casual limits than
          shown here.
        </p>
        <ul className="mt-2 list-disc pl-5">
          {[...new Set(audit.incomplete)].map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      </Alert>
    ) : null;
  const omitted =
    audit.omittedDetails > 0 ? (
      <p className="panel-note">{audit.omittedDetails} more results are not shown.</p>
    ) : null;
  if (!casual && findings === 0)
    return (
      <div data-testid="mod-content-audit">
        <p className="panel-note">
          {audit.incomplete.length
            ? "No shared files among the files that could be checked."
            : "No two packs share a file."}
        </p>
        {incomplete}
        {omitted}
      </div>
    );
  return (
    <PanelGroup title={casual ? "Your packs on Casual" : "File check"}>
      <div data-testid="mod-content-audit">
        {casual ? null : (
          <p className="panel-note tnum">
            {plural(audit.overlaps.length, "shared file", "shared files")} ·{" "}
            {plural(audit.splitModels.length, "mixed model", "mixed models")}
          </p>
        )}
        {incomplete}
        {casual ? (
          <PanelRows>
            {audit.packs.map((pack) => {
              const mod = mods.find((item) => item.pack === pack.pack);
              return (
                <PanelItem
                  key={pack.pack}
                  name={mod?.name ?? pack.pack}
                  note={packCasualNote(pack, mod, payload)}
                />
              );
            })}
          </PanelRows>
        ) : (
          <>
            {audit.overlaps.length > 0 ? (
              <p className="panel-note">
                When packs share a file, TF2 uses the one first alphabetically.
              </p>
            ) : null}
            <PanelRows>
              {audit.overlaps.map((overlap) => (
                <PanelItem
                  key={overlap.path}
                  name={overlap.path}
                  note={
                    overlap.winner
                      ? `TF2 uses ${overlap.winner}. Not used: ${overlap.packs.filter((pack) => pack !== overlap.winner).join(", ")}.`
                      : `Can't tell which one TF2 uses: ${overlap.packs.join(", ")}.`
                  }
                />
              ))}
              {audit.splitModels.map((model) => (
                <PanelItem
                  key={model.model}
                  name={`Model parts from different packs: ${model.model}`}
                  note={
                    <>
                      These parts may not fit together.
                      {model.components.map((component) => (
                        <span className="block" key={component.path}>
                          {component.path}:{" "}
                          {component.winner ?? `unclear (${component.packs.join(", ")})`}
                        </span>
                      ))}
                    </>
                  }
                />
              ))}
              {scriptPacks.map((pack) => (
                <PanelItem
                  key={pack.pack}
                  name={`${pack.pack} replaces TF2's sound scripts`}
                  note={`${pack.soundScripts.join(", ")}. An old copy can silence newer weapons after a TF2 update.`}
                />
              ))}
            </PanelRows>
          </>
        )}
        {omitted}
      </div>
    </PanelGroup>
  );
}
