import { X } from "@phosphor-icons/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Spinner } from "../../components/ui/Spinner";
import type { Api } from "../../lib/api";
import type { HudAlbumImage, HudCatalogEntry, HudStat } from "../../lib/bridge";
import {
  hudAuthorCopy,
  hudDisplayName,
  hudPictures,
  hudStatCopy,
  stepHudScreenshot,
} from "../../lib/hud-ui";

/** The author's own screenshots, over the scene. */
export function HudPictures({
  api,
  entry,
  stat,
  onOpen,
  onClose,
}: {
  api: Pick<Api, "getHudAlbum">;
  entry: HudCatalogEntry;
  stat: HudStat | undefined;
  onOpen: (url: string) => void;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [album, setAlbum] = useState<HudAlbumImage[] | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  const request = useRef(0);
  const load = useCallback(
    async (refresh: boolean) => {
      const own = ++request.current;
      setState("loading");
      try {
        const images = await api.getHudAlbum(entry.id, refresh);
        if (own !== request.current) return;
        setAlbum(images);
        setState("idle");
      } catch {
        if (own === request.current) setState("failed");
      }
    },
    [api, entry.id],
  );
  useEffect(() => {
    if (entry.album) void load(false);
    return () => {
      request.current += 1;
    };
  }, [entry.album, load]);

  const pictures = useMemo(
    () => hudPictures(entry, album).filter((picture) => !broken.has(picture.url)),
    [entry, album, broken],
  );
  const count = pictures.length;
  const at = Math.min(index, Math.max(0, count - 1));
  const current = pictures[at];

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      if (event.defaultPrevented || (event.target as HTMLElement | null)?.closest?.("input"))
        return;
      event.preventDefault();
      setIndex(stepHudScreenshot(at, event.key === "ArrowRight" ? 1 : -1, count));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [at, count]);

  const facts = [
    hudStatCopy(stat),
    entry.flags.join(", "),
    entry.contributors?.length ? `with ${entry.contributors.join(", ")}` : null,
  ].filter(Boolean);
  const { album: page } = entry;
  return (
    <figure className="scene-shots" data-testid="hud-pictures">
      <div className={current || state === "loading" ? "scene-shot" : "scene-shot is-empty"}>
        {current ? (
          <img
            key={current.url}
            src={current.url}
            alt={`${hudDisplayName(entry)}, ${at + 1} of ${count}`}
            onError={() => setBroken((known) => new Set(known).add(current.url))}
          />
        ) : state === "loading" ? (
          <Spinner size={22} label="Loading pictures" />
        ) : (
          <span className="t-meta">No pictures</span>
        )}
      </div>
      <figcaption>
        <span className="scene-shot-name">
          <button type="button" title="Open on comfig.app" onClick={() => onOpen(entry.comfigUrl)}>
            {hudDisplayName(entry)}
          </button>
          <small>{[hudAuthorCopy(entry), ...facts].join(" · ")}</small>
        </span>
        {count > 1 ? (
          <span className="scene-dots">
            {pictures.map((picture, i) => (
              <button
                key={picture.url}
                type="button"
                aria-label={`Picture ${i + 1}`}
                aria-pressed={i === at}
                onClick={() => setIndex(i)}
              />
            ))}
          </span>
        ) : null}
        {page && state === "failed" ? (
          <button type="button" className="panel-link" onClick={() => onOpen(page)}>
            Open album
          </button>
        ) : null}
        {page && state !== "loading" ? (
          <button type="button" className="panel-link" onClick={() => void load(true)}>
            {state === "failed" ? "Try again" : "Refresh"}
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn-quiet p-2"
          aria-label="Close pictures"
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </figcaption>
    </figure>
  );
}
