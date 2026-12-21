// Stable like the real hook (a new array per call would re-run the picker's effects forever).
const EMPTY = { entries: [], version: 0 };
export function usePersonalEmojiLibrary() { return EMPTY; }
