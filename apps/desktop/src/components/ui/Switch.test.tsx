import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { SwitchRow } from "./Switch";

it("describes a switch by its description and its note", () => {
  const row = (text: { description?: string; note?: string }) =>
    renderToStaticMarkup(
      <SwitchRow id="fov" label="Wide FOV" checked={false} onChange={() => {}} {...text} />,
    );
  const both = row({ description: "Needs an addon.", note: "Applies next launch." });
  expect(both).toContain('aria-describedby="fov-description fov-note"');
  expect(both).toMatch(/id="fov-description"[^>]*>Needs an addon\./);
  expect(row({ description: "Needs an addon." })).toContain('aria-describedby="fov-description"');
  expect(row({})).not.toContain("aria-describedby");
});
