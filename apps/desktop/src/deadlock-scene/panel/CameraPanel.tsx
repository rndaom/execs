import type { ReactNode } from "react";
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
import { PanelOnOff, PanelStep } from "../../scene/panel/Choices";
import { Panel, PanelGroup, PanelSetting } from "../../scene/panel/Panel";
import { CHANGED_SINCE, type Undone } from "../../scene/useSceneUndo";
import type { DeadlockPanelHost } from "./host";

/** Up to here it is the usual 16:9, which needs no line of its own. */
const ASPECT_OFF = 1.78;
const ASPECT_MAX = 2.6;
/** Where the arrows stop: 16:9, then the usual wider ones. */
const ASPECTS = [ASPECT_OFF, 2.15, 2.35, ASPECT_MAX];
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

  const line = (changed: boolean, onBack: () => void, control: ReactNode) => (
    <PanelSetting changed={changed} back={BACK} blocked={blocked} onBack={onBack}>
      {control}
    </PanelSetting>
  );
  const toggle = (key: (typeof CAMERA_KEYS)[number], title?: string) =>
    line(
      gameplay.draft[key] !== undefined,
      () => gameplay.patch({ [key]: undefined }),
      <PanelOnOff
        label={GAMEPLAY_NAMES[key]}
        title={blocked ?? title}
        on={effectiveGameplayValue(gameplay.draft, live, key) === true}
        disabled={disabled}
        onChange={(on) => gameplay.patch({ [key]: on })}
      />,
    );
  return (
    <Panel title="Camera" back="Close" onBack={host.onBack}>
      <PanelGroup>
        {line(
          gameplay.draft.cameraFov !== undefined,
          () => gameplay.patch({ cameraFov: undefined }),
          <PanelStep
            label={GAMEPLAY_NAMES.cameraFov}
            title={blocked ?? undefined}
            value={fov}
            min={DEADLOCK_CAMERA_FOV_MIN}
            max={DEADLOCK_CAMERA_FOV_MAX}
            unit="°"
            disabled={disabled}
            onChange={(cameraFov) => gameplay.patch({ cameraFov })}
          />,
        )}
        {line(
          performance.draft.overrides.aspectRatio !== undefined,
          () => setAspect(null),
          <PanelStep
            label={ASPECT_NAME}
            title={blocked ?? "Shows more at the sides; everything looks narrower."}
            value={aspect === 0 ? ASPECT_OFF : aspect}
            min={ASPECT_OFF}
            max={ASPECT_MAX}
            step={0.01}
            stops={ASPECTS}
            shown={aspect === 0 ? "16:9" : undefined}
            disabled={disabled}
            onChange={setAspect}
          />,
        )}
        {toggle("zoomIsToggle", "Press once to zoom instead of holding.")}
        {toggle("reduceCameraShake")}
        {line(
          gameplay.draft.lightSensitivityMode !== undefined || inVideo !== undefined,
          () => setFlashes(undefined),
          <PanelOnOff
            label={GAMEPLAY_NAMES.lightSensitivityMode}
            title={blocked ?? undefined}
            on={flashes}
            disabled={disabled}
            onChange={setFlashes}
          />,
        )}
      </PanelGroup>
    </Panel>
  );
}
