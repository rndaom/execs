import { X } from "@phosphor-icons/react";
import { type ReactNode, useEffect, useState } from "react";
import { Spinner } from "../components/ui/Spinner";
import { useDownload } from "../deadlock-scene/downloads";
import type { GameBananaMod } from "../lib/bridge";
import type { GameId } from "../lib/game";
import {
  canStopInstall,
  gameBananaVariantFacts,
  gameBananaVariantOversized,
  INSTALL_STAGE,
} from "../lib/gamebanana-browser-ui";
import { keepOpenedPicture } from "../lib/pack-pictures";
import type { SceneInstall } from "./useSceneInstall";
import "./scene.css";

/** For listings whose files are mods of their own, such as a skin and its portraits. */
export type SeveralFiles = {
  /** The files the profile has already. */
  have: ReadonlySet<number>;
  onChoose: (fileIds: number[]) => void;
};

export function picturesOf(mod: GameBananaMod): string[] {
  if (mod.images && mod.images.length > 0) return mod.images;
  return mod.thumb ? [mod.thumb] : [];
}

export function installPercent(install: SceneInstall | null): number | null {
  if (install?.at !== "installing" || install.progress?.stage !== "downloading") return null;
  const { downloadedBytes, totalBytes } = install.progress;
  return totalBytes ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : null;
}

function useDisplayedInstall(local: SceneInstall | null, mod?: GameBananaMod): SceneInstall | null {
  const download = useDownload(mod);
  return download
    ? { id: download.id, at: "installing", fileId: download.fileId, progress: download }
    : local;
}

/** Work in progress, over the picture of the mod it belongs to. */
export function InstallCover({
  install: local,
  mod,
}: {
  install: SceneInstall | null;
  mod?: GameBananaMod;
}) {
  const install = useDisplayedInstall(local, mod);
  if (install?.at !== "installing" && install?.at !== "files") return null;
  const percent = installPercent(install);
  const label =
    install.at === "files"
      ? "Loading files"
      : install.progress?.stage === "downloading"
        ? percent === null
          ? "Downloading"
          : `Downloading ${percent}%`
        : INSTALL_STAGE[install.progress?.stage ?? "installing"];
  return (
    <span className="scene-cover" role="status">
      {install.at === "installing" && install.progress?.stage === "queued" ? null : (
        <Spinner size={22} />
      )}
      <span className="tnum">{label}</span>
      {percent !== null ? <i style={{ width: `${percent}%` }} /> : null}
    </span>
  );
}

