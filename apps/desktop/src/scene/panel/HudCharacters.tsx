import { useEffect, useId, useState } from "react";
import type { HudSchemaControl } from "../../lib/bridge";
import { loadHudFont } from "../hud";
import { PanelTile, PanelTiles } from "./Panel";

/**
 * A choice between characters that each draw something in a font of the HUD, such
 * as a crosshair. Its line shows the one in use and opens the others.
 */
export function HudCharacters({
  control: { label, choices = [], shownIn },
  value,
  readFont,
  onPick,
}: {
  control: HudSchemaControl;
  value: string;
  readFont?: (file: string, label: string) => Promise<ArrayBuffer>;
  onPick: (value: string) => void;
}) {
  // Null where the font can't be read, so the characters themselves show.
  const [font, setFont] = useState<string | null>();
  const { file, name } = shownIn ?? {};
  useEffect(() => {
    let current = true;
    const load = async () => {
      if (!readFont || !file || !name) return null;
      return loadHudFont(await readFont(file, name));
    };
    load()
      .catch(() => null)
      .then((family) => {
        if (current) setFont(family);
      });
    return () => {
      current = false;
    };
  }, [readFont, file, name]);
  const id = useId();
  const [open, setOpen] = useState(false);
  const drawn = (character: string) => (
    <span
      className="hud-character"
      data-drawn={font ? "true" : undefined}
      style={font ? { fontFamily: `"${font}"` } : undefined}
    >
      {font === undefined ? null : character}
    </span>
  );
  return (
    <>
      <div className="panel-choice" data-setting={label}>
        <button
          type="button"
          className="panel-choice-line"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((on) => !on)}
        >
          {label}
        </button>
        <span aria-hidden="true">{drawn(value)}</span>
      </div>
      {open ? (
        <div id={id} className="panel-opened">
          <PanelTiles small>
            {choices.map((choice) => (
              <PanelTile
                key={choice.value}
                name={choice.label}
                picture={drawn(choice.value)}
                on={choice.value === value}
                blocked={null}
                onPick={() => {
                  if (choice.value !== value) onPick(choice.value);
                }}
              />
            ))}
          </PanelTiles>
        </div>
      ) : null}
    </>
  );
}
