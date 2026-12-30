import { Check, DotsThree } from "@phosphor-icons/react";
import { type ReactNode, useId, useState } from "react";
import type {
  CatalogAddon,
  ModRecord,
  ModsCatalog,
  ParticleSource,
  PreloaderReport,
  PreloaderStatusPayload,
} from "../lib/bridge";
import { casualState, changedFilesLine, particleOverlaps, particleSubject } from "../lib/casual-ui";
import {
  ADDON_AUTHORS,
  ADDON_BENEFITS,
  ADDON_NAMES,
  canPreferParticleProvider,
  formatModBytes,
  type ModSelection,
  modDomId,
  particleConflicts,
  particleSkipAdvice,
  preferParticleProvider,
  toggleName,
} from "../lib/mods-ui";
import { useTilePictures } from "../lib/pack-pictures";
import { CASUAL_ADDON_PREVIEWS } from "../lib/tf2-previews";
import { PageLine } from "../scene/panel/Page";
import { PanelItem, PanelRows } from "../scene/panel/Panel";
import { ContextMenu, ContextMenuItem, type ContextMenuPosition } from "./ui/ContextMenu";
import { Modal } from "./ui/Modal";
import { Loading } from "./ui/Spinner";
import { Switch } from "./ui/Switch";
import "./casual-setup.css";

const DIRECT_ADDONS = Object.keys(ADDON_NAMES);
const LEGACY_NOTE = "Once off, it can't be turned on again.";

/** The page's one switch, and what is seldom needed. */
export function CasualActions({
  active,
  payload,
  locked,
  canRestore,
  onShow,
  onRestore,
  onOpenRepo,
}: {
  active: boolean;
  payload: PreloaderStatusPayload | null;
  locked: boolean;
  /** Something of this is in TF2 now. */
  canRestore: boolean;
  onShow: (show: boolean) => void;
  onRestore: () => void;
  onOpenRepo: () => void;
}) {
  const [menu, setMenu] = useState<ContextMenuPosition | null>(null);
  const [credits, setCredits] = useState(false);
  const note = useId();
  const on = casualState(payload) !== "off";
  const cost = "TF2 opens a map for a moment when it starts, to load your mods.";
  return (
    <>
      <div className="casual-switch" data-setting="Show mods in Casual" title={cost}>
        <span aria-hidden="true">Show mods in Casual</span>
        <Switch
          label="Show mods in Casual"
          testId="mods-show-in-casual"
          checked={on}
          disabled={locked || !payload || (!on && !payload.status.gameinfoFound)}
          describedBy={note}
          onChange={onShow}
        />
        <span id={note} className="sr-only">
          {cost}
        </span>
      </div>
      <button
        type="button"
        className="casual-more"
        data-testid="mods-casual-more"
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        onClick={(event) => {
          const { right, bottom } = event.currentTarget.getBoundingClientRect();
          setMenu({ x: right - 256, y: bottom + 4 });
        }}
      >
        <DotsThree size={24} weight="bold" aria-hidden="true" />
      </button>
      {menu && active ? (
        <ContextMenu label="Casual setup" position={menu} onClose={() => setMenu(null)}>
          <ContextMenuItem
            data-testid="mods-revert"
            disabled={locked || !canRestore}
            onSelect={() => {
              setMenu(null);
              onRestore();
            }}
          >
            Restore TF2's own files…
          </ContextMenuItem>
          <ContextMenuItem
            data-testid="mods-credits"
            onSelect={() => {
              setMenu(null);
              setCredits(true);
            }}
          >
            Credits
          </ContextMenuItem>
        </ContextMenu>
      ) : null}
      <Modal
        open={credits && active}
        testId="mods-credits-modal"
        title="Credits"
        onClose={() => setCredits(false)}
      >
        <PanelRows>
          {DIRECT_ADDONS.map((id) => (
            <PanelItem key={id} name={ADDON_NAMES[id]} note={`${id} by ${ADDON_AUTHORS[id]}`} />
          ))}
          <PanelItem
            name="Casual setup"
            note={
              <>
                Based on{" "}
                <button type="button" className="panel-link" onClick={onOpenRepo}>
                  casual-pre-loader
                </button>{" "}
                by cueki
              </>
            }
          />
        </PanelRows>
      </Modal>
    </>
  );
}