/** A mod that isn't on this computer yet, by its author's own pictures. */
export function ModPictures({
  mod,
  install: local,
  blocked,
  installed = false,
  action = "Install",
  notes,
  inDialog = false,
  game = "tf2",
  several,
  onGet,
  onChoose,
  onCancel,
  onOpen,
  onClose,
}: {
  mod: GameBananaMod;
  /** This mod's own install, if one is under way. */
  install: SceneInstall | null;
  /** Why nothing can be installed right now. */
  blocked: string | null;
  /** The profile has it already, so there is nothing to install. */
  installed?: boolean;
  action?: string;
  /** What to know before installing it. */
  notes?: ReactNode;
  /** A dialog around it brings the frame. */
  inDialog?: boolean;
  game?: GameId;
  /** More than one file can be chosen, also when some are installed. */
  several?: SeveralFiles;
  onGet: () => void;
  onChoose: (fileId: number) => void;
  /** Leave it out where a download can't be stopped. */
  onCancel?: (fileId: number) => void;
  onOpen: () => void;
  onClose?: () => void;
}) {
  const [index, setIndex] = useState(0);
  const install = useDisplayedInstall(local, mod);
  const pictures = picturesOf(mod);
  const working = install?.at === "installing" || install?.at === "files";
  const variants = install?.at === "choose" ? install.variants : null;
  const [picked, setPicked] = useState<readonly number[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another list starts without a choice.
  useEffect(() => setPicked([]), [variants]);
  return (
    <figure
      className={`scene-shots ${inDialog ? "is-dialog" : ""}`}
      data-testid="scene-mod-pictures"
    >
      <div className={pictures.length > 0 ? "scene-shot" : "scene-shot is-empty"}>
        {pictures[index] ? (
          <img
            key={pictures[index]}
            src={pictures[index]}
            alt={mod.name}
            onLoad={() => {
              if (index === 0 && mod.images?.length) keepOpenedPicture(mod, pictures[0]);
            }}
          />
        ) : working ? null : (
          <span className="t-meta">No picture</span>
        )}
        <InstallCover install={install} />
      </div>
      <figcaption>
        <span className="scene-shot-name">
          <button type="button" title="Open on GameBanana" onClick={onOpen}>
            {mod.name}
          </button>
          <small>{mod.author}</small>
        </span>
        {pictures.length > 1 ? (
          <span className="scene-dots">
            {pictures.map((picture, i) => (
              <button
                key={picture}
                type="button"
                aria-label={`Picture ${i + 1}`}
                aria-pressed={i === index}
                onClick={() => setIndex(i)}
              />
            ))}
          </span>
        ) : null}
        {several && variants ? (
          <button
            type="button"
            data-testid="scene-get-several"
            className="btn btn-primary"
            disabled={picked.length === 0 || blocked !== null}
            title={blocked ?? undefined}
            onClick={() => several.onChoose([...picked])}
          >
            {picked.length > 1 ? `Install ${picked.length} files` : "Install"}
          </button>
        ) : installed && !working && !(several && install?.at === "failed") ? (
          <>
            <span className="scene-shot-on">Installed</span>
            {several ? (
              <button
                type="button"
                data-testid="scene-more-files"
                className="btn btn-ghost"
                disabled={blocked !== null}
                title={blocked ?? undefined}
                onClick={onGet}
              >
                Other files
              </button>
            ) : null}
          </>
        ) : install?.at === "files" && game === "deadlock" && onClose ? (
          <button
            type="button"
            data-testid="scene-cancel"
            className="btn btn-ghost"
            onClick={onClose}
          >
            Cancel
          </button>
        ) : install?.at === "choose" ? null : onCancel &&
          install?.at === "installing" &&
          canStopInstall(install.progress, game) ? (
          <button
            type="button"
            data-testid="scene-cancel"
            className="btn btn-ghost"
            // Of several files, the one that is on its way now.
            onClick={() => onCancel(install.progress?.fileId ?? install.fileId)}
          >
            Cancel
          </button>
        ) : (
          <button
            type="button"
            data-testid="scene-get"
            className="btn btn-primary"
            disabled={working || blocked !== null}
            title={blocked ?? undefined}
            onClick={() =>
              install?.at === "failed" && install.kept !== undefined
                ? onChoose(install.kept)
                : onGet()
            }
          >
            {install?.at === "failed" && install.kept === undefined ? "Try again" : action}
          </button>
        )}
        {onClose ? (
          <button
            type="button"
            className="btn btn-quiet p-2"
            aria-label="Close pictures"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        ) : null}
      </figcaption>
      {install?.at === "failed" ? (
        <p role="alert" className="scene-shot-note">
          {install.reason}
        </p>
      ) : null}
      {notes}
      {variants ? (
        <ul
          className="scene-files"
          data-testid="scene-files"
          data-several={several ? "true" : undefined}
        >
          {variants.map((variant) => {
            const own = [
              several?.have.has(variant.id) ? "Installed" : null,
              several && variant.description ? variant.fileName : null,
              gameBananaVariantFacts(variant, undefined, game),
            ];
            return (
              <li key={variant.id}>
                <button
                  type="button"
                  data-testid={several ? `scene-file-${variant.id}` : undefined}
                  aria-pressed={several ? picked.includes(variant.id) : undefined}
                  disabled={
                    !variant.supported ||
                    gameBananaVariantOversized(variant, game) ||
                    blocked !== null
                  }
                  onClick={() => {
                    if (!several) onChoose(variant.id);
                    else
                      setPicked((current) =>
                        current.includes(variant.id)
                          ? current.filter((id) => id !== variant.id)
                          : [...current, variant.id],
                      );
                  }}
                >
                  <b>{variant.description || variant.fileName}</b>
                  <small>{own.filter(Boolean).join(" · ")}</small>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </figure>
  );
}
