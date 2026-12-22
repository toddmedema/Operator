import { useEffect, useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { downloadMedia, objectUrl } from "./media";

// Every avatar is downloaded once, shared by all the places that show it, and kept
// on disk for a month. A changed avatar has a new mxc address, so it shows at once.
// Avatars are never encrypted in Matrix; signing out deletes the cache.
const CACHE = "tm-avatars";
const MAX_AGE = 30 * 24 * 60 * 60 * 1000;
const SAVED = "x-saved-at";

interface Entry {
  src?: string;
  done: Promise<string>;
}
const loaded = new WeakMap<MatrixClient, Map<string, Entry>>();

/** Disk storage is a bonus: any failure here just means downloading again. */
const openCache = async () => globalThis.caches?.open(CACHE).catch(() => undefined);
const keyFor = (mxc: string) => `/avatar/${encodeURIComponent(mxc)}`;
const fresh = (response: Response) => Date.now() - Number(response.headers.get(SAVED)) < MAX_AGE;

async function avatarBlob(client: MatrixClient, mxc: string): Promise<Blob> {
  const cache = await openCache();
  const hit = await cache?.match(keyFor(mxc)).catch(() => undefined);
  if (hit && fresh(hit)) return hit.blob();
  const blob = await downloadMedia(client, { url: mxc }, new AbortController().signal, 72);
  if (blob.type.startsWith("image/")) {
    const headers = { "content-type": blob.type, [SAVED]: String(Date.now()) };
    await cache?.put(keyFor(mxc), new Response(blob, { headers })).catch(() => {});
  }
  return blob;
}

function load(client: MatrixClient, mxc: string): Entry {
  let entries = loaded.get(client);
  if (!entries) loaded.set(client, (entries = new Map()));
  let entry = entries.get(mxc);
  if (!entry) {
    const created: Entry = {
      done: avatarBlob(client, mxc).then((blob) => (created.src = objectUrl(blob).src)),
    };
    // Forget failures, so the next avatar to appear tries again.
    created.done.catch(() => entries.delete(mxc));
    entries.set(mxc, (entry = created));
  }
  return entry;
}

/** The image URL for an avatar, or undefined while it loads. */
export function useAvatar(client: MatrixClient, mxc?: string | null): string | undefined {
  const [, setSrc] = useState<string>();
  useEffect(() => {
    if (!mxc) return;
    let live = true;
    load(client, mxc).done.then(
      (src) => live && setSrc(src),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [client, mxc]);
  // Read during render so an avatar already loaded never flashes its placeholder.
  return mxc ? loaded.get(client)?.get(mxc)?.src : undefined;
}

/** Drops expired avatars, so ones nobody uses any more do not pile up. */
export async function pruneAvatarCache(): Promise<void> {
  const cache = await openCache();
  for (const request of (await cache?.keys()) ?? []) {
    const response = await cache!.match(request);
    if (response && !fresh(response)) await cache!.delete(request);
  }
}

export async function clearAvatarCache(): Promise<void> {
  await globalThis.caches?.delete(CACHE);
}
