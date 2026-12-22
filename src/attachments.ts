// The pictures, videos, recordings and files shared in a chat.
import { Method, type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk";
import { contentOf } from "./content";
import { adopt, patiently } from "./history";
import type { MediaSource } from "./media";

export type Kind = "image" | "video" | "audio" | "file";

export interface Attachment {
  id: string;
  event: MatrixEvent;
  kind: Kind;
  name: string;
  /** Words sent along with it. */
  caption?: string;
  size?: number;
  source: MediaSource;
  /** A picture to show for it in the grid, if there's one worth fetching without being asked. */
  thumb?: Thumb;
}

export interface Thumb {
  source: MediaSource;
  /** Set to have the homeserver scale it down to about this many pixels. */
  server?: number;
}

const KINDS = new Map<unknown, Kind>([
  ["m.image", "image"],
  ["m.video", "video"],
  ["m.audio", "audio"],
  ["m.file", "file"],
]);

const PAGE = "100";
const THUMB = 320;
// The largest picture fetched without being asked, as in the chat itself.
const AUTO = 5 * 1024 ** 2;

const string = (value: unknown) => (typeof value === "string" ? value : undefined);
const mediaAddress = (value: unknown) => (string(value)?.startsWith("mxc://") ? (value as string) : undefined);

function thumbOf(content: Record<string, any>, info: Record<string, any>, kind: Kind): Thumb | undefined {
  const mimetype = string(info.thumbnail_info?.mimetype);
  if (info.thumbnail_file) return { source: { file: info.thumbnail_file, mimetype } };
  // The server can scale an unencrypted picture down, however big it is.
  if (!content.file && kind === "image") return { source: { url: content.url }, server: THUMB };
  if (mediaAddress(info.thumbnail_url)) return { source: { url: info.thumbnail_url, mimetype } };
  if (kind === "image" && info.size > 0 && info.size <= AUTO)
    return { source: { file: content.file, mimetype: string(info.mimetype) } };
}

/** What a message carries, if it carries anything. Its content is someone else's, so nothing in it is assumed. */
export function attachmentOf(event: MatrixEvent): Attachment | undefined {
  if (event.getType() !== "m.room.message" || event.status || event.isRedacted() || event.isDecryptionFailure()) return;
  if (event.isRelation("m.replace")) return;
  const content = contentOf(event);
  const kind = KINDS.get(content.msgtype);
  if (!kind || !mediaAddress(content.file ? content.file.url : content.url)) return;

  const info: Record<string, any> = content.info && typeof content.info === "object" ? content.info : {};
  const filename = string(content.filename);
  const body = string(content.body);
  return {
    id: event.getId()!,
    event,
    kind,
    name: filename || body || "file",
    caption: filename && body && filename !== body ? body : undefined,
    size: Number.isSafeInteger(info.size) && info.size >= 0 ? info.size : undefined,
    source: { url: content.url, file: content.file, mimetype: string(info.mimetype) },
    thumb: thumbOf(content, info, kind),
  };
}

/**
 * The attachments among these events, newest first. Later copies of an event, and deletions among the
 * events, win over earlier ones.
 */
export function attachmentsIn(events: MatrixEvent[], hidden: (userId: string) => boolean): Attachment[] {
  const found = new Map<string, Attachment>();
  const removed = new Set<string>();
  for (const event of events) {
    if (event.getType() === "m.room.redaction") {
      const target = event.event.redacts ?? contentOf(event).redacts;
      if (typeof target === "string") removed.add(target);
      continue;
    }
    if (event.isRedacted()) removed.add(event.getId()!);
    const attachment = attachmentOf(event);
    if (attachment && !hidden(event.getSender()!)) found.set(attachment.id, attachment);
  }
  for (const id of removed) found.delete(id);
  return [...found.values()].sort((a, b) => b.event.getTs() - a.event.getTs());
}

export interface Page {
  /** Newest first. */
  events: MatrixEvent[];
  /** Where to carry on back from. Unset once the start of the chat is reached. */
  next?: string;
}

/** A page of a chat's messages that may carry attachments, from `from` back, or from the latest. */
export async function loadAttachmentPage(client: MatrixClient, room: Room, from?: string): Promise<Page> {
  const filter = {
    types: ["m.room.message", "m.room.encrypted"],
    lazy_load_members: true,
    // In the clear, the server can pick out the ones with media. It can't see into encrypted ones.
    ...(room.hasEncryptionStateEvent() ? {} : { contains_url: true }),
  };
  const path = `/rooms/${encodeURIComponent(room.roomId)}/messages`;
  const params = { dir: "b", limit: PAGE, filter: JSON.stringify(filter), ...(from ? { from } : {}) };
  const res = await patiently(() => client.http.authedRequest<any>(Method.Get, path, params));
  return { events: await adopt(client, room, res.chunk ?? []), next: res.end !== from ? res.end : undefined };
}
