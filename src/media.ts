import { useEffect, useState } from "react";
import type { MatrixClient, Room } from "matrix-js-sdk";
import { decryptAttachment, encryptAttachment } from "matrix-encrypt-attachment";

// Blob URLs share this app's origin, so anything that a browser could execute
// (HTML, SVG, ...) must never keep its declared type.
const SAFE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "audio/webm",
  "audio/mp4",
  "audio/aac",
]);

/** Image types a browser only ever draws, so one can be shown from a blob URL. */
export const canShow = (type: string) => type.startsWith("image/") && SAFE_TYPES.has(type);

/** The images a paste is meant to add. None if it's really text being pasted. */
export function pastedImages(data: Pick<DataTransfer, "files" | "getData">): File[] {
  const images = [...data.files].filter((file) => file.type.startsWith("image/"));
  const names = new Set(images.map((file) => file.name));
  // Spreadsheets and documents put a picture of a selection beside its text, and the text is what's meant.
  // Copied files bring their names, and a copied web image may bring its address.
  const lines = data.getData("text/plain").split(/[\r\n]+/);
  const onlyLabels = lines.every((line) => !line.trim() || names.has(line) || /^(https?|blob|data|file):\S+$/.test(line));
  return onlyLabels ? images : [];
}

const MiB = 1024 * 1024;

export const sizeLabel = (bytes: number) =>
  bytes < 1000 ? `${bytes} B` : bytes < 1e6 ? `${Math.round(bytes / 1e3)} KB` : `${(bytes / 1e6).toFixed(1)} MB`;
const queue = new Set<() => void>();
let running = 0;
let retainedBytes = 0;

async function slot(signal: AbortSignal) {
  signal.throwIfAborted();
  if (running < 4) {
    running++;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const start = () => {
      signal.removeEventListener("abort", cancel);
      resolve();
    };
    const cancel = () => {
      queue.delete(start);
      reject(signal.reason);
    };
    queue.add(start);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

async function boundedData(response: Response, limit: number): Promise<ArrayBuffer> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing media");
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;
  const tooLarge = async () => {
    await reader.cancel();
    throw new Error("Media exceeds download limit");
  };
  if (Number(response.headers.get("content-length")) > limit) return tooLarge();
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) return tooLarge();
    chunks.push(value);
  }
  return new Blob(chunks).arrayBuffer();
}

export interface MediaSource {
  url?: string;
  file?: any;
  mimetype?: string;
}

