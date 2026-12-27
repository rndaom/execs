import {
  ASPECT_NAME,
  type CAMERA_KEYS,
  cameraOf,
  DEADLOCK_CAMERA_FOV_MAX,
  DEADLOCK_CAMERA_FOV_MIN,
  effectiveGameplayValue,
  GAMEPLAY_NAMES,
} from "../../lib/deadlock-gameplay-ui";
import { withPerfValue } from "../../lib/deadlock-perf-ui";
import {
  Panel,
  PanelGroup,
  PanelPick,
  PanelSetting,
  PanelSlide,
  PanelSwitch,
} from "../../scene/panel/Panel";
import { CHANGED_SINCE, type Undone } from "../../scene/useSceneUndo";
import type { DeadlockPanelHost } from "./host";
import "./graphics.css";

const FOVS = [
  { id: 90, label: "90° Default" },
  { id: 100, label: "100°" },
  { id: 110, label: "110°" },
];
/** Up to here it is the usual 16:9, which needs no line of its own. */
const ASPECT_OFF = 1.78;
const ASPECT_MAX = 2.6;
const ASPECTS = [
  { id: 0, label: "Default" },
  { id: 2.15, label: "2.15" },
  { id: 2.35, label: "2.35" },
  { id: 2.6, label: "2.60" },
];
const BACK = "Back to Deadlock's own";

/** How the game's camera sees the match. The scene behind the panel shows it. */
export function CameraPanel({ host }: { host: DeadlockPanelHost }) {
  const { api, blocked, gameplay, performance, write } = host;
  const { live } = host.detail.gameplayStatus;
  const disabled = blocked !== null;
  const { fov, aspect } = cameraOf(gameplay.draft, performance.draft, live);

  const setAspect = (next: number | null) =>
    performance.patch({
      overrides: withPerfValue(
        performance.draft,
        "aspectRatio",
        next !== null && next <= ASPECT_OFF ? 0 : next,
      ).overrides,
    });
  const nearest = ASPECTS.find(({ id }) => Math.abs(id - aspect) < 0.005);

  // An imported video.txt can hold it too, and the game then reads both. They
  // are saved together, so that one click is one step of Undo.
  const inVideo = performance.draft.overrides.lightSensitivityMode;
  const flashes =
    gameplay.draft.lightSensitivityMode ??
    inVideo ??
    effectiveGameplayValue({}, live, "lightSensitivityMode");
  const profileId = host.detail.id;
  type Flashes = { own: boolean | undefined; video: boolean | undefined };
  const saveFlashes = async (to: Flashes, from?: Flashes): Promise<Undone> => {
    let gone = false;
    const done = await write(
      async () => {
        const now = await api.getDeadlockProfileDetail();
        if (!now) return null;
        const { overrides } = now.performance;
        // On the way back, only what the step changed and nothing has changed since.
        const own =
          !from ||
          (from.own !== to.own && (now.gameplay.lightSensitivityMode ?? undefined) === from.own);
        const video =
          !from ||
          (from.video !== to.video && (overrides.lightSensitivityMode ?? undefined) === from.video);
        gone = !own && !video;
        if (gone) return null;
        if (own)
          await api.setDeadlockGameplayConfig(
            { ...now.gameplay, lightSensitivityMode: to.own },
            profileId,
          );
        if (video)
          await api.setDeadlockPerfConfig(
            { ...now.performance, overrides: { ...overrides, lightSensitivityMode: to.video } },
            profileId,
          );
      },
      { quiet: true },
    );
    return gone ? { gone: CHANGED_SINCE } : done;
  };
  const setFlashes = (next: boolean | undefined) => {
    if (inVideo === undefined) {
      gameplay.patch({ lightSensitivityMode: next });
      return;
    }
    const before = { own: gameplay.draft.lightSensitivityMode, video: inVideo };
    const after = { own: next, video: next };
    host.undo({
      label: GAMEPLAY_NAMES.lightSensitivityMode,
      made: saveFlashes(after).then((done) => done === true),
      undo: () => saveFlashes(before, after),
    });
  };

  const toggle = (key: (typeof CAMERA_KEYS)[number], note?: string) => (
    <PanelSetting
      changed={gameplay.draft[key] !== undefined}
      back={BACK}
      blocked={blocked}
      onBack={() => gameplay.patch({ [key]: undefined })}
    >
      <PanelSwitch
        label={GAMEPLAY_NAMES[key]}
        note={note}
        on={effectiveGameplayValue(gameplay.draft, live, key) === true}
        disabled={disabled}
        onChange={(on) => gameplay.patch({ [key]: on })}
      />
    </PanelSetting>
  );
  return (
    <Panel title="Camera" back="Close" onBack={host.onBack}>
      <div className="camera-view">
        <PanelGroup title="View">
          <PanelSetting
            changed={gameplay.draft.cameraFov !== undefined}
            back={BACK}
            blocked={blocked}
            onBack={() => gameplay.patch({ cameraFov: undefined })}
          >
            <PanelSlide
              label={GAMEPLAY_NAMES.cameraFov}
              value={fov}
              min={DEADLOCK_CAMERA_FOV_MIN}
              max={DEADLOCK_CAMERA_FOV_MAX}
              shown={`${fov}°`}
              disabled={disabled}
              onChange={(cameraFov) => gameplay.patch({ cameraFov })}
            />
            <PanelPick
              label="Usual fields of view"
              options={FOVS}
              value={fov}
              disabled={disabled}
              onPick={(cameraFov) => gameplay.patch({ cameraFov })}
            />
          </PanelSetting>
        </PanelGroup>
        <PanelGroup>
          <PanelSetting
            changed={performance.draft.overrides.aspectRatio !== undefined}
            back={BACK}
            blocked={blocked}
            onBack={() => setAspect(null)}
          >
            <PanelSlide
              label={ASPECT_NAME}
              value={aspect === 0 ? ASPECT_OFF : aspect}
              min={ASPECT_OFF}
              max={ASPECT_MAX}
              step={0.01}
              shown={aspect === 0 ? "16:9" : aspect.toFixed(2)}
              disabled={disabled}
              onChange={setAspect}
            />
            <PanelPick
              label="Usual aspect ratios"
              options={ASPECTS}
              value={nearest?.id ?? null}
              disabled={disabled}
              onPick={setAspect}
            />
            <p className="panel-note">Shows more at the sides; everything looks narrower.</p>
          </PanelSetting>
        </PanelGroup>
      </div>
      <PanelGroup title="Comfort">
        {toggle("reduceCameraShake")}
        <PanelSetting
          changed={gameplay.draft.lightSensitivityMode !== undefined || inVideo !== undefined}
          back={BACK}
          blocked={blocked}
          onBack={() => setFlashes(undefined)}
        >
          <PanelSwitch
            label={GAMEPLAY_NAMES.lightSensitivityMode}
            on={flashes}
            disabled={disabled}
            onChange={setFlashes}
          />
        </PanelSetting>
      </PanelGroup>
      <PanelGroup title="Zoom">
        {toggle("zoomIsToggle", "Press once to zoom instead of holding.")}
      </PanelGroup>
    </Panel>
  );
}
