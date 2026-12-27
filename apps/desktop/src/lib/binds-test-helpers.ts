/** A pane's `onSave` that hands `save` the text as it is when the write begins. */
export const savesText = (save: (text: string) => unknown) => async (take: () => string | null) => {
  const text = take();
  if (text !== null) await save(text);
};
