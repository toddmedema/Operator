// What you can switch on. Each makes the app act for you without asking, so each starts off. Kept in
// this browser alone: a homeserver is what the new-device warning guards against, so it must not be
// able to switch that off.

export interface Settings {
  /** Join every room you're invited to. */
  autoJoin: boolean;
  /** Trust the new devices a chat names when you reply there. */
  autoTrust: boolean;
}

const KEY = "op-settings";
const listeners = new Set<() => void>();
let revision = 0;

export function settings(): Settings {
  let saved: any;
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    /* unreadable counts as nothing switched on */
  }
  return { autoJoin: saved?.autoJoin === true, autoTrust: saved?.autoTrust === true };
}

export const settingsRevision = () => revision;
export function onSettingsChange(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function changeSettings(change: Partial<Settings>) {
  localStorage.setItem(KEY, JSON.stringify({ ...settings(), ...change }));
  revision++;
  listeners.forEach((listener) => listener());
}
