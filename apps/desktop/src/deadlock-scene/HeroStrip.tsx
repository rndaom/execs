import { type CSSProperties, type KeyboardEvent, useEffect, useRef } from "react";
import type { DeadlockSceneHero, DeadlockSceneState } from "../lib/bridge";

/** The heroes for whom a mod is installed, whether or not it is on. */
function modded(scene: DeadlockSceneState): ReadonlySet<string> {
  return new Set(
    scene.mods.flatMap((mod) => mod.touches.flatMap(({ hero }) => (hero ? [hero] : []))),
  );
}

/** Where a key leads from this hero, or null for any other key. */
export function heroBeside(
  heroes: readonly DeadlockSceneHero[],
  hero: string,
  key: string,
): string | null {
  const at = heroes.findIndex(({ id }) => id === hero);
  const step = { ArrowLeft: -1, ArrowRight: 1 }[key];
  if (step) return heroes[(at + step + heroes.length) % heroes.length]?.id ?? null;
  if (key === "Home") return heroes[0]?.id ?? null;
  return key === "End" ? (heroes.at(-1)?.id ?? null) : null;
}

/** Every hero as a small picture, below the scene. */
export function HeroStrip({
  scene,
  hero,
  portraitOf,
  onHero,
  onOpen,
}: {
  scene: DeadlockSceneState;
  hero: string;
  portraitOf: (hero: string) => string | undefined;
  onHero: (hero: string) => void;
  /** The hero that already stands there was chosen again. */
  onOpen: () => void;
}) {
  const list = useRef<HTMLElement | null>(null);
  const { heroes } = scene;
  const withMods = modded(scene);
  // Where the heroes don't all fit, the chosen one stays in sight.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another hero was chosen.
  useEffect(() => {
    list.current
      ?.querySelector<HTMLElement>('[aria-pressed="true"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [hero]);
  const onKey = (event: KeyboardEvent) => {
    const next = heroBeside(heroes, hero, event.key);
    if (!next) return;
    event.preventDefault();
    onHero(next);
    list.current?.querySelector<HTMLElement>(`[data-hero="${next}"]`)?.focus();
  };
  return (
    <nav
      ref={list}
      className="heroes"
      aria-label="Heroes"
      style={
        {
          "--heroes": heroes.length,
          "--heroes-half": Math.ceil(heroes.length / 2),
        } as CSSProperties
      }
      onKeyDown={onKey}
    >
      {heroes.map(({ id, name }) => {
        const picture = portraitOf(id);
        return (
          <button
            key={id}
            type="button"
            data-hero={id}
            aria-pressed={id === hero}
            aria-label={withMods.has(id) ? `${name}, has mods` : name}
            tabIndex={id === hero ? 0 : -1}
            onClick={() => (id === hero ? onOpen() : onHero(id))}
          >
            <span className="hero-picture">
              {picture ? <img src={picture} alt="" draggable={false} /> : name.slice(0, 2)}
            </span>
            {withMods.has(id) ? <i /> : null}
            <span className="hero-name">{name}</span>
          </button>
        );
      })}
    </nav>
  );
}
