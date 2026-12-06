import {
  ArrowCounterClockwise,
  Cube,
  Image,
  MagnifyingGlass,
  Play,
  SpeakerHigh,
  Stop,
} from "@phosphor-icons/react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Api } from "../lib/api";
import type {
  DecodedSourceModel,
  ModInspectInventory,
  ModInspectTexture,
  ModRecord,
} from "../lib/bridge";
import { invokeErrorMessage } from "../lib/bridge";
import { decodeBase64Bytes, rgbaBase64ToDataUrl, skinFamilyLabel } from "../lib/model-viewer-ui";
import { formatModBytes } from "../lib/mods-ui";
import { ClassTabs } from "./ui/ClassTabs";
import { Modal } from "./ui/Modal";
import { Segmented } from "./ui/Segmented";
import { Loading } from "./ui/Spinner";

const SourceModelCanvas = lazy(() => import("./SourceModelCanvas"));

type InspectTab = "models" | "textures" | "sounds";

/**
 * Interactive 3D model, texture (VTF), and sound inspector for any installed
 * TF2 custom pack. All reads stay strictly read-only on the profile's stored
 * pack and local TF2 VPKs.
 */
export function ModInspectModal({
  api,
  mod,
  onClose,
}: {
  api: Api;
  mod: ModRecord | null;
  onClose: () => void;
}) {
  const [inventory, setInventory] = useState<ModInspectInventory | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<InspectTab>("models");
  const [filter, setFilter] = useState("");

  // 3D model viewer state
  const [selectedModelPath, setSelectedModelPath] = useState<string | null>(null);
  const [compareStock, setCompareStock] = useState(false);
  const [skinIndex, setSkinIndex] = useState(0);
  const [wireframe, setWireframe] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const [decodedModel, setDecodedModel] = useState<DecodedSourceModel | null>(null);
  const [modelLoading, setModelLoading] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);

  // VTF texture viewer state
  const [selectedTexturePath, setSelectedTexturePath] = useState<string | null>(null);
  const [decodedTexture, setDecodedTexture] = useState<ModInspectTexture | null>(null);
  const [textureLoading, setTextureLoading] = useState(false);
  const [textureError, setTextureError] = useState<string | null>(null);

  // Sound audition state
  const [playingSound, setPlayingSound] = useState<string | null>(null);
  const [soundLoading, setSoundLoading] = useState<string | null>(null);
  const [soundError, setSoundError] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);

  const stopSound = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    setPlayingSound(null);
  }, []);

  useEffect(() => () => stopSound(), [stopSound]);

  // Load pack inventory whenever the inspected mod changes.
  useEffect(() => {
    stopSound();
    setFilter("");
    setError(null);
    setInventory(null);
    setDecodedModel(null);
    setModelError(null);
    setDecodedTexture(null);
    setTextureError(null);
    setSoundError(null);
    setCompareStock(false);
    setSkinIndex(0);
    setWireframe(false);
    if (!mod) return;

    let cancelled = false;
    setLoading(true);
    api
      .inspectProfileMod(mod.id)
      .then((inv) => {
        if (cancelled) return;
        setInventory(inv);
        if (inv.models.length > 0) {
          setTab("models");
          setSelectedModelPath(inv.models[0].path);
        } else if (inv.textures.length > 0) {
          setTab("textures");
          setSelectedTexturePath(inv.textures[0].path);
        } else if (inv.sounds.length > 0) {
          setTab("sounds");
        } else {
          setTab("models");
        }
        if (inv.textures.length > 0) {
          setSelectedTexturePath(inv.textures[0].path);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(invokeErrorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api, mod, stopSound]);

  // Decode selected 3D model (mod or stock counterpart).
  useEffect(() => {
    if (!mod || tab !== "models" || !selectedModelPath) return;
    let cancelled = false;
    setModelLoading(true);
    setModelError(null);
    api
      .loadProfileModModel(mod.id, selectedModelPath, compareStock)
      .then((decoded) => {
        if (cancelled) return;
        setDecodedModel(decoded);
        setSkinIndex((prev) => (prev < decoded.skinFamilies.length ? prev : 0));
      })
      .catch((err) => {
        if (!cancelled) {
          setDecodedModel(null);
          setModelError(invokeErrorMessage(err));
        }
      })
      .finally(() => {
        if (!cancelled) setModelLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api, mod, tab, selectedModelPath, compareStock]);

  // Decode selected VTF texture.
  useEffect(() => {
    if (!mod || tab !== "textures" || !selectedTexturePath) return;
    let cancelled = false;
    setTextureLoading(true);
    setTextureError(null);
    api
      .loadProfileModTexture(mod.id, selectedTexturePath)
      .then((tex) => {
        if (!cancelled) setDecodedTexture(tex);
      })
      .catch((err) => {
        if (!cancelled) {
          setDecodedTexture(null);
          setTextureError(invokeErrorMessage(err));
        }
      })
      .finally(() => {
        if (!cancelled) setTextureLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api, mod, tab, selectedTexturePath]);

  const textureUrl = useMemo(() => {
    if (!decodedTexture) return null;
    return rgbaBase64ToDataUrl(decodedTexture.width, decodedTexture.height, decodedTexture.rgbaB64);
  }, [decodedTexture]);

  if (!mod) return null;

  const query = filter.trim().toLowerCase();
  const filteredModels = (inventory?.models ?? []).filter(
    (m) => !query || m.path.toLowerCase().includes(query) || m.label.toLowerCase().includes(query),
  );
  const filteredTextures = (inventory?.textures ?? []).filter(
    (t) => !query || t.path.toLowerCase().includes(query) || t.label.toLowerCase().includes(query),
  );
  const filteredSounds = (inventory?.sounds ?? []).filter(
    (s) => !query || s.path.toLowerCase().includes(query) || s.label.toLowerCase().includes(query),
  );

  const selectedModelEntry = inventory?.models.find((m) => m.path === selectedModelPath) ?? null;

  async function togglePlaySound(soundPath: string) {
    if (!mod) return;
    if (playingSound === soundPath) {
      stopSound();
      return;
    }
    stopSound();
    setSoundLoading(soundPath);
    setSoundError(null);
    try {
      const loaded = await api.loadProfileModSound(mod.id, soundPath);
      const bytes = decodeBase64Bytes(loaded.dataB64);
      const buffer = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(buffer).set(bytes);
      const url = URL.createObjectURL(new Blob([buffer], { type: loaded.mime }));
      const audio = new Audio(url);
      audioUrlRef.current = url;
      audioRef.current = audio;
      setPlayingSound(soundPath);
      audio.onended = () => stopSound();
      audio.onerror = () => {
        setSoundError("Browser audio could not play this clip.");
        stopSound();
      };
      await audio.play();
    } catch (err) {
      setSoundError(invokeErrorMessage(err));
      stopSound();
    } finally {
      setSoundLoading(null);
    }
  }

  return (
    <Modal
      open
      title={`Inspect ${mod.name}`}
      testId="mod-inspect-modal"
      className="fixed top-1/2 left-1/2 max-h-[calc(100dvh-2rem)] w-[min(860px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto sm:p-6"
      onClose={() => {
        stopSound();
        onClose();
      }}
    >
      <p className="t-meta mb-3">
        tf/custom/{mod.inactivePack ?? mod.pack}
        {inventory
          ? ` · ${inventory.models.length} ${inventory.models.length === 1 ? "model" : "models"} · ${inventory.textures.length} ${inventory.textures.length === 1 ? "texture" : "textures"} · ${inventory.sounds.length} ${inventory.sounds.length === 1 ? "sound" : "sounds"}`
          : ""}
      </p>

      {loading ? (
        <div className="py-12">
          <Loading>Reading pack contents…</Loading>
        </div>
      ) : error ? (
        <p className="t-meta text-warn" role="alert">
          {error}
        </p>
      ) : inventory ? (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-edge pb-2">
            <ClassTabs
              tabs={[
                { id: "models", label: "3D models", meta: inventory.models.length },
                { id: "textures", label: "Textures", meta: inventory.textures.length },
                { id: "sounds", label: "Sounds", meta: inventory.sounds.length },
              ]}
              selected={tab}
              label="Pack asset type"
              idPrefix="mod-inspect-tab"
              panelId="mod-inspect-panel"
              onSelect={(next) => {
                setTab(next);
                setFilter("");
              }}
            />
            <label className="relative min-w-44 max-w-xs flex-1">
              <span className="sr-only">Filter pack files</span>
              <MagnifyingGlass
                size={14}
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-muted"
              />
              <input
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter files…"
                className="field w-full py-1.5 pr-2.5 pl-8 text-[12px] text-ink placeholder:text-ink-faint focus:outline-none"
              />
            </label>
          </div>

          <div id="mod-inspect-panel" role="tabpanel" aria-labelledby={`mod-inspect-tab-${tab}`}>
            {tab === "models" ? (
              inventory.models.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  <Cube size={28} className="mb-2 text-ink-muted" />
                  <p className="t-body text-ink">No 3D models in this pack.</p>
                  <p className="t-meta mt-1">
                    Check the Textures or Sounds tabs if this pack replaces materials or audio.
                  </p>
                </div>
              ) : (
                <div className="grid gap-4 md:grid-cols-[220px_minmax(0,1fr)]">
                  <ul
                    data-testid="mod-inspect-model-list"
                    className="max-h-[420px] list-none space-y-1 overflow-y-auto p-0 pr-1"
                  >
                    {filteredModels.map((entry) => {
                      const active = entry.path === selectedModelPath;
                      return (
                        <li key={entry.path}>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedModelPath(entry.path);
                              setCompareStock(false);
                              setSkinIndex(0);
                            }}
                            className={`w-full rounded-[6px] border px-2.5 py-2 text-left transition-colors ${
                              active
                                ? "border-brand bg-panel text-ink"
                                : "border-transparent bg-transparent text-ink-muted hover:border-edge hover:bg-panel/50 hover:text-ink"
                            }`}
                          >
                            <span className="block truncate text-[13px] font-medium">
                              {entry.label}
                            </span>
                            <span className="mt-0.5 block truncate font-mono text-[11px] text-ink-faint">
                              {entry.hasStockCounterpart ? "Replaces stock TF2" : entry.path}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>

                  <div className="min-w-0 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {selectedModelEntry?.hasStockCounterpart ? (
                          <Segmented<"mod" | "stock">
                            label="Model source"
                            size="sm"
                            testIdPrefix="mod-inspect-source"
                            value={compareStock ? "stock" : "mod"}
                            options={[
                              { id: "mod", label: "Mod" },
                              { id: "stock", label: "Stock TF2" },
                            ]}
                            onChange={(v) => setCompareStock(v === "stock")}
                          />
                        ) : null}
                        {decodedModel && decodedModel.skinFamilies.length > 1 ? (
                          <Segmented<string>
                            label="Model skin"
                            size="sm"
                            testIdPrefix="mod-inspect-skin"
                            value={String(skinIndex)}
                            options={decodedModel.skinFamilies.slice(0, 6).map((_, idx) => ({
                              id: String(idx),
                              label: skinFamilyLabel(idx, decodedModel.skinFamilies.length),
                            }))}
                            onChange={(v) => setSkinIndex(Number(v))}
                          />
                        ) : null}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setWireframe((w) => !w)}
                          className={`btn btn-quiet px-2 py-1 text-[12px] ${wireframe ? "text-brand" : ""}`}
                        >
                          Wireframe
                        </button>
                        <button
                          type="button"
                          onClick={() => setResetKey((k) => k + 1)}
                          className="btn btn-quiet px-2 py-1 text-[12px]"
                        >
                          <ArrowCounterClockwise size={13} aria-hidden="true" />
                          Reset view
                        </button>
                      </div>
                    </div>

                    <div className="relative h-[340px] w-full">
                      {modelLoading ? (
                        <div className="flex h-full items-center justify-center rounded-[6px] border border-edge bg-bg">
                          <Loading>Decoding 3D model…</Loading>
                        </div>
                      ) : modelError ? (
                        <div className="flex h-full items-center justify-center rounded-[6px] border border-edge bg-bg px-4 text-center">
                          <p className="t-meta text-warn">{modelError}</p>
                        </div>
                      ) : decodedModel ? (
                        <Suspense
                          fallback={
                            <div className="flex h-full items-center justify-center rounded-[6px] border border-edge bg-bg">
                              <Loading>Starting 3D viewer…</Loading>
                            </div>
                          }
                        >
                          <SourceModelCanvas
                            model={decodedModel}
                            skinIndex={skinIndex}
                            wireframe={wireframe}
                            resetKey={resetKey}
                            className="h-full w-full"
                            testId="mod-inspect-canvas"
                          />
                        </Suspense>
                      ) : null}
                    </div>

                    {decodedModel ? (
                      <p className="t-meta tnum flex flex-wrap items-center justify-between gap-2">
                        <span className="truncate font-mono text-[11px]">
                          {decodedModel.modelPath}
                        </span>
                        <span>
                          {decodedModel.triangleCount.toLocaleString()} tris ·{" "}
                          {decodedModel.vertexCount.toLocaleString()} verts · Drag to orbit, scroll
                          to zoom
                        </span>
                      </p>
                    ) : null}
                  </div>
                </div>
              )
            ) : null}

            {tab === "textures" ? (
              inventory.textures.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  <Image size={28} className="mb-2 text-ink-muted" />
                  <p className="t-body text-ink">No VTF textures in this pack.</p>
                </div>
              ) : (
                <div className="grid gap-4 md:grid-cols-[220px_minmax(0,1fr)]">
                  <ul
                    data-testid="mod-inspect-texture-list"
                    className="max-h-[420px] list-none space-y-1 overflow-y-auto p-0 pr-1"
                  >
                    {filteredTextures.map((entry) => {
                      const active = entry.path === selectedTexturePath;
                      return (
                        <li key={entry.path}>
                          <button
                            type="button"
                            onClick={() => setSelectedTexturePath(entry.path)}
                            className={`w-full rounded-[6px] border px-2.5 py-2 text-left transition-colors ${
                              active
                                ? "border-brand bg-panel text-ink"
                                : "border-transparent bg-transparent text-ink-muted hover:border-edge hover:bg-panel/50 hover:text-ink"
                            }`}
                          >
                            <span className="block truncate text-[13px] font-medium">
                              {entry.label}
                            </span>
                            <span className="mt-0.5 block truncate font-mono text-[11px] text-ink-faint">
                              {formatModBytes(entry.bytes)}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>

                  <div className="min-w-0 space-y-2.5">
                    <div className="mod-texture-stage flex h-[340px] items-center justify-center overflow-hidden rounded-[6px] border border-edge p-4">
                      {textureLoading ? (
                        <Loading>Decoding VTF…</Loading>
                      ) : textureError ? (
                        <p className="t-meta text-warn">{textureError}</p>
                      ) : textureUrl ? (
                        <img
                          src={textureUrl}
                          alt={decodedTexture?.path ?? "Decoded VTF texture"}
                          data-testid="mod-inspect-texture-img"
                          className="max-h-full max-w-full object-contain"
                        />
                      ) : null}
                    </div>
                    {decodedTexture ? (
                      <p className="t-meta tnum flex flex-wrap items-center justify-between gap-2">
                        <span className="truncate font-mono text-[11px]">
                          {decodedTexture.path}
                        </span>
                        <span>
                          {decodedTexture.width} × {decodedTexture.height}
                          {decodedTexture.frames > 1 ? ` · ${decodedTexture.frames} frames` : ""}
                        </span>
                      </p>
                    ) : null}
                  </div>
                </div>
              )
            ) : null}

            {tab === "sounds" ? (
              inventory.sounds.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  <SpeakerHigh size={28} className="mb-2 text-ink-muted" />
                  <p className="t-body text-ink">No audio files in this pack.</p>
                </div>
              ) : (
                <div className="space-y-2">
                  {soundError ? (
                    <p className="t-meta text-warn" role="alert">
                      {soundError}
                    </p>
                  ) : null}
                  <ul
                    data-testid="mod-inspect-sound-list"
                    className="max-h-[380px] list-none divide-y divide-edge overflow-y-auto rounded-[6px] border border-edge p-0"
                  >
                    {filteredSounds.map((entry) => {
                      const playing = playingSound === entry.path;
                      const busy = soundLoading === entry.path;
                      return (
                        <li
                          key={entry.path}
                          className="flex items-center justify-between gap-3 px-3 py-2.5"
                        >
                          <div className="min-w-0">
                            <span className="t-row block truncate">{entry.label}</span>
                            <span className="block truncate font-mono text-[11px] text-ink-faint">
                              {entry.path} · {formatModBytes(entry.bytes)}
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void togglePlaySound(entry.path)}
                            className="btn btn-ghost shrink-0"
                          >
                            {playing ? (
                              <>
                                <Stop size={13} aria-hidden="true" />
                                Stop
                              </>
                            ) : (
                              <>
                                <Play size={13} aria-hidden="true" />
                                {busy ? "Loading…" : "Play"}
                              </>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )
            ) : null}
          </div>
        </>
      ) : null}
      <div className="mt-5 flex justify-end border-t border-edge pt-4">
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => {
            stopSound();
            onClose();
          }}
        >
          Close
        </button>
      </div>
    </Modal>
  );
}
