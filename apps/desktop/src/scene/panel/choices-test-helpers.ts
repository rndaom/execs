import { act } from "react";

const row = (setting: string) =>
  document.querySelector<HTMLElement>(`[data-setting="${setting}"].panel-choice`);

/** What a click on a setting's line presses. */
export function line(setting: string): HTMLButtonElement {
  const at = row(setting);
  const found =
    at instanceof HTMLButtonElement
      ? at
      : at?.querySelector<HTMLButtonElement>("button.panel-choice-line");
  if (!found) throw new Error(`No setting "${setting}"`);
  return found;
}

/** The word or number that a setting shows; undefined where there is no such line. */
export function shown(setting: string): string | undefined {
  const value = row(setting)?.querySelector(".panel-choice-value");
  return value?.querySelector("input")?.value ?? value?.textContent ?? undefined;
}

/** Takes one of the choices of a setting, the way a click does. */
export async function pick(setting: string, choice: string): Promise<void> {
  if (shown(setting) === choice) throw new Error(`${setting} is ${choice} already`);
  await act(async () => line(setting).click());
  // One of two is taken at once.
  if (shown(setting) === choice) return;
  const options = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  const option = options.find(({ textContent }) => textContent === choice);
  if (!option) throw new Error(`No "${choice}" for "${setting}"`);
  await act(async () => option.click());
}

/** The field of a setting that is a number. */
export function field(setting: string): HTMLInputElement {
  const found = row(setting)?.querySelector("input");
  if (!found) throw new Error(`No number "${setting}"`);
  return found;
}

export const type = (setting: string, value: string): Promise<void> =>
  act(async () => {
    const input = field(setting);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