/** What this game shows in Casual: a picture of each choice, on or off with one click. */
export function CasualSetup({
  payload,
  catalog,
  loading,
  report,
  records,
  sources,
  installed,
  selection,
  locked,
  busy,
  onSelect,
  onPutBack,
}: {
  payload: PreloaderStatusPayload | null;
  catalog: ModsCatalog | null;
  loading: boolean;
  report: PreloaderReport | null;
  records: readonly ModRecord[];
  sources: readonly ParticleSource[];
  /** What is in TF2 now, which keeps a choice that can't be made again in sight. */
  installed: ModSelection;
  selection: ModSelection;
  /** The choices themselves can't change now; Apply has its own lock. */
  locked: boolean;
  busy: boolean;
  onSelect: (change: (current: ModSelection) => ModSelection) => void;
  /** Puts gameinfo.txt back for a profile that doesn't use it. */
  onPutBack: (() => void) | null;
}) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [allSkipped, setAllSkipped] = useState(false);
  const picturesOf = useTilePictures();
  const toggle = (list: keyof ModSelection, id: string) => () =>
    onSelect((current) => ({ ...current, [list]: toggleName(current[list], id) }));

  const direct = DIRECT_ADDONS.flatMap(
    (id) => catalog?.addons.find((addon) => addon.id === id) ?? [],
  );
  const savedAddons = installed.addons
    .filter((id) => !DIRECT_ADDONS.includes(id))
    .map((id): Pick<CatalogAddon, "id" | "name" | "hasSound"> => {
      const known = catalog?.addons.find((addon) => addon.id === id);
      return known ?? { id, name: id, hasSound: false };
    });
  // The author's picture of each of the player's mods; null while it is looked up.
  const own = sources.map((source) => {
    const record = records.find((mod) => mod.id === source.modId);
    const urls = record ? picturesOf(record) : [];
    return { source, picture: urls && (urls.find((url) => !failed.has(url)) ?? "none") };
  });
  const ownTiles = own.filter(({ picture }) => picture !== "none");
  const ownRows = own.filter(({ picture }) => picture === "none");
  const savedParticles = installed.particleMods.map((name) => ({
    name,
    pcfFiles: catalog?.particleMods.find((mod) => mod.name === name)?.pcfFiles ?? [],
  }));
  // Same queue order as the native planner, so the named winner is the one Apply writes.
  const overlaps = particleOverlaps(
    particleConflicts(selection, [...savedParticles, ...(catalog?.particleMods ?? [])], sources),
  );
  const skipped = report?.skipped ?? payload?.status.skipped ?? [];

  // Before the first change it is said where nobody can miss it.
  const untouched =
    payload?.status.patchedFiles.length === 0 && payload.status.gameinfoBypassed === false;
  const files = payload ? (
    <PageLine
      testId="mods-files"
      actions={
        onPutBack ? (
          <button type="button" className="panel-link" disabled={busy} onClick={onPutBack}>
            Put gameinfo.txt back
          </button>
        ) : null
      }
    >
      <span title={payload.status.patchedFiles.join("\n") || undefined}>
        {changedFilesLine(payload)}
      </span>
    </PageLine>
  ) : null;

  return (
    <div className="casual">
      {untouched ? files : null}
      {loading && !catalog ? (
        <p className="panel-note" role="status">
          <Loading>Reading add-ons…</Loading>
        </p>
      ) : null}
      {direct.length > 0 ? (
        <ul className="casual-grid" data-testid="mods-addons">
          {direct.map((addon) => {
            const media = CASUAL_ADDON_PREVIEWS[addon.id]?.media;
            const by = `By ${ADDON_AUTHORS[addon.id]}`;
            return (
              <CasualTile
                key={addon.id}
                testId={`mods-addon-${modDomId(addon.id)}`}
                name={ADDON_NAMES[addon.id]}
                on={selection.addons.includes(addon.id)}
                disabled={locked}
                hint={by}
                about={`${ADDON_BENEFITS[addon.id]} ${by}. ${formatModBytes(addon.bytes)}.`}
                problem={addon.hasSound ? "Its sounds may not play on Casual." : null}
                picture={
                  media?.kind === "image" ? (
                    <>
                      <img src={media.afterSrc} alt="" />
                      <span className="casual-before">
                        <img src={media.beforeSrc} alt="" />
                        <i>TF2</i>
                      </span>
                      <span className="casual-edge" />
                    </>
                  ) : null
                }
                onToggle={toggle("addons", addon.id)}
              />
            );
          })}
        </ul>
      ) : null}
      {sources.length + savedParticles.length + savedAddons.length > 0 ? (
        <section data-setting="From your mods">
          <h2>From your mods</h2>
          {ownTiles.length > 0 ? (
            <ul className="casual-grid">
              {ownTiles.map(({ source, picture }) => {
                const on = selection.profileParticleMods.includes(source.modId);
                const label = particleSubject(source.pcfFiles);
                return (
                  <CasualTile
                    key={source.modId}
                    testId={`mods-profile-particle-${modDomId(source.modId)}`}
                    name={source.name}
                    on={on}
                    disabled={locked || (!on && !!source.unavailableReason)}
                    hint={source.unavailableReason ? null : label}
                    about={`${label}.`}
                    problem={source.unavailableReason ?? null}
                    picture={
                      picture ? (
                        <img
                          src={picture}
                          alt=""
                          onError={() => setFailed((current) => new Set(current).add(picture))}
                        />
                      ) : null
                    }
                    onToggle={toggle("profileParticleMods", source.modId)}
                  />
                );
              })}
            </ul>
          ) : null}
          {ownRows.length + savedParticles.length + savedAddons.length > 0 ? (
            <ul className="casual-list" data-testid="mods-without-picture">
              {ownRows.map(({ source }) => {
                const on = selection.profileParticleMods.includes(source.modId);
                return (
                  <CasualRow
                    key={source.modId}
                    testId={`mods-profile-particle-${modDomId(source.modId)}`}
                    name={source.name}
                    note={particleSubject(source.pcfFiles)}
                    on={on}
                    disabled={locked || (!on && !!source.unavailableReason)}
                    problem={source.unavailableReason ?? null}
                    onToggle={toggle("profileParticleMods", source.modId)}
                  />
                );
              })}
              {savedParticles.map(({ name }) => (
                <SavedRow
                  key={name}
                  testId={`mods-particle-${modDomId(name)}`}
                  name={name.replace(/_/g, " ")}
                  on={selection.particleMods.includes(name)}
                  disabled={locked}
                  onToggle={toggle("particleMods", name)}
                />
              ))}
              {savedAddons.map((addon) => (
                <SavedRow
                  key={addon.id}
                  testId={`mods-addon-${modDomId(addon.id)}`}
                  name={addon.name}
                  on={selection.addons.includes(addon.id)}
                  disabled={locked}
                  hasSound={addon.hasSound}
                  onToggle={toggle("addons", addon.id)}
                />
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
      <div className="casual-lines">
        {overlaps.map((overlap) => {
          const { files, providers, winner } = overlap;
          const others = providers.filter((provider) => provider.key !== winner.key);
          const preferable = others.filter((provider) =>
            canPreferParticleProvider({ file: files[0], providers, winner }, provider),
          );
          const where = files.length === 1 ? files[0] : `${files.length} files`;
          return (
            <PageLine
              key={files[0]}
              testId={`mods-particle-conflict-${files[0]}`}
              actions={preferable.map((provider) => (
                <button
                  key={provider.key}
                  type="button"
                  className="panel-link"
                  disabled={busy}
                  aria-label={`Use ${provider.label} for ${where}`}
                  onClick={() =>
                    onSelect((current) => preferParticleProvider(current, provider.key))
                  }
                >
                  Use {provider.label}
                </button>
              ))}
            >
              <span title={files.length > 1 ? files.join("\n") : undefined}>
                <b>{winner.label}</b> wins over{" "}
                {others.map((provider) => provider.label).join(", ")} in {where}.
                {preferable.length < others.length
                  ? " Your own mods always win over older choices."
                  : null}
              </span>
            </PageLine>
          );
        })}
        {skipped.length > 0 ? (
          <div data-testid="mods-skipped">
            {skipped.length > 2 ? (
              <PageLine
                actions={
                  <button
                    type="button"
                    className="panel-link"
                    aria-expanded={allSkipped}
                    onClick={() => setAllSkipped(!allSkipped)}
                  >
                    {allSkipped ? "Hide" : "Show"}
                  </button>
                }
              >
                {skipped.length} files were skipped when you last applied.
              </PageLine>
            ) : null}
            {skipped.length <= 2 || allSkipped
              ? skipped.map(({ file, modName, reason }) => (
                  <PageLine key={`${modName}-${file}-${reason}`}>
                    <span title={reason}>
                      {file}
                      {modName ? ` from ${modName.replace(/_/g, " ")}` : ""} was skipped.{" "}
                      {particleSkipAdvice(reason)}
                    </span>
                  </PageLine>
                ))
              : null}
          </div>
        ) : null}
        {untouched ? null : files}
      </div>
    </div>
  );
}

type ChoiceProps = {
  testId: string;
  name: string;
  on: boolean;
  disabled: boolean;
  problem: string | null;
  onToggle: () => void;
};

/** One choice. What it says below its name only takes room when it is a problem. */
function CasualTile({
  testId,
  name,
  on,
  disabled,
  picture,
  hint,
  about,
  problem,
  onToggle,
}: ChoiceProps & {
  /** Fills the tile; null while it is looked up. */
  picture: ReactNode;
  /** Below the name while the pointer or the keyboard is here. */
  hint: string | null;
  about: string;
}) {
  const id = useId();
  return (
    <li>
      <button
        type="button"
        className="casual-tile"
        data-testid={testId}
        aria-pressed={on}
        aria-describedby={id}
        disabled={disabled}
        onClick={onToggle}
      >
        <span className="casual-picture" aria-hidden="true">
          {picture}
          {on ? (
            <span className="casual-check">
              <Check size={14} weight="bold" />
            </span>
          ) : null}
        </span>
        <span className="casual-name" title={name}>
          {name}
        </span>
      </button>
      {problem ? (
        <p className="casual-problem" title={problem} aria-hidden="true">
          {problem}
        </p>
      ) : null}
      {hint ? (
        <span className="casual-hint" aria-hidden="true">
          {hint}
        </span>
      ) : null}
      <span id={id} className="sr-only">
        {[about, problem].filter(Boolean).join(" ")}
      </span>
    </li>
  );
}

/** A choice that has no picture. */
function CasualRow({
  testId,
  name,
  note,
  on,
  disabled,
  problem,
  onToggle,
}: ChoiceProps & { note?: string }) {
  const id = useId();
  return (
    <li>
      <div className="casual-row">
        <b title={name}>{name}</b>
        <span id={id}>
          {note}
          {problem ? <em>{problem}</em> : null}
        </span>
        <Switch
          testId={testId}
          label={name}
          checked={on}
          disabled={disabled}
          describedBy={id}
          onChange={onToggle}
        />
      </div>
    </li>
  );
}

/** A choice from the retired library as it was; new ones can't be made. */
function SavedRow({
  hasSound = false,
  ...row
}: Omit<ChoiceProps, "problem"> & { hasSound?: boolean }) {
  return (
    <CasualRow
      {...row}
      note={row.on ? LEGACY_NOTE : undefined}
      problem={
        !row.on
          ? "Applying removes it for good."
          : hasSound
            ? "Its sounds may not play on Casual."
            : null
      }
    />
  );
}
