import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Modal } from "../../components/ui/Modal";
import { Spinner } from "../../components/ui/Spinner";
import type { ViewmodelRecord } from "../../lib/bridge";
import { clampInt, FLIP_VIEWMODELS_NOTE } from "../../lib/gameplay-ui";
import { sceneClass, sceneClassName, sceneSlots, sceneTab } from "../../lib/scene-ui";
import {
  legacyViewmodelSelectionCount,
  type ViewmodelChoice,
  type ViewmodelRow,
  viewmodelChosen,
  viewmodelGroupSlot,
  viewmodelPartlyShownRows,
  viewmodelRowChoice,
  viewmodelRowLabel,
  viewmodelRowsAlong,
  viewmodelRowsForItem,
  viewmodelRowsOf,
} from "../../lib/viewmodel-ui";
import { ClassPicker } from "../ClassPicker";
import { ModChoices } from "../ModChoices";
import { useWeaponIcons } from "../useWeaponIcons";
import { WeaponPicker } from "../WeaponPicker";
import type { PanelHost } from "./host";
import {
  Panel,
  PanelGroup,
  PanelLinks,
  PanelPick,
  PanelRow,
  PanelRows,
  PanelSlide,
  PanelSwitch,
  PanelTabs,
} from "./Panel";

export type WeaponPane = {
  record: ViewmodelRecord | null;
  /** Whether packs load in Casual, once that is known. */
  profilePreload: boolean | null;
  onRemove: () => Promise<boolean>;
  onImport: (preload: boolean) => void;
  /** Why the last VPK was refused for carrying more than viewmodels. */
  modsImportHint: string | null;
  onOpenMods: () => void;
  onDismissModsImportHint: () => void;
  canBeTransparent: boolean;
};

const TABS = [
  { id: "view", label: "View" },
  { id: "mods", label: "Mods" },
];
const ON_SCREEN = [
  { id: 1, label: "On" },
  { id: 0, label: "Off" },
] as const;
const SIZES = [
  { id: 0, label: "Default" },
  { id: 1, label: "Minimized" },
] as const;
const SIDES = [
  { id: 0, label: "Right-handed" },
  { id: 1, label: "Left-handed" },
] as const;
const PARTS: { id: ViewmodelChoice; label: string }[] = [
  { id: "shown", label: "Shown" },
  { id: "weapon", label: "Hands only" },
  { id: "full", label: "Hidden" },
];
const SLOT_WORDS = {
  primary: "primaries",
  secondary: "secondaries",
  melee: "melee weapons",
  pda: "PDAs",
  other: null,
};