/** Fetches media into memory, bounded in size and limited to four downloads at once. */
export async function downloadMedia(
  client: MatrixClient,
  source: MediaSource,
  signal: AbortSignal,
  thumbnail?: number,
  automatic = false,
): Promise<Blob> {
  const mxc = source.file ? source.file.url : source.url;
  if (typeof mxc !== "string" || !mxc.startsWith("mxc://")) throw new Error("Invalid media");
  const size = source.file ? undefined : thumbnail;
  await slot(signal);
  try {
    signal.throwIfAborted();
    const http = client.mxcUrlToHttp(mxc, size, size, size ? "crop" : undefined, false, true, true);
    if (!http) throw new Error("Bad media address");
    const res = await fetch(http, {
      headers: { Authorization: `Bearer ${client.getAccessToken()}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    let data = await boundedData(res, (size ? 1 : automatic ? 5 : 50) * MiB);
    if (source.file) data = await decryptAttachment(data, source.file);
    signal.throwIfAborted();
    const declared = source.mimetype ?? (source.file ? "" : (res.headers.get("content-type") ?? ""));
    const type = SAFE_TYPES.has(declared) ? declared : "application/octet-stream";
    return new Blob([data], { type });
  } finally {
    releaseSlot();
  }
}

function releaseSlot() {
  const next = queue.values().next().value;
  if (next) {
    queue.delete(next);
    next();
  } else running--;
}

/** A blob URL that counts against the live-blob limit until released. */
export function objectUrl(blob: Blob) {
  const bytes = blob.size;
  if (retainedBytes + bytes > 128 * MiB) throw new Error("Media memory limit reached");
  const src = URL.createObjectURL(blob);
  retainedBytes += bytes;
  let released = false;
  return {
    src,
    release() {
      if (released) return;
      released = true;
      retainedBytes -= bytes;
      URL.revokeObjectURL(src);
    },
  };
}

// Each consumer owns its URL. Never reuse decrypted bytes for a different event.
export async function loadMedia(
  client: MatrixClient,
  source: MediaSource,
  signal: AbortSignal,
  thumbnail?: number,
  automatic = false,
) {
  const blob = await downloadMedia(client, source, signal, thumbnail, automatic);
  signal.throwIfAborted();
  return objectUrl(blob);
}

export function useMedia(
  client: MatrixClient,
  { url, file, mimetype }: MediaSource,
  enabled: boolean,
  automatic = false,
) {
  const [result, setResult] = useState<{ src?: string; failed?: string }>({});
  useEffect(() => {
    setResult({});
    if (!enabled) return;
    const controller = new AbortController();
    let release: (() => void) | undefined;
    void loadMedia(client, { url, file, mimetype }, controller.signal, undefined, automatic).then(
      (media) => {
        if (controller.signal.aborted) media.release();
        else {
          release = media.release;
          setResult({ src: media.src });
        }
      },
      (error) => {
        if (!controller.signal.aborted) setResult({ failed: error.message || "Download failed" });
      },
    );
    return () => {
      controller.abort();
      release?.();
    };
  }, [client, url, file, mimetype, enabled, automatic]);
  return result;
}

export async function encryptionState(client: MatrixClient, room: Room) {
  const crypto = client.getCrypto();
  if (!crypto) throw new Error("Encryption unavailable");
  const enabled = await crypto.isEncryptionEnabledInRoom(room.roomId);
  if (room.hasEncryptionStateEvent() && !enabled) throw new Error("Cannot confirm room encryption");
  return enabled;
}

const drawn = new WeakMap<File, { width: number; height: number }>();

/** Notes a picture's size once the message box has drawn it, so the chat can leave room for it. */
export function noteSize(file: File, { naturalWidth, naturalHeight }: HTMLImageElement) {
  if (!naturalWidth || !naturalHeight) return;
  // The most the chat draws a picture at, as `.media` in styles.css has it.
  const scale = Math.min(1, 420 / naturalWidth, 360 / naturalHeight);
  drawn.set(file, { width: Math.round(naturalWidth * scale), height: Math.round(naturalHeight * scale) });
}
export const drawnSize = (file: File) => drawn.get(file);

/** The message a file is sent as, before it has been uploaded. `reply` is merged into it. */
export function fileContent(file: File, reply?: object) {
  const kind = file.type.split("/")[0];
  return {
    msgtype: ["image", "video", "audio"].includes(kind) ? `m.${kind}` : "m.file",
    body: file.name,
    info: { mimetype: file.type || "application/octet-stream", size: file.size },
    ...reply,
  };
}

/** `reply` is merged into the message, to make the file an answer to another. */
export async function sendFile(client: MatrixClient, roomId: string, file: File, reply?: object, txnId?: string) {
  const room = client.getRoom(roomId);
  if (!room) throw new Error("Room unavailable");
  const encrypted = await encryptionState(client, room);
  const content: any = fileContent(file, reply);
  if (encrypted) {
    const { data, info } = await encryptAttachment(await file.arrayBuffer());
    const upload = await client.uploadContent(new Blob([data]), {
      type: "application/octet-stream",
      includeFilename: false,
    });
    content.file = { ...info, url: upload.content_uri };
  } else {
    content.url = (await client.uploadContent(file)).content_uri;
  }
  await client.sendMessage(roomId, content, txnId);
}

// shared history arrives through the SDK's authenticated media endpoint, not loadMedia.
// Apply the same streaming limit before the SDK can call response.blob().
export const boundedSdkFetch: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!/\/_matrix\/(?:client\/v1\/media|media\/[^/]+)\/download\//.test(url.pathname)) return fetch(input, init);
  const timeout = AbortSignal.timeout(60_000);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  await slot(signal);
  try {
    const response = await fetch(input, { ...init, signal, cache: "no-store" });
    const data = await boundedData(response, 50 * MiB);
    return new Response(data, { status: response.status, headers: response.headers });
  } finally {
    releaseSlot();
  }
};
