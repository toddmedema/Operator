export const isMac = () => /Mac/.test(navigator.platform);

/** The shortcut that opens search, as this computer's keyboard names it. */
export const searchHint = () => (isMac() ? "⌘ + k" : "Ctrl + k");

/**
 * ⌘K on a Mac and Ctrl+K elsewhere. A Mac's own Ctrl+K is left alone: in a text box it deletes
 * to the end of the line.
 */
export function isSearchKey(e: KeyboardEvent): boolean {
  const modifier = isMac() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  return modifier && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k";
}
