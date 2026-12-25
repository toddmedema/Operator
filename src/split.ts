/** Which chats are on screen (at most two, in screen order) and the one being worked in. */
export interface View {
  ids: string[];
  active: string | null;
}

export const NOTHING: View = { ids: [], active: null };

const VIEW = "op-split-view";

export const keepView = (view: View) => localStorage.setItem(VIEW, JSON.stringify(view));

/** The chats that were open before a reload. Undefined if that was never recorded. */
export function savedView(): View | undefined {
  try {
    const { ids, active } = JSON.parse(localStorage.getItem(VIEW)!);
    const two = [...new Set<string>(ids.filter((id: unknown) => typeof id === "string"))].slice(0, 2);
    return { ids: two, active: two.includes(active) ? active : (two[0] ?? null) };
  } catch {
    return undefined;
  }
}

export type Edge = "left" | "right" | "top" | "bottom";

/** What a chat dragged from the list carries, to tell it apart from dragged text and files. */
export const CHAT_DRAG = "application/x-op-chat";

/** A plain click: go to the chat if it's on screen, else put it in the side being worked in. */
export function show(view: View, id: string): View {
  if (view.ids.includes(id)) return { ids: view.ids, active: id };
  if (!view.ids.length) return { ids: [id], active: id };
  return { ids: view.ids.map((x) => (x === view.active ? id : x)), active: id };
}

/** Opens a chat next to the one being worked in. With two already up, it takes the other side. */
export function beside(view: View, id: string, before = false): View {
  if (view.ids.includes(id) || !view.ids.length) return show(view, id);
  if (view.ids.length === 1) return { ids: before ? [id, ...view.ids] : [...view.ids, id], active: id };
  return { ids: view.ids.map((x) => (x === view.active ? x : id)), active: id };
}

/** Puts a chat where another one is. */
export function replace(view: View, old: string, id: string): View {
  if (view.ids.includes(id)) return { ids: view.ids, active: id };
  return { ids: view.ids.map((x) => (x === old ? id : x)), active: id };
}

export function close(view: View, gone: string[]): View {
  const ids = view.ids.filter((x) => !gone.includes(x));
  return { ids, active: view.active && ids.includes(view.active) ? view.active : (ids[0] ?? null) };
}

/** The edge of a box nearest to a point, both given as fractions of its width and height. */
export function nearestEdge(x: number, y: number, sideBySide = true): Edge {
  if (!sideBySide) return y < 0.5 ? "top" : "bottom";
  const distances: [Edge, number][] = [["right", 1 - x], ["left", x], ["bottom", 1 - y], ["top", y]];
  return distances.reduce((best, next) => (next[1] < best[1] ? next : best))[0];
}
