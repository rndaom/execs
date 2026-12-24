import {
  ArrowClockwise,
  ArrowSquareOut,
  Check,
  Image,
  Pause,
  Play,
  SpeakerHigh,
} from "@phosphor-icons/react";
import { useState } from "react";
import {
  formatPreviewAudioReadout,
  type GameBananaCardAudioState,
} from "../hooks/useGameBananaAudioPreview";
import type { GameBananaInstallProgress, GameBananaMod } from "../lib/bridge";
import type { GameId } from "../lib/game";
import { gameBananaSoundSlot } from "../lib/gamebanana-browser-ui";
import { formatModBytes, GAMEBANANA_MAP_NOTE, GAMEBANANA_MAPS_CATEGORY } from "../lib/mods-ui";
import { Spinner } from "./ui/Spinner";

export type GameBananaInstallState =
  | "idle"
  | "loading"
  | "installing"
  | "failed"
  /** The author's file list could not be read; nothing was installed. */
  | "load-failed";

/**
 * One GameBanana listing, laid out like a HUD catalog card: the preview, what
 * it is, and one labelled action. Work in progress covers the preview so the
 * card being installed is unmistakable.
 */
export function GameBananaCard({
  mod,
  game = "tf2",
  meta,
  installed,
  locked,
  installBusy = false,
  running,
  installState,
  installProgress,
  failureReason,
  audioPreview = null,
  onToggleAudio,
  onSeekAudio,
  onView,
  onInstall,
  onOpenHud,
  onManage,
}: {
  mod: GameBananaMod;
  game?: GameId;
  meta: string;
  installed: boolean;
  locked: boolean;
  /** Another GameBanana download is running. Unlike `locked`, it also holds sound cards. */
  installBusy?: boolean;
  running: boolean;
  installState: GameBananaInstallState;
  installProgress?: GameBananaInstallProgress;
  /** Why the last install failed, kept on the card after the notice fades. */
  failureReason?: string;
  /** Inline audio preview playback state when this listing has a direct sound sample. */
  audioPreview?: GameBananaCardAudioState | null;
  onToggleAudio?: () => void;
  onSeekAudio?: (seconds: number) => void;
  onView: () => void;
  /** Starts the install: a pack, a HUD, or a sound handed to Sounds. */
  onInstall: () => void;
  /** Opens the HUD pane for a HUD listing that is the installed HUD. */
  onOpenHud: () => void;
  /** Opens Custom packs for a listing that is already installed. */
  onManage?: () => void;
}) {
  const titleId = `mods-gb-title-${mod.id}`;
  const failureId = `mods-gb-failure-${mod.id}`;
  const failed = installState === "failed" || installState === "load-failed";
  const installing = installState === "installing";
  const loading = installState === "loading";
  const working = installing || loading;
  // Hit and kill sounds are chosen in Sounds; preparing them writes nothing to
  // TF2, so a running game does not block it.
  const soundSlot = game === "deadlock" ? null : gameBananaSoundSlot(mod);
  // A HUD listing installs as the profile's one HUD, not as a custom pack.
  const hud = game === "deadlock" ? false : mod.route === "hud";
  const percent =
    installProgress?.stage === "downloading" &&
    installProgress.totalBytes !== null &&
    installProgress.totalBytes > 0
      ? Math.min(
          100,
          Math.round((installProgress.downloadedBytes / installProgress.totalBytes) * 100),
        )
      : null;
  const installLabel = installing
    ? soundSlot
      ? "Preparing…"
      : installProgress?.stage === "downloading"
        ? percent !== null && percent > 0
          ? `Downloading ${percent}%`
          : "Downloading…"
        : installProgress?.stage === "extracting"
          ? "Extracting…"
          : "Installing…"
    : loading
      ? "Loading files…"
      : failed
        ? "Retry"
        : soundSlot
          ? "Use in Sounds"
          : running
            ? game === "deadlock"
              ? "Close Deadlock to install"
              : "Close TF2 to install"
            : hud
              ? "Install HUD"
              : "Install";
  const category = mod.subCategory ? `${mod.category} · ${mod.subCategory}` : mod.category;
  const hasInlineAudio = Boolean(mod.audioPreviewUrl);

  return (
    <article
      data-testid={`mods-gb-card-${mod.id}`}
      data-installed={installed ? "true" : undefined}
      aria-labelledby={titleId}
      aria-busy={working || undefined}
      className={`surface group flex min-w-0 flex-col overflow-hidden text-left transition-colors duration-150 ${
        installed || working ? "ring-2 ring-brand" : "hover:border-edge-strong"
      }`}
    >
      <div className="relative">
        {hasInlineAudio ? (
          <GameBananaAudioPreview
            mod={mod}
            audio={audioPreview}
            disabled={working}
            onToggle={() => onToggleAudio?.()}
            onSeek={(seconds) => onSeekAudio?.(seconds)}
          />
        ) : (
          <button
            type="button"
            disabled={working}
            tabIndex={working ? -1 : undefined}
            className="block w-full cursor-pointer text-left"
            aria-label={`View preview and details for ${mod.name} on GameBanana`}
            onClick={onView}
          >
            <GameBananaThumbnail mod={mod} />
          </button>
        )}
        {hasInlineAudio ? (
          <div className="pointer-events-none absolute top-2 right-2 left-2 flex flex-nowrap items-center justify-between gap-1.5 overflow-hidden">
            <div className="flex min-w-0 flex-nowrap items-center gap-1.5 overflow-hidden">
              {installed && !working ? (
                <span
                  data-testid={`mods-gb-installed-${mod.id}`}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-brand px-2 py-1 font-semibold text-[12px] text-on-brand leading-none"
                >
                  <Check size={13} weight="bold" aria-hidden="true" />
                  Installed
                </span>
              ) : null}
              <span className="badge min-w-0 truncate bg-panel">{category}</span>
            </div>
            {mod.mature ? <span className="badge shrink-0 bg-panel">Mature</span> : null}
          </div>
        ) : (
          <>
            {installed && !working ? (
              <span
                data-testid={`mods-gb-installed-${mod.id}`}
                className="pointer-events-none absolute top-2.5 left-2.5 inline-flex items-center gap-1.5 rounded-md bg-brand px-2.5 py-1.5 font-semibold text-[13px] text-on-brand leading-none"
              >
                <Check size={14} weight="bold" aria-hidden="true" />
                Installed
              </span>
            ) : null}
            {mod.mature ? (
              <span className="badge pointer-events-none absolute top-2 right-2 bg-panel">
                Mature
              </span>
            ) : null}
            <span className="badge pointer-events-none absolute bottom-2 left-2 bg-panel">
              {category}
            </span>
          </>
        )}
        {working ? (
          <div
            data-testid={`mods-gb-working-${mod.id}`}
            className="enter-fade absolute inset-0 flex flex-col items-center justify-center gap-2 bg-bg/80 px-4 text-center"
          >
            <Spinner size={22} />
            <span className="t-row">
              {installing
                ? installProgress?.stage === "downloading"
                  ? "Downloading"
                  : installProgress?.stage === "extracting"
                    ? "Extracting"
                    : soundSlot
                      ? "Preparing sounds"
                      : "Installing"
                : "Loading files"}
            </span>
            {installing && installProgress?.stage === "downloading" ? (
              installProgress.totalBytes !== null && installProgress.totalBytes > 0 ? (
                <>
                  <span className="t-meta tnum">
                    {formatModBytes(installProgress.downloadedBytes)} /{" "}
                    {formatModBytes(installProgress.totalBytes)}
                  </span>
                  <div className="h-1 w-32 overflow-hidden rounded-full bg-edge">
                    <div
                      className="h-full bg-brand transition-[width] duration-150"
                      style={{ width: `${percent ?? 0}%` }}
                    />
                  </div>
                </>
              ) : installProgress.downloadedBytes > 0 ? (
                <span className="t-meta tnum">
                  {formatModBytes(installProgress.downloadedBytes)}
                </span>
              ) : null
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="flex flex-1 flex-col gap-2 px-3 pt-2.5">
        <div className="min-w-0">
          <h3 id={titleId} className="t-row break-words leading-5">
            <button
              type="button"
              className="inline cursor-pointer text-left hover:underline"
              aria-label={`View ${mod.name} on GameBanana`}
              onClick={onView}
            >
              {mod.name}
            </button>
          </h3>
          <p className="t-meta mt-0.5 break-words">by {mod.author} · GameBanana</p>
        </div>
        <p className="t-meta tnum">{meta}</p>
        {mod.section === "mod" && mod.categoryId === GAMEBANANA_MAPS_CATEGORY ? (
          <p className="t-meta">{GAMEBANANA_MAP_NOTE}</p>
        ) : null}
        {failed ? (
          <p id={failureId} role="alert" className="t-meta text-error">
            {installState === "load-failed"
              ? "Could not read the author's files. Retry, or open it on GameBanana."
              : failureReason
                ? `${soundSlot ? "Could not prepare it" : "Install failed"}: ${failureReason}`
                : `${soundSlot ? "Could not prepare it" : "Install failed"}. Retry, or open it on GameBanana.`}
          </p>
        ) : null}
      </div>
      <div className="flex items-center gap-1 px-2 pt-2 pb-2">
        <button
          type="button"
          onClick={onView}
          aria-label={`${mod.name} on GameBanana`}
          title="Open on GameBanana"
          className="btn btn-quiet p-2"
        >
          <ArrowSquareOut size={15} />
        </button>
        {hud && installed ? (
          <button
            type="button"
            data-testid={`mods-gb-route-${mod.id}`}
            className="btn btn-ghost ml-auto"
            onClick={onOpenHud}
          >
            Open HUD
          </button>
        ) : installed && game === "deadlock" ? (
          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              data-testid={`mods-gb-files-${mod.id}`}
              className={`btn ${failed ? "btn-primary" : "btn-quiet"} gap-1.5`}
              aria-label={failed ? `Retry ${mod.name}` : `Browse files for ${mod.name}`}
              aria-describedby={failed ? failureId : undefined}
              disabled={working || locked || installBusy}
              onClick={onInstall}
            >
              {failed ? <ArrowClockwise size={15} /> : null}
              {working ? installLabel : failed ? "Retry" : "Files…"}
            </button>
            <button
              type="button"
              data-testid={`mods-gb-manage-${mod.id}`}
              className="btn btn-ghost"
              onClick={onManage}
            >
              Manage
            </button>
          </div>
        ) : installed ? (
          <button
            type="button"
            data-testid={`mods-gb-manage-${mod.id}`}
            className="btn btn-ghost ml-auto"
            onClick={onManage}
          >
            Manage
          </button>
        ) : (
          <button
            type="button"
            data-testid={`mods-gb-install-${mod.id}`}
            className={`btn ${failed ? "btn-primary" : "btn-ghost"} ml-auto gap-1.5`}
            aria-label={`${installLabel} ${mod.name}`}
            aria-describedby={failed ? failureId : undefined}
            disabled={working || installBusy || (locked && !soundSlot)}
            onClick={onInstall}
          >
            {failed ? <ArrowClockwise size={15} /> : null}
            {installLabel}
          </button>
        )}
      </div>
    </article>
  );
}

function GameBananaAudioPreview({
  mod,
  audio,
  disabled,
  onToggle,
  onSeek,
}: {
  mod: GameBananaMod;
  audio: GameBananaCardAudioState | null;
  disabled: boolean;
  onToggle: () => void;
  onSeek: (seconds: number) => void;
}) {
  const [brokenThumbUrl, setBrokenThumbUrl] = useState<string | null>(null);
  const status = audio?.status ?? "idle";
  const isPlaying = status === "playing";
  const isLoading = status === "loading";
  const isError = status === "error";
  const duration = audio?.duration ?? 0;
  const currentTime = audio?.currentTime ?? 0;
  const progressPct = duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;
  const showThumb = Boolean(mod.thumb && brokenThumbUrl !== mod.thumb);

  // Deterministic acoustic bar silhouette so cards look structured without network pre-fetching.
  const { activeBarsPath, idleBarsPath } = (() => {
    const count = 32;
    const step = 100 / count;
    const barW = step * 0.52;
    let activeD = "";
    let idleD = "";
    let hash = (mod.id * 2654435761) >>> 0;
    for (let i = 0; i < count; i += 1) {
      hash = Math.imul(hash ^ (i + 17), 16777619) >>> 0 || 1;
      const arch = Math.sin(((i + 0.5) / count) * Math.PI);
      const jitter = 0.45 + ((hash % 100) / 100) * 0.55;
      const h = Math.max(14, Math.min(82, Math.round(arch * jitter * 86)));
      const y = (100 - h) / 2;
      const x = i * step + (step - barW) / 2;
      const seg = `M${x.toFixed(2)},${y.toFixed(2)}h${barW.toFixed(2)}v${h.toFixed(2)}h-${barW.toFixed(2)}Z`;
      const pct = ((i + 0.5) / count) * 100;
      if (duration > 0 && pct <= progressPct) activeD += seg;
      else idleD += seg;
    }
    return { activeBarsPath: activeD, idleBarsPath: idleD };
  })();

  return (
    <div
      data-testid={`mods-gb-audio-${mod.id}`}
      className="relative flex aspect-[2/1] w-full flex-col justify-between overflow-hidden border-b border-edge bg-bg px-3 pt-9 pb-2.5"
    >
      {showThumb && mod.thumb ? (
        <>
          <img
            src={mod.thumb}
            alt=""
            loading="lazy"
            className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-35"
            onError={() => setBrokenThumbUrl(mod.thumb)}
          />
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-bg/55" />
        </>
      ) : (
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-3 top-9 bottom-8 h-[calc(100%-4.25rem)] w-[calc(100%-1.5rem)] opacity-35"
        >
          {idleBarsPath ? <path d={idleBarsPath} className="fill-edge-strong" /> : null}
          {activeBarsPath ? <path d={activeBarsPath} className="fill-brand" /> : null}
        </svg>
      )}

      <div className="relative z-10 flex flex-1 items-center justify-center">
        <button
          type="button"
          disabled={disabled}
          tabIndex={disabled ? -1 : undefined}
          data-testid={`mods-gb-audio-toggle-${mod.id}`}
          aria-label={
            isPlaying
              ? `Pause audio preview for ${mod.name}`
              : isLoading
                ? `Cancel loading audio preview for ${mod.name}`
                : `Play audio preview for ${mod.name}`
          }
          onClick={onToggle}
          className={`inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-full border transition-colors duration-150 ${
            isPlaying
              ? "border-brand bg-brand text-on-brand hover:bg-brand-hover"
              : "border-edge-strong bg-panel-raised/95 text-ink hover:border-brand hover:text-brand"
          }`}
        >
          {isLoading ? (
            <Spinner size={18} />
          ) : isPlaying ? (
            <Pause size={18} weight="fill" aria-hidden="true" />
          ) : (
            <Play size={18} weight="fill" aria-hidden="true" className="translate-x-0.5" />
          )}
        </button>
      </div>

      <div className="relative z-10 flex items-center gap-2">
        {isError ? (
          <p className="t-meta truncate text-error" role="status">
            {audio?.error || "Preview unavailable"}
          </p>
        ) : duration > 0 ? (
          <>
            <input
              type="range"
              disabled={disabled}
              tabIndex={disabled ? -1 : undefined}
              min={0}
              max={duration}
              step={duration < 1 ? 0.01 : 0.05}
              value={Math.min(currentTime, duration)}
              aria-label={`Seek audio preview for ${mod.name}`}
              data-testid={`mods-gb-audio-seek-${mod.id}`}
              onChange={(event) => onSeek(Number(event.target.value))}
              className="h-1 flex-1 cursor-pointer accent-[var(--color-brand)]"
            />
            <span className="t-meta tnum shrink-0 font-mono text-[11px]">
              {formatPreviewAudioReadout(currentTime, duration)}
            </span>
          </>
        ) : (
          <span className="t-meta inline-flex items-center gap-1.5 text-[11.5px]">
            <SpeakerHigh size={13} aria-hidden="true" />
            {isLoading
              ? "Loading audio preview…"
              : isPlaying
                ? "Playing preview…"
                : "Audio preview"}
          </span>
        )}
      </div>
    </div>
  );
}

function GameBananaThumbnail({ mod }: { mod: GameBananaMod }) {
  // A failed image should not leave a browser icon or collapse the card.
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const broken = mod.thumb !== null && brokenUrl === mod.thumb;
  const image =
    mod.thumb && !broken ? (
      <img
        src={mod.thumb}
        alt=""
        loading="lazy"
        className="h-full w-full bg-bg object-cover"
        onError={() => setBrokenUrl(mod.thumb)}
      />
    ) : null;
  return (
    <span className="relative block aspect-[2/1] shrink-0 overflow-hidden border-b border-edge bg-bg">
      {image ?? (
        <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-[12px] text-ink-muted">
          <Image size={25} aria-hidden="true" />
          No preview
        </span>
      )}
    </span>
  );
}
