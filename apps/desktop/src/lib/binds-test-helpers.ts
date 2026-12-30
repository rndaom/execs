import { act } from "react";

/** A pane's `onSave` that hands `save` the text as it is when the write begins. */
export const savesText = (save: (text: string) => unknown) => async (take: () => string | null) => {
  const text = take();
  if (text !== null) await save(text);
};

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** The drawn key, by the name TF2 has for it. */
export function drawn(key: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>("[data-key]")].find(
    (entry) => entry.dataset.key === key,
  );
  if (!found) throw new Error(`Key ${key} is not drawn`);
  return found;
}

/** What a key says it does, such as "Jump". */
export const does = (key: string) =>
  drawn(key).getAttribute("aria-label")?.split(", ").slice(1).join(", ");

/** The keys that do something, by its name. */
export const keysOf = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("[data-key][data-setting]")]
    .filter((key) => key.dataset.setting === name)
    .map((key) => key.dataset.key);

export async function clickOn(target: string | HTMLElement | null) {
  const node = typeof target === "string" ? byId(target) : target;
  if (!node) throw new Error(`Missing ${target}`);
  await act(async () => node.click());
}

/** Types in the search of the page, or of the key menu that is open. */
export async function searchFor(text: string) {
  const input = document.querySelector<HTMLInputElement>(
    byId("bind-menu") ? '[data-testid="bind-menu"] input' : '.action-finder input[role="combobox"]',
  );
  if (!input) throw new Error("Missing search");
  await act(async () => {
    input.focus();
    input.click();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set?.call(input, text);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}

/** Chooses an action, or a command, in the open list. */
export const choose = (id: string) => clickOn(`bind-choice-${id}`);

/** Finds something without a key, which then waits for one. */
export async function waitFor(text: string, id = "typed") {
  await searchFor(text);
  await choose(id);
}

/** Gives a key something to do in its own menu. */
export async function setKey(key: string, text: string, id = "typed") {
  await clickOn(drawn(key));
  await searchFor(text);
  await choose(id);
}

/** Opens the menu of a key and chooses to move what it does. */
export async function moveFrom(key: string) {
  await clickOn(drawn(key));
  await choose("move");
}

export async function clearKey(key: string) {
  await clickOn(drawn(key));
  await choose("nothing");
}

export async function press(key: string, code = key, held: KeyboardEventInit = {}) {
  const event = new window.KeyboardEvent("keydown", {
    ...held,
    key,
    code,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => void (document.activeElement ?? window).dispatchEvent(event));
  return event;
}
