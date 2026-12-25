import { useEffect, useState } from "react";
import type { MatrixClient, Room } from "matrix-js-sdk";
import { decryptAttachment, encryptAttachment } from "matrix-encrypt-attachment";
import { bridgeSupport, type PictureLimit } from "./bridges";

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

/** A picture's size in pixels. */
export interface Size {
  width: number;
  height: number;
}

// Known sizes, so that room can be left for a picture before it's drawn.
const attached = new WeakMap<File, Size>(); // As the message box drew them.
const loaded = new Map<string, Size>(); // As they turned out in a chat, by media address.

/** A size from two numbers that may be anyone's. */
const sizeOf = (width: unknown, height: unknown): Size | undefined =>
  typeof width === "number" && typeof height === "number" && width > 0 && height > 0 && Number.isFinite(width + height)
    ? { width, height }
    : undefined;

export function noteFile(file: File, { naturalWidth, naturalHeight }: HTMLImageElement) {
  const size = sizeOf(naturalWidth, naturalHeight);
  if (size) attached.set(file, size);
}
export const fileSize = (file: File) => attached.get(file);

export function noteLoaded(mxc: string, { naturalWidth, naturalHeight }: HTMLImageElement) {
  const size = sizeOf(naturalWidth, naturalHeight);
  if (size) loaded.set(mxc, size);
}

/** What a picture turned out to be, if it's been loaded, or else what its sender says it is. */
export const pictureSize = (mxc: unknown, info: any) =>
  (typeof mxc === "string" ? loaded.get(mxc) : undefined) ?? sizeOf(info?.w, info?.h);

/** The box a chat draws it in, which is no more than `.media` in styles.css allows. */
export function drawnBox({ width, height }: Size): Size {
  const scale = Math.min(1, 420 / width, 360 / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The message a file is sent as, before it has been uploaded. `reply` is merged into it. */
export function fileContent(file: File, reply?: object) {
  const kind = file.type.split("/")[0];
  const size = attached.get(file);
  return {
    msgtype: ["image", "video", "audio"].includes(kind) ? `m.${kind}` : "m.file",
    body: file.name,
    info: {
      mimetype: file.type || "application/octet-stream",
      size: file.size,
      // Said as Element does, so that whoever gets it can leave room for it.
      ...(size && { w: size.width, h: size.height }),
    },
    ...reply,
  };
}

/**
 * The file to send where only some pictures get through: the one attached if it will, or else a
 * JPEG copy small enough. Throws, saying why, if neither can be.
 */
async function fitPicture(file: File, { network, types, maxBytes }: PictureLimit): Promise<File> {
  if (!file.type.startsWith("image/")) throw new Error(`${network} only takes pictures, not ${file.name}`);
  if (types.includes(file.type) && file.size <= maxBytes) return file;
  // A copy would stop it moving.
  if (file.type === "image/gif")
    throw new Error(`${file.name} is too big: ${network} takes GIFs up to ${sizeLabel(maxBytes)}`);
  const unreadable = () => new Error(`Couldn’t make a JPEG of ${file.name} to send on ${network}`);
  const picture = await createImageBitmap(file).catch(() => {
    throw unreadable();
  });
  try {
    const canvas = document.createElement("canvas");
    // The longest side, smaller each time until the copy fits.
    for (let side = 2560; side >= 320; side = Math.round(side * 0.75)) {
      const scale = Math.min(1, side / Math.max(picture.width, picture.height));
      const width = (canvas.width = Math.max(1, Math.round(picture.width * scale)));
      const height = (canvas.height = Math.max(1, Math.round(picture.height * scale)));
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#fff"; // A JPEG has nothing see-through, which would come out black.
      context.fillRect(0, 0, width, height);
      context.drawImage(picture, 0, 0, width, height);
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.85));
      if (!blob) break;
      if (blob.size > maxBytes) continue;
      const copy = new File([blob], `${file.name.replace(/\.[^.]*$/, "")}.jpg`, { type: "image/jpeg" });
      attached.set(copy, { width, height });
      return copy;
    }
    throw unreadable();
  } finally {
    picture.close();
  }
}

/** `reply` is merged into the message, to make the file an answer to another. */
export async function sendFile(client: MatrixClient, roomId: string, file: File, reply?: object, txnId?: string) {
  const room = client.getRoom(roomId);
  if (!room) throw new Error("Room unavailable");
  const encrypted = await encryptionState(client, room);
  const limit = bridgeSupport(room).pictures;
  if (limit) file = await fitPicture(file, limit);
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