/** Some names in one line, and how many more there are. */
function names(all: readonly string[]): string {
  const more = all.length - 3;
  if (more > 1) return `${all.slice(0, 3).join(", ")} and ${more} more`;
  return all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all.at(-1)}` : all.join();
}

/** The weapon in view: how much of it shows, and the mods for it. */
export function WeaponPanel({ host, pane }: { host: PanelHost; pane: WeaponPane }) {
  const { api, scene, stage, memory, weapon } = host;
  const { cls } = memory;
  const [tab, setTab] = useState("view");
  const slots = useMemo(() => sceneSlots(sceneClass(scene, cls)), [scene, cls]);
  const group = weapon ? slots.find(({ slot }) => slot === sceneTab(cls, weapon.slot)) : undefined;
  const weapons = group?.weapons ?? [];
  const icons = useWeaponIcons(
    api,
    weapons.flatMap((item) => item.icon ?? []),
  );
  return (
    <Panel
      title="Weapon"
      back="Close"
      onBack={host.onBack}
      tabs={scene && weapon ? TABS : undefined}
      tab={tab}
      onTab={(next) => {
        host.mods.onShow(null);
        setTab(next);
      }}
    >
      {scene ? (
        <>
          <ClassPicker selected={cls} onPick={host.onClass} />
          <PanelTabs
            label="Weapons"
            tabs={slots.map(({ slot, label }) => ({ id: slot, label }))}
            selected={group?.slot ?? ""}
            onSelect={(next) => {
              const first = slots.find(({ slot }) => slot === next)?.weapons[0];
              if (first && next !== group?.slot) host.onWeapon(first);
            }}
          />
          <WeaponPicker
            weapons={weapons}
            held={weapon?.item ?? null}
            icons={icons}
            onPick={host.onWeapon}
          />
        </>
      ) : null}
      {scene && weapon && tab === "mods" ? (
        <PanelGroup title={weapon.name}>
          <ModChoices
            {...host.mods}
            api={api}
            stage={stage}
            cls={cls}
            state={scene}
            weapon={weapon}
            weaponPicture={weapon.icon ? icons[weapon.icon] : undefined}
          />
        </PanelGroup>
      ) : (
        <ViewChoices host={host} pane={pane} />
      )}
    </Panel>
  );
}

function ViewChoices({ host, pane }: { host: PanelHost; pane: WeaponPane }) {
  const { blocked, stage, weapon } = host;
  const { cls } = host.memory;
  const { record } = pane;
  const { hidden } = host;
  const { catalog, choices, load } = hidden;
  useEffect(load, [load]);
  // Something the player brought in can't be built again once it is replaced.
  const own = record !== null && record.source !== "stockBuilt";
  const undecided = own && Object.keys(choices).length === 0;
  const off = host.gun.draft.r_drawviewmodel === 0;
  const [asking, setAsking] = useState<{
    title: string;
    text: string;
    yes: string;
    run: () => void;
  } | null>(null);
  const askDelete = () =>
    setAsking({
      title: "Delete your own VPK?",
      text: "execs keeps no copy of it.",
      yes: "Delete",
      run: () => void pane.onRemove(),
    });

  const rows = useMemo(
    () => (catalog && weapon ? viewmodelRowsForItem(catalog, cls, weapon.item) : []),
    [catalog, cls, weapon],
  );
  const main = rows.filter((row) => !row.groups[0].inspect);
  const inspect = rows.filter((row) => row.groups[0].inspect);
  const part = main.length > 0 ? viewmodelRowChoice(choices, main[0]) : "shown";
  const shares = useMemo(() => {
    const found = catalog ? viewmodelPartlyShownRows(catalog, choices, cls) : [];
    return new Map(found.map(({ row, shownWith }) => [row.id, shownWith]));
  }, [catalog, choices, cls]);
  const shownWith = main.flatMap((row) => shares.get(row.id) ?? []);
  const needed = catalog && part === "shown" ? viewmodelRowsAlong(catalog, main) : [];

  // Until the pack is built and read again. What shares its movements stays partly in sight.
  const out = shownWith.length > 0 || part === "shown" ? null : part === "full" ? "all" : "weapon";
  useEffect(() => stage?.hide(out), [stage, out]);
  useEffect(() => () => stage?.hide(null), [stage]);

  const choose = (some: ViewmodelRow[], choice: ViewmodelChoice) => {
    if (!catalog || !weapon) return;
    const run = () =>
      hidden.choose(weapon.name, (now) => viewmodelChosen(catalog, now, some, choice));
    if (!undecided) run();
    // Without a pack every weapon shows.
    else if (choice === "shown") askDelete();
    else
      setAsking({
        title: "Replace your own VPK?",
        text: "execs keeps no copy of it.",
        yes: "Replace",
        run,
      });
  };

  const locked = blocked !== null || !hidden.ready || off;
  const others = (scene: ViewmodelRow[]) => {
    const items = new Set(
      scene.flatMap((row) => row.groups.flatMap((g) => g.items.map((i) => i.id))),
    );
    return (sceneClass(host.scene, cls)?.weapons ?? [])
      .filter((entry) => items.has(entry.item) && entry.name !== weapon?.name)
      .map((entry) => entry.name);
  };
  const along = [...new Set(others(main))];
  const hiddenToo = [
    ...new Set([
      ...along,
      ...needed.flatMap((row) => {
        const known = others([row]);
        return known.length > 0 ? known : [viewmodelRowLabel(row)];
      }),
    ]),
  ];
  const slot = main.length > 0 ? viewmodelGroupSlot(main[0].groups[0]) : "other";
  const wider =
    !catalog || main.length === 0 || undecided
      ? []
      : [
          ...(SLOT_WORDS[slot]
            ? [
                {
                  name: `${sceneClassName(cls)}'s ${SLOT_WORDS[slot]}`,
                  rows: viewmodelRowsOf(catalog, cls, slot),
                },
              ]
            : []),
          { name: `All of ${sceneClassName(cls)}`, rows: viewmodelRowsOf(catalog, cls, null) },
          ...(SLOT_WORDS[slot]
            ? [
                {
                  name: `Everyone's ${SLOT_WORDS[slot]}`,
                  rows: viewmodelRowsOf(catalog, null, slot),
                },
              ]
            : []),
          { name: "Every weapon", rows: viewmodelRowsOf(catalog, null, null) },
        ].filter(({ rows }) =>
          rows.some((row) => !row.groups[0].inspect && viewmodelRowChoice(choices, row) !== part),
        );

  let note: ReactNode = null;
  if (hidden.problem && !catalog)
    note = (
      <p className="panel-note" role="alert">
        {hidden.problem}{" "}
        <button type="button" className="panel-link" onClick={hidden.retry}>
          Try again
        </button>
      </p>
    );
  else if (!catalog)
    note = (
      <p className="panel-note" role="status">
        <Spinner size={16} /> Reading your TF2 files…
      </p>
    );

  return (
    <>
      {weapon ? (
        <PanelGroup
          title={weapon.name}
          action={
            off ? (
              <button
                type="button"
                className="panel-link"
                disabled={!host.ready}
                onClick={() => host.gun.patch({ r_drawviewmodel: 1 })}
              >
                Turn weapons on
              </button>
            ) : null
          }
        >
          {note ??
            (main.length === 0 ? (
              <p className="panel-note">This one can't be hidden on its own.</p>
            ) : (
              <>
                <PanelPick
                  label={`${weapon.name} in your hands`}
                  options={PARTS}
                  value={off || undecided ? null : part}
                  disabled={locked}
                  onPick={(choice) => choose(rows, choice)}
                />
                {undecided ? (
                  <p className="panel-note">Your own VPK decides what shows.</p>
                ) : part === "shown" && hiddenToo.length > 0 ? (
                  <p className="panel-note" title={hiddenToo.join(", ")}>
                    Hiding it also hides {names(hiddenToo)}.
                  </p>
                ) : part !== "shown" && along.length > 0 ? (
                  <p className="panel-note" title={along.join(", ")}>
                    Always the same for {names(along)}.
                  </p>
                ) : null}
                {shownWith.length > 0 ? (
                  <p className="panel-note">
                    Partly visible: it moves like {names(shownWith.map(viewmodelRowLabel))}.{" "}
                    <button
                      type="button"
                      className="panel-link"
                      disabled={locked}
                      onClick={() => choose([...rows, ...shownWith], part)}
                    >
                      Same for {shownWith.length > 1 ? "those" : "that"}
                    </button>
                  </p>
                ) : null}
              </>
            ))}
          {note === null && inspect.length > 0 && !undecided ? (
            <PanelSwitch
              label="Shown while inspecting"
              on={inspect.some((row) => viewmodelRowChoice(choices, row) === "shown")}
              disabled={locked}
              onChange={(on) => choose(inspect, on ? "shown" : "full")}
            />
          ) : null}
          {note === null && wider.length > 0 ? (
            <PanelLinks label="Same for">
              {wider.map((scope) => (
                <button
                  key={scope.name}
                  type="button"
                  className="panel-link"
                  disabled={locked}
                  onClick={() => choose(scope.rows, part)}
                >
                  {scope.name}
                </button>
              ))}
            </PanelLinks>
          ) : null}
          {hidden.outdated || (record?.sourceChanged && !own) ? (
            <p className="panel-note" role="status">
              {hidden.outdated
                ? "TF2 has changed since your weapons were hidden."
                : "The pack was changed outside execs."}{" "}
              <button
                type="button"
                className="panel-link"
                disabled={locked}
                onClick={hidden.rebuild}
              >
                Repair
              </button>
            </p>
          ) : null}
        </PanelGroup>
      ) : null}
      <AllWeapons host={host} pane={pane} />
      <PanelGroup title="Your own VPK">
        {record && own ? (
          <PanelRows>
            <PanelRow
              name="Imported VPK"
              note={
                record.sourceChanged
                  ? "Changed outside execs. Import it again or delete it."
                  : record.source === "compiled"
                    ? `From the previous builder, ${legacyViewmodelSelectionCount(record)} hidden`
                    : null
              }
              on
              blocked={blocked}
              removeWord="Delete"
              onRemove={askDelete}
            />
          </PanelRows>
        ) : null}
        <button
          type="button"
          className="panel-link"
          title="Models only. Packs with cfg, HUD or sound files belong in Mods."
          disabled={blocked !== null || pane.profilePreload === null}
          onClick={() => {
            const run = () => pane.onImport(pane.profilePreload ?? false);
            if (!record) run();
            else
              setAsking({
                title: own ? "Replace your own VPK?" : "Replace what you have hidden?",
                text: own
                  ? "execs keeps no copy of it."
                  : "The VPK you import decides what shows, for every weapon.",
                yes: "Replace",
                run,
              });
          }}
        >
          Import…
        </button>
        {pane.modsImportHint ? (
          <p className="panel-note" role="alert">
            {pane.modsImportHint}{" "}
            <button type="button" className="panel-link" onClick={pane.onOpenMods}>
              Open Mods
            </button>{" "}
            <button type="button" className="panel-link" onClick={pane.onDismissModsImportHint}>
              Dismiss
            </button>
          </p>
        ) : null}
      </PanelGroup>
      <Modal
        open={asking !== null}
        role="alertdialog"
        title={asking?.title ?? ""}
        description={asking?.text ?? ""}
        onClose={() => setAsking(null)}
      >
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn btn-ghost" onClick={() => setAsking(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={blocked !== null}
            title={blocked ?? undefined}
            onClick={() => {
              asking?.run();
              setAsking(null);
            }}
          >
            {asking?.yes}
          </button>
        </div>
      </Modal>
    </>
  );
}

