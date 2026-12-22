// Stands in for the encrypted store, which needs a real browser. Use with vi.mock("../src/session").
import { vi } from "vitest";

export const disk = new Map();
const under = (prefix) => [...disk.keys()].filter((name) => name.startsWith(prefix)).sort();

export const keepSealed = vi.fn(async (name, parts, instead) => {
  if (instead) for (const old of under(instead)) disk.delete(old);
  disk.set(name, parts.map((part) => new Uint8Array(part).slice().buffer));
});
export const readSealed = vi.fn(async (prefix) => under(prefix).map((name) => ({ name, parts: disk.get(name) })));
export const dropSealed = vi.fn(async (name) => void disk.delete(name));
export const dropSealedUnder = vi.fn(async (prefix) => void under(prefix).forEach((name) => disk.delete(name)));
export const sealedNames = vi.fn(async (prefix) => under(prefix));

/** Everything saved, as text. */
export const written = () => [...disk.values()].map((parts) => new TextDecoder().decode(parts[0])).join("\n");
