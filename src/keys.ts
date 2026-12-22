export const isMac = () => /Mac/.test(navigator.platform);

/** The shortcut that opens search, as this computer's keyboard names it. */
export const searchHint = () => (isMac() ? "⌘ + k" : "Ctrl + k");

/** And the one that searches messages from there. */
export const messagesHint = () => (isMac() ? "⌘ + ↩" : "Ctrl + ↩");

/** ⌘ on a Mac and Ctrl elsewhere, with no other modifier. */
const command = (e: KeyboardEvent) =>
  (isMac() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && !e.shiftKey;

/**
 * ⌘K on a Mac and Ctrl+K elsewhere. A Mac's own Ctrl+K is left alone: in a text box it deletes
 * to the end of the line.
 */
export const isSearchKey = (e: KeyboardEvent) => command(e) && e.key.toLowerCase() === "k";

export const isMessagesKey = (e: KeyboardEvent) => command(e) && e.key === "Enter";