/** What TF2 itself has one setting for, whatever is held. */
function AllWeapons({ host, pane }: { host: PanelHost; pane: WeaponPane }) {
  const { draft, patch } = host.gun;
  const disabled = !host.ready;
  const transparent = host.addons.on.includes("transparent-viewmodels");
  return (
    <PanelGroup title="All weapons">
      <PanelSlide
        label="Distance"
        min={1}
        max={179}
        // An imported fraction stays as it is until the slider moves.
        value={clampInt(draft.viewmodel_fov, 1, 179)}
        shown={`${draft.viewmodel_fov}°`}
        disabled={disabled}
        onChange={(viewmodel_fov) => patch({ viewmodel_fov })}
      />
      <PanelPick
        title
        label="Weapons on screen"
        options={ON_SCREEN}
        value={draft.r_drawviewmodel === 0 ? 0 : 1}
        disabled={disabled}
        onPick={(r_drawviewmodel) => patch({ r_drawviewmodel })}
      />
      <PanelPick
        title
        label="Size"
        options={SIZES}
        value={draft.tf_use_min_viewmodels === 1 ? 1 : 0}
        disabled={disabled}
        onPick={(tf_use_min_viewmodels) => patch({ tf_use_min_viewmodels })}
      />
      <PanelPick
        title
        label="Side"
        options={SIDES}
        value={draft.cl_flipviewmodels === 1 ? 1 : 0}
        disabled={disabled}
        onPick={(cl_flipviewmodels) => patch({ cl_flipviewmodels })}
      />
      {draft.cl_flipviewmodels === 1 ? <p className="panel-note">{FLIP_VIEWMODELS_NOTE}</p> : null}
      {pane.canBeTransparent ? (
        <PanelSwitch
          label="Transparent"
          note={
            transparent && host.hud.clear === false
              ? "This HUD doesn't show it."
              : "Turns off anti-aliasing. Needs DirectX 9."
          }
          on={transparent}
          disabled={host.blocked !== null}
          onChange={(on) => host.addons.set("transparent-viewmodels", on, "transparent")}
        />
      ) : (
        <p className="panel-note">
          Transparent weapons need mastercomfig.{" "}
          <button type="button" className="panel-link" onClick={() => host.onNavigate("comfig")}>
            Graphics
          </button>
        </p>
      )}
      <PanelSwitch
        label="Bullet tracers"
        on={draft.r_drawtracers_firstperson === 1}
        disabled={disabled}
        onChange={(on) => patch({ r_drawtracers_firstperson: on ? 1 : 0 })}
      />
    </PanelGroup>
  );
}
