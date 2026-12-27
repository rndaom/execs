import { useEffect, useState } from "react";
import type { HudSchemaControl } from "../../lib/bridge";
import { loadHudFont } from "../hud";
import { PanelTile, PanelTiles } from "./Panel";

/** A choice between characters that each draw something in a font of the HUD, such as a crosshair. */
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
  return (
    <div className="panel-titled" data-setting={label}>
      <span>{label}</span>
      <PanelTiles small>
        {choices.map((choice) => (
          <PanelTile
            key={choice.value}
            name={choice.label}
            picture={
              <span
                className="hud-character"
                data-drawn={font ? "true" : undefined}
                style={font ? { fontFamily: `"${font}"` } : undefined}
              >
                {font === undefined ? null : choice.value}
              </span>
            }
            on={choice.value === value}
            blocked={null}
            onPick={() => {
              if (choice.value !== value) onPick(choice.value);
            }}
          />
        ))}
      </PanelTiles>
    </div>
  );
}
