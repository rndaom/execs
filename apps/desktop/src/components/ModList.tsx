import { ArrowSquareOut, CopySimple, Package, Trash } from "@phosphor-icons/react";
import {
  type CSSProperties,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useOpenLink } from "../hooks/useOpenLink";
import type { ModRecord, ModUpdateStatus, ProfileSummary } from "../lib/bridge";
import type { PackAuditNote } from "../lib/mod-audit-ui";
import {
  formatModBytes,
  modDomId,
  modMetaLine,
  modOwnsPack,
  modRemovalNote,
  modSourceUrl,
} from "../lib/mods-ui";
import { usePackPictures } from "../lib/pack-pictures";
import { PanelFind, PanelGroup } from "../scene/panel/Panel";
import "../packs.css";
import { Modal } from "./ui/Modal";
import { Switch } from "./ui/Switch";

/** From this many packs on, looking for one by eye takes long. */
const FIND_FROM = 12;

const SORTS = [
  { id: "new", label: "New" },
  { id: "name", label: "A to Z" },
  { id: "size", label: "Size" },
] as const;
type PackSort = (typeof SORTS)[number]["id"];

/**
 * The packs the user brought in themselves.
 * Removal always reviews the named pack. A selected particle source must be
 * changed and applied in Casual setup before its underlying pack can go.
 */
