import { useEffect, useState } from "react";
import type { DeadlockConfigImportReview } from "../../lib/bridge";
import { withoutPerfImport, withPerfImport } from "../../lib/deadlock-perf-ui";
import { formatDeadlockBytes } from "../../lib/deadlock-ui";
import {
  Panel,
  PanelFoot,
  PanelGroup,
  PanelItem,
  PanelRows,
  PanelSwitch,
} from "../../scene/panel/Panel";
import type { DeadlockPanelHost } from "./host";

const plural = (count: number, one: string, more: string) => `${count} ${count === 1 ? one : more}`;

/** What someone's config or pack brings, before it goes into the profile. */
export function ConfigImport({
  host,
  review,
  profileId,
  onClose,
}: {
  host: DeadlockPanelHost;
  review: DeadlockConfigImportReview;
  /** The profile it was opened for; it goes into no other. */
  profileId: string;
  onClose: () => void;
}) {
  const { api, blocked, write } = host;
  const { draft, replace } = host.performance;
  const packs = review.packVpks ?? [];
  const convars = Object.entries(review.extraConvars);
  const [chosen, setChosen] = useState(() => packs.map(({ archivePath }) => archivePath));
  const [extra, setExtra] = useState(false);
  const [going, setGoing] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const settings = review.matchedSettings.length;
  const nothing = settings === 0 && chosen.length === 0 && !extra;

  const bring = async () => {
    const extras = extra ? review.extraConvars : {};
    if (chosen.length === 0) {
      replace(withPerfImport(draft, review.overridesPatch, extras), review.fileName);
      onClose();
      return;
    }
    const before = draft;
    let added: string[] = [];
    setGoing(true);
    const made = write(
      async () => {
        // Mods can have come while this waited for its turn.
        const had = (await api.getDeadlockProfileDetail())?.mods.map(({ id }) => id) ?? [];
        const next = await api.applyDeadlockConfigImport(
          review.overridesPatch,
          extras,
          review.packStagingId,
          chosen,
          profileId,
        );
        // A write also takes in what the player put into the game's folder; that stays.
        added = next.mods
          .filter(({ id, source }) => !had.includes(id) && source.kind !== "external")
          .map(({ id }) => id);
      },
      {
        success: `${review.fileName} imported`,
        failure: `Could not import ${review.fileName}`,
        pending: "Importing…",
      },
    );
    host.undo({
      label: review.fileName,
      made,
      undo: () =>
        write(
          async () => {
            let now = await api.getDeadlockProfileDetail();
            if (!now) return null;
            // One can be gone already, by hand or by an Undo that stopped halfway.
            for (const id of added)
              if (now.mods.some((mod) => mod.id === id))
                now = await api.removeDeadlockMod(id, profileId);
            await api.setDeadlockPerfConfig(
              withoutPerfImport(now.performance, before, review.overridesPatch, extras),
              profileId,
            );
          },
          { success: `${review.fileName} removed`, failure: "Could not take the import back" },
        ),
    });
    if (await made) onClose();
    else setGoing(false);
  };

  const left = [
    { name: "Deadlock doesn't allow", keys: review.blockedConvars },
    { name: "Yours stay", keys: review.skippedHardwareKeys },
    { name: "Do nothing in Deadlock", keys: review.ignoredKeys },
  ].filter(({ keys }) => keys.length > 0);
  const allChosen = chosen.length === packs.length;
  return (
    <Panel
      key="import"
      title="Import"
      back="Back to Graphics"
      onBack={onClose}
      foot={
        <PanelFoot
          name={review.fileName}
          note={
            [
              settings > 0 ? plural(settings, "setting", "settings") : null,
              chosen.length > 0 ? plural(chosen.length, "mod", "mods") : null,
              extra ? plural(convars.length, "ConVar", "ConVars") : null,
            ]
              .filter(Boolean)
              .join(", ") || "Nothing chosen"
          }
        >
          <button
            type="button"
            className="btn btn-primary"
            disabled={blocked !== null || nothing || going}
            title={blocked ?? undefined}
            onClick={() => void bring()}
          >
            Import
          </button>
        </PanelFoot>
      }
    >
      {settings > 0 ? (
        <PanelGroup title="Settings">
          <PanelRows testId="import-settings">
            {review.matchedSettings.map((item) => (
              <PanelItem
                key={`${item.targetFile}:${item.settingId}`}
                name={item.label}
                note={item.currentValue}
                end={<span className="tnum text-[13px]">{item.importedValue}</span>}
              />
            ))}
          </PanelRows>
        </PanelGroup>
      ) : packs.length === 0 && convars.length === 0 ? (
        <p className="panel-note">There is nothing in it that execs knows.</p>
      ) : null}
      {packs.length > 0 ? (
        <PanelGroup
          title="Mods"
          action={
            packs.length > 1 ? (
              <button
                type="button"
                className="panel-link"
                onClick={() =>
                  setChosen(allChosen ? [] : packs.map(({ archivePath }) => archivePath))
                }
              >
                {allChosen ? "None" : "All"}
              </button>
            ) : null
          }
        >
          {packs.map(({ archivePath, title, filesCount, bytes }) => (
            <PanelSwitch
              key={archivePath}
              label={title}
              note={`${plural(filesCount, "file", "files")}, ${formatDeadlockBytes(bytes)}`}
              on={chosen.includes(archivePath)}
              disabled={going}
              onChange={(on) =>
                setChosen((now) =>
                  on ? [...now, archivePath] : now.filter((path) => path !== archivePath),
                )
              }
            />
          ))}
        </PanelGroup>
      ) : null}
      {convars.length > 0 ? (
        <PanelGroup title="Extra ConVars">
          <PanelSwitch
            label={`Import ${plural(convars.length, "ConVar", "ConVars")} too`}
            on={extra}
            disabled={going}
            onChange={setExtra}
          />
          <PanelRows>
            {convars.map(([name, value]) => (
              <PanelItem key={name} name={name} note={value} />
            ))}
          </PanelRows>
        </PanelGroup>
      ) : null}
      {left.length > 0 || review.pgiSectionWarnings.length > 0 ? (
        <PanelGroup title="Left out">
          {review.pgiSectionWarnings.map((warning) => (
            <p key={warning} className="panel-note">
              {warning}
            </p>
          ))}
          {left.map(({ name, keys }) => (
            <p key={name} className="panel-note break-words">
              {name}: {keys.join(", ")}
            </p>
          ))}
        </PanelGroup>
      ) : null}
    </Panel>
  );
}
