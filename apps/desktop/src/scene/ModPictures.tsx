import { X } from "@phosphor-icons/react";
import { type ReactNode, useState } from "react";
import { Spinner } from "../components/ui/Spinner";
import type { GameBananaMod } from "../lib/bridge";
import { gameBananaVariantFacts, gameBananaVariantOversized } from "../lib/gamebanana-browser-ui";
import type { SceneInstall } from "./useSceneInstall";
import "./scene.css";

export function picturesOf(mod: GameBananaMod): string[] {
  if (mod.images && mod.images.length > 0) return mod.images;
  return mod.thumb ? [mod.thumb] : [];
}

export function installPercent(install: SceneInstall | null): number | null {
  if (install?.at !== "installing" || install.progress?.stage !== "downloading") return null;
  const { downloadedBytes, totalBytes } = install.progress;
  return totalBytes ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : null;
}

/** Work in progress, over the picture of the mod it belongs to. */
export function InstallCover({ install }: { install: SceneInstall | null }) {
  if (install?.at !== "installing" && install?.at !== "files") return null;
  const percent = installPercent(install);
  const label =
    install.at === "files"
      ? "Loading files"
      : install.progress?.stage === "downloading"
        ? percent === null
          ? "Downloading"
          : `Downloading ${percent}%`
        : "Installing";
  return (
    <span className="scene-cover" role="status">
      <Spinner size={22} />
      <span className="tnum">{label}</span>
      {percent !== null ? <i style={{ width: `${percent}%` }} /> : null}
    </span>
  );
}

/** A mod that isn't on this computer yet, by its author's own pictures. */
export function ModPictures({
  mod,
  install,
  blocked,
  installed = false,
  action = "Install",
  notes,
  inDialog = false,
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
  onGet: () => void;
  onChoose: (fileId: number) => void;
  onCancel: (fileId: number) => void;
  onOpen: () => void;
  onClose?: () => void;
}) {
  const [index, setIndex] = useState(0);
  const pictures = picturesOf(mod);
  const working = install?.at === "installing" || install?.at === "files";
  return (
    <figure
      className={`scene-shots ${inDialog ? "is-dialog" : ""}`}
      data-testid="scene-mod-pictures"
    >
      <div className={pictures.length > 0 ? "scene-shot" : "scene-shot is-empty"}>
        {pictures[index] ? (
          <img key={pictures[index]} src={pictures[index]} alt={mod.name} />
        ) : (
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
        {installed && !working ? (
          <span className="scene-shot-on">Installed</span>
        ) : install?.at === "choose" ? null : install?.at === "installing" &&
          install.progress?.stage === "downloading" ? (
          <button
            type="button"
            data-testid="scene-cancel"
            className="btn btn-ghost"
            onClick={() => onCancel(install.fileId)}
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
      {install?.at === "choose" ? (
        <ul className="scene-files" data-testid="scene-files">
          {install.variants.map((variant) => (
            <li key={variant.id}>
              <button
                type="button"
                disabled={
                  !variant.supported || gameBananaVariantOversized(variant) || blocked !== null
                }
                onClick={() => onChoose(variant.id)}
              >
                <b>{variant.description || variant.fileName}</b>
                <small>{gameBananaVariantFacts(variant)}</small>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </figure>
  );
}