export function ModList({
  mods,
  locked,
  running,
  active = true,
  selectedParticleMods = [],
  onManageParticles,
  onBrowse,
  onRemove,
  casualNotes,
  casualState = null,
  fileCheck,
  onSetEnabled,
  onCopy,
  profiles = [],
  updates = [],
  checking = false,
  managementError,
  onCheckUpdates,
  focus = null,
}: {
  /** A `tf/custom` pack to scroll to and mark; a new `key` repeats it. */
  focus?: { pack: string; key: number } | null;
  mods: ModRecord[];
  /** TF2 is running or a write is in flight. */
  locked: boolean;
  running: boolean;
  active?: boolean;
  selectedParticleMods?: string[];
  onManageParticles?: () => void;
  onBrowse?: () => void;
  onRemove: (id: string) => void;
  casualNotes?: Record<string, PackAuditNote>;
  /** What the Casual check says about the packs together. */
  casualState?: "unchecked" | "needsSetup" | null;
  /** The file check, when it is one line. */
  fileCheck?: ReactNode;
  onSetEnabled?: (id: string, enabled: boolean) => void;
  onCopy?: (id: string, targetProfileId: string) => Promise<boolean>;
  profiles?: ProfileSummary[];
  updates?: ModUpdateStatus[];
  checking?: boolean;
  managementError?: string | null;
  onCheckUpdates?: () => void;
}) {
  const [confirming, setConfirming] = useState<ModRecord | null>(null);
  const [copying, setCopying] = useState<string | null>(null);
  const [copyBusy, setCopyBusy] = useState(false);
  useEffect(() => {
    if (!active) {
      setConfirming(null);
      setCopying(null);
    }
  }, [active]);
  const focused = focus ? (mods.find((mod) => modOwnsPack(mod, focus.pack)) ?? null) : null;
  const focusedRow = useRef<HTMLLIElement | null>(null);
  const focusKey = focus?.key ?? 0;
  // Scroll once per request, not on every list refresh.
  useEffect(() => {
    if (focusKey && active) focusedRow.current?.scrollIntoView?.({ block: "center" });
  }, [focusKey, active]);
  const [term, setTerm] = useState("");
  const [sort, setSort] = useState<PackSort>("new");
  useEffect(() => {
    // A pack that is asked for must not be hidden by an earlier search.
    if (focusKey) setTerm("");
  }, [focusKey]);
  const pictureOf = usePackPictures();
  const finds = mods.length >= FIND_FROM;
  const shown = finds ? findPacks(mods, term, sort) : findPacks(mods, "", "new");
  // All words, or a picture or its stand-in for every pack.
  const pictured = mods.some((mod) => pictureOf(mod));
  const updatesFailed = updates.length > 0 && updates.every((update) => update.error);
  const copyMod = mods.find((mod) => mod.id === copying);
  // A status refresh may protect or remove a pack while its dialog is open.
  const current = confirming ? mods.find((mod) => mod.id === confirming.id) : undefined;
  const removalBlocked = locked || !current || selectedParticleMods.includes(current.id);

  return (
    <PanelGroup
      title={`${mods.length} ${mods.length === 1 ? "pack" : "packs"} in this profile`}
      action={
        onCheckUpdates ? (
          <button type="button" className="panel-link" disabled={checking} onClick={onCheckUpdates}>
            Check for updates
          </button>
        ) : undefined
      }
    >
      {onCheckUpdates ? (
        <p className="panel-note empty:hidden" role="status">
          {managementError ??
            (checking
              ? "Checking GameBanana…"
              : updatesFailed
                ? "GameBanana could not be checked for updates."
                : null)}
        </p>
      ) : null}
      {locked && running ? <p className="panel-note">Close TF2 to add mods.</p> : null}

      {focus && !focused ? (
        <p className="panel-note text-warn" data-testid="mods-focus-missing">
          tf/custom/{focus.pack} isn't one of this profile's custom packs.
        </p>
      ) : null}

      {mods.length === 0 ? (
        <div data-testid="mods-yours-empty">
          <p className="panel-note">Browse GameBanana or import a mod you already have.</p>
          {onBrowse ? (
            <button type="button" className="panel-link mt-2" onClick={onBrowse}>
              Browse mods
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <div className="packs-notes">
            {fileCheck}
            {casualState === "unchecked" ? (
              <p className="panel-note">Casual check unavailable.</p>
            ) : casualState === "needsSetup" ? (
              <p className="panel-note">
                Models and textures need Casual setup to load on Valve's Casual servers.{" "}
                {onManageParticles ? (
                  <button type="button" className="panel-link" onClick={onManageParticles}>
                    Casual setup
                  </button>
                ) : null}
              </p>
            ) : null}
          </div>
          {finds ? (
            <PanelFind
              term={term}
              placeholder="Search packs"
              onTerm={setTerm}
              sorts={SORTS}
              sort={sort}
              onSort={setSort}
            />
          ) : null}
          {shown.length === 0 ? (
            <p className="panel-note">Nothing found for "{term.trim()}".</p>
          ) : null}
          <ul className="pack-grid" data-testid="mods-yours-list">
            {shown.map((mod) => (
              <PackCell
                key={mod.id}
                ref={mod === focused ? focusedRow : undefined}
                mod={mod}
                marked={mod === focused}
                picture={pictured ? (pictureOf(mod) ?? null) : undefined}
                casual={casualNotes?.[mod.id]}
                update={updates.find((entry) => entry.id === mod.id)}
                selected={selectedParticleMods.includes(mod.id)}
                locked={locked}
                onSetEnabled={onSetEnabled && ((enabled) => onSetEnabled(mod.id, enabled))}
                onManageParticles={onManageParticles}
                onCopy={
                  onCopy && !casualNotes?.[mod.id]?.unusable ? () => setCopying(mod.id) : undefined
                }
                onRemove={() => setConfirming(mod)}
              />
            ))}
          </ul>
        </>
      )}

      {copyMod && active && onCopy ? (
        <Modal
          open
          title={`Add ${copyMod.name} to another profile`}
          onClose={() => {
            if (!copyBusy) setCopying(null);
          }}
        >
          <div className="mt-4 max-h-64 overflow-auto">
            {profiles.length === 0 ? (
              <p className="t-meta">
                {checking ? "Loading profiles…" : "Create another profile first, then try again."}
              </p>
            ) : (
              profiles.map((profile) => (
                <div
                  key={profile.id}
                  className="flex items-center justify-between gap-3 border-b border-edge py-3"
                >
                  <span className="t-row min-w-0 break-words">{profile.name}</span>
                  <button
                    type="button"
                    className="btn btn-primary shrink-0"
                    disabled={locked || copyBusy}
                    aria-label={`Add to ${profile.name}`}
                    onClick={async () => {
                      setCopyBusy(true);
                      try {
                        if (await onCopy(copyMod.id, profile.id)) setCopying(null);
                      } finally {
                        setCopyBusy(false);
                      }
                    }}
                  >
                    Add pack
                  </button>
                </div>
              ))
            )}
          </div>
          <div className="mt-5 flex justify-end border-t border-edge pt-4">
            <button
              type="button"
              className="btn btn-ghost"
              disabled={copyBusy}
              onClick={() => setCopying(null)}
            >
              Cancel
            </button>
          </div>
        </Modal>
      ) : null}

      {confirming && active ? (
        <Modal
          open
          role="alertdialog"
          testId="mods-remove-confirm"
          title={`Remove ${confirming.name}?`}
          description={`${formatModBytes(confirming.bytes)} will be removed from this profile and its active TF2 setup. ${modRemovalNote(confirming.source)}`}
          onClose={() => setConfirming(null)}
        >
          {current && selectedParticleMods.includes(current.id) ? (
            <p className="t-meta mt-3">
              This pack is now selected in Casual setup. Change and apply that selection first.
            </p>
          ) : null}
          <div className="mt-5 flex justify-end gap-2 border-t border-edge pt-4">
            <button
              type="button"
              data-testid="mods-remove-confirm-no"
              className="btn btn-ghost"
              onClick={() => setConfirming(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="mods-remove-confirm-yes"
              className="btn btn-danger"
              disabled={removalBlocked}
              onClick={() => {
                if (removalBlocked) return;
                onRemove(confirming.id);
                setConfirming(null);
              }}
            >
              Remove mod
            </button>
          </div>
        </Modal>
      ) : null}
    </PanelGroup>
  );
}

function findPacks(mods: ModRecord[], term: string, sort: PackSort): ModRecord[] {
  const wanted = term.trim().toLowerCase();
  const found = mods.filter((mod) =>
    [mod.name, mod.inactivePack ?? mod.pack].some((name) => name.toLowerCase().includes(wanted)),
  );
  if (sort === "name") return found.sort((a, b) => a.name.localeCompare(b.name));
  if (sort === "size") return found.sort((a, b) => b.bytes - a.bytes);
  return found.sort((a, b) => b.installedAt.localeCompare(a.installedAt));
}

/** One pack in two lines; the rest of what is known about it opens below. */
export function PackCell({
  ref,
  mod,
  shown,
  marked,
  picture,
  casual,
  update,
  selected,
  locked,
  onSetEnabled,
  onManageParticles,
  onCopy,
  onRemove,
}: {
  ref?: Ref<HTMLLIElement>;
  mod: ModRecord;
  /** The name in two parts, where the end of it is what tells packs apart. */
  shown?: { name: string; part?: string };
  /** Asked for from another page. */
  marked: boolean;
  /** Null for the stand-in, undefined where no pack has a picture. */
  picture: string | null | undefined;
  casual?: PackAuditNote;
  update?: ModUpdateStatus;
  /** Casual setup uses its particles. */
  selected: boolean;
  locked: boolean;
  onSetEnabled?: (enabled: boolean) => void;
  onManageParticles?: () => void;
  onCopy?: () => void;
  onRemove: () => void;
}) {
  const openLink = useOpenLink();
  const [open, setOpen] = useState(false);
  const [broken, setBroken] = useState<string | null>(null);
  const moreId = useId();
  const url = modSourceUrl(mod.source);
  const facts = modMetaLine(mod);
  const inUse = "Used by Casual setup. Change that selection first.";
  const [line, tone] = casual?.problem
    ? [casual.problem, "warn"]
    : selected
      ? ["Used by Casual setup", undefined]
      : update?.updateAvailable
        ? ["Update available", "new"]
        : [facts, undefined];
  const more = [
    facts,
    mod.inactivePack ? "Off · saved in this profile" : null,
    update?.updateAvailable ? "Update available on GameBanana" : null,
    update?.error ? `Update check unavailable: ${update.error}` : null,
    casual?.note,
    selected ? inUse : null,
  ].filter((text): text is string => !!text);
  const tools = [
    onCopy
      ? {
          id: undefined,
          name: `Add ${mod.name} to another profile`,
          label: "Add to another profile…",
          icon: <CopySimple size={16} />,
          blocked: locked,
          why: undefined,
          run: onCopy,
        }
      : null,
    url
      ? {
          id: `mods-link-${modDomId(mod.id)}`,
          name: `${mod.name} on GameBanana`,
          label: "GameBanana",
          icon: <ArrowSquareOut size={16} />,
          blocked: false,
          why: undefined,
          run: () => void openLink(url),
        }
      : null,
    {
      id: `mods-remove-${modDomId(mod.id)}`,
      name: `Remove ${mod.name}`,
      label: "Remove…",
      icon: <Trash size={16} />,
      blocked: locked || selected,
      why: selected ? inUse : undefined,
      run: onRemove,
    },
  ].filter((tool) => tool !== null);
  const buttons = tools.map((tool) => (
    <button
      key={tool.label}
      type="button"
      data-testid={tool.id}
      className={open ? "panel-link" : undefined}
      aria-label={tool.name}
      title={tool.why ?? (open ? undefined : tool.label)}
      disabled={tool.blocked}
      onClick={tool.run}
    >
      {open ? tool.label : tool.icon}
    </button>
  ));

  return (
    <li
      ref={ref}
      className="pack"
      data-testid={`mods-row-${modDomId(mod.id)}`}
      data-focused={marked || undefined}
      data-off={mod.inactivePack ? "true" : undefined}
    >
      <div className="pack-line" style={{ "--pack-tools": tools.length } as CSSProperties}>
        <button
          type="button"
          className="panel-row"
          aria-expanded={open}
          aria-controls={open ? moreId : undefined}
          title={open ? undefined : [mod.name, ...more].join("\n")}
          onClick={() => setOpen(!open)}
        >
          {picture === undefined ? null : (
            <span className="panel-row-picture">
              {picture && picture !== broken ? (
                <img src={picture} alt="" onError={() => setBroken(picture)} />
              ) : (
                <Package size={24} aria-hidden="true" />
              )}
            </span>
          )}
          <span className="panel-row-text">
            <b>{shown?.name ?? mod.name}</b>
            <small data-tone={tone}>{shown?.part ? `${shown.part} · ${line}` : line}</small>
          </span>
        </button>
        {open ? null : <span className="pack-tools">{buttons}</span>}
        {onSetEnabled ? (
          <Switch
            label={`Enable ${mod.name}`}
            checked={!mod.inactivePack}
            disabled={locked || selected || casual?.unusable}
            onChange={onSetEnabled}
          />
        ) : null}
      </div>
      {open ? (
        <div id={moreId} className="pack-more">
          {more.map((text) => (
            <p key={text}>{text}</p>
          ))}
          <div className="panel-actions">
            {selected && onManageParticles ? (
              <button type="button" className="panel-link" onClick={onManageParticles}>
                Change selection
              </button>
            ) : null}
            {buttons}
          </div>
        </div>
      ) : null}
    </li>
  );
}
