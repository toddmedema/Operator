import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { MatrixClient, MatrixEvent, Room } from "matrix-js-sdk";
import { CaretLeftIcon } from "@phosphor-icons/react/CaretLeft";
import { CaretRightIcon } from "@phosphor-icons/react/CaretRight";
import { DownloadSimpleIcon } from "@phosphor-icons/react/DownloadSimple";
import { FileIcon } from "@phosphor-icons/react/File";
import { FilmStripIcon } from "@phosphor-icons/react/FilmStrip";
import { ImageIcon } from "@phosphor-icons/react/Image";
import { PlayIcon } from "@phosphor-icons/react/Play";
import { SpeakerHighIcon } from "@phosphor-icons/react/SpeakerHigh";
import { XIcon } from "@phosphor-icons/react/X";
import { attachmentOf, attachmentsIn, loadAttachmentPage, type Attachment, type Thumb } from "../attachments";
import { when } from "../chats";
import { downloadMedia, objectUrl, sizeLabel, useMedia } from "../media";
import { useCloseForSearch } from "./hooks";
import { Shield } from "./Message";

const KINDS = {
  image: { noun: "Picture", Icon: ImageIcon },
  video: { noun: "Video", Icon: FilmStripIcon },
  audio: { noun: "Audio", Icon: SpeakerHighIcon },
  file: { noun: "File", Icon: FileIcon },
};
// Twice a tile's size, for sharp screens.
const EDGE = 320;

const reason = (e: any): string => e?.data?.error ?? e?.message ?? "Try again in a moment.";
/** Still sealed, for want of its key. */
const unread = (event: MatrixEvent) => event.isDecryptionFailure() || event.getType() === "m.room.encrypted";
const senderOf = ({ event }: Attachment) => event.sender?.name ?? event.getSender()!;

/** Cuts a picture down to a small square, so that a whole gallery of them takes little memory. */
async function shrink(blob: Blob): Promise<Blob> {
  if (typeof createImageBitmap !== "function") return blob;
  const image = await createImageBitmap(blob);
  const side = Math.min(image.width, image.height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = Math.min(EDGE, side);
  const at = [(image.width - side) / 2, (image.height - side) / 2] as const;
  canvas.getContext("2d")!.drawImage(image, ...at, side, side, 0, 0, canvas.width, canvas.height);
  image.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((small) => (small ? resolve(small) : reject(new Error("Unreadable picture"))), "image/webp"),
  );
}

/** A small picture for a tile, fetched once the tile comes into view. */
function useThumbnail(client: MatrixClient, thumb?: Thumb) {
  const ref = useRef<HTMLButtonElement>(null);
  const [inView, setInView] = useState(false);
  const [src, setSrc] = useState<string>();
  const release = useRef<() => void>(undefined);
  const address: unknown = thumb && (thumb.source.file?.url ?? thumb.source.url);
  const wanted = inView && !src && !!address;

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return setInView(true);
    const el = ref.current!;
    const observer = new IntersectionObserver((entries) => setInView(entries.at(-1)!.isIntersecting), {
      root: el.closest(".attachments"),
      rootMargin: "200px",
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!wanted) return;
    // A tile scrolled past before its picture arrives gives up its turn.
    const controller = new AbortController();
    void (async () => {
      const blob = await downloadMedia(client, thumb!.source, controller.signal, thumb!.server, true);
      const small = await shrink(blob);
      controller.signal.throwIfAborted();
      const media = objectUrl(small);
      release.current = media.release;
      setSrc(media.src);
    })().catch(() => {}); // It keeps its icon.
    return () => controller.abort();
  }, [client, address, wanted]);

  useEffect(() => () => release.current?.(), []);
  return { ref, src };
}

function Tile({ client, item, onOpen }: { client: MatrixClient; item: Attachment; onOpen: () => void }) {
  const { ref, src } = useThumbnail(client, item.thumb);
  const { noun, Icon } = KINDS[item.kind];
  const sent = `${senderOf(item)}, ${when(item.event.getTs())}`;
  return (
    <>
      <button
        ref={ref}
        className="tile"
        aria-label={`${noun} ${item.name}, from ${sent}`}
        title={`${item.name}\n${sent}`}
        onClick={onOpen}
      >
        {src ? (
          <img src={src} alt="" />
        ) : (
          <span className="tile-face">
            <Icon size={28} aria-hidden="true" />
            <span className="tile-name">{item.name}</span>
            {item.size !== undefined && <span className="muted small">{sizeLabel(item.size)}</span>}
          </span>
        )}
        {src && item.kind === "video" && (
          <span className="tile-play">
            <PlayIcon size={18} weight="fill" aria-hidden="true" />
          </span>
        )}
      </button>
      <Shield client={client} event={item.event} />
    </>
  );
}

/** The thing itself, downloaded when it's looked at. The way to save it goes in `bar`, once it's here. */
function Full({ client, item, bar }: { client: MatrixClient; item: Attachment; bar: HTMLElement | null }) {
  const { src, failed } = useMedia(client, item.source, true);
  const [broken, setBroken] = useState(false);
  const { Icon } = KINDS[item.kind];
  const shown = () => {
    if (failed) return <span className="muted">Couldn’t load it: {failed}</span>;
    if (!src)
      return (
        <span className="muted" role="status">
          Loading…
        </span>
      );
    if (item.kind === "image" && !broken) return <img src={src} alt={item.name} onError={() => setBroken(true)} />;
    if (item.kind === "video") return <video src={src} controls />;
    if (item.kind === "audio") return <audio src={src} controls />;
    return (
      <span className="viewer-none muted">
        <Icon size={64} aria-hidden="true" />
        No preview for this kind of file
      </span>
    );
  };
  return (
    <>
      <div className="viewer-shown">{shown()}</div>
      {item.caption && <p>{item.caption}</p>}
      {src &&
        bar &&
        createPortal(
          <a href={src} download={item.name} title="Download" aria-label="Download">
            <DownloadSimpleIcon size={18} aria-hidden="true" /> <span>Download</span>
          </a>,
          bar,
        )}
    </>
  );
}

interface ViewerProps {
  client: MatrixClient;
  item: Attachment;
  onNewer?: () => void;
  onOlder?: () => void;
  onClose: () => void;
}

/** One attachment, large, over the whole window. */
function Viewer({ client, item, onNewer, onOlder, onClose }: ViewerProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [bar, setBar] = useState<HTMLElement | null>(null);
  // Modal, so the page behind is out of reach, and closing it puts focus back on the tile.
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useCloseForSearch(onClose);

  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // Only this closes, not the grid behind it.
      return onClose();
    }
    if ((e.target as Element).closest("video, audio")) return; // Its arrows are for seeking.
    const go = e.key === "ArrowLeft" ? onNewer : e.key === "ArrowRight" ? onOlder : undefined;
    if (!go) return;
    e.preventDefault();
    go();
  };

  return (
    <dialog
      ref={dialog}
      className="viewer"
      aria-label={item.name}
      onKeyDown={key}
      onClose={() => !dialog.current?.open && onClose()}
      // Only the backdrop is the dialog itself. Anything on the panel is something inside it.
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="viewer-panel">
        <header>
          <div>
            <div>
              <strong title={item.event.getSender()}>{senderOf(item)}</strong>{" "}
              <span className="muted small">
                {new Date(item.event.getTs()).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
              </span>{" "}
              <Shield client={client} event={item.event} />
            </div>
            <div className="muted small">
              {item.name}
              {item.size !== undefined && ` · ${sizeLabel(item.size)}`}
            </div>
          </div>
          <span className="viewer-save" ref={setBar} />
          <button title="Newer" aria-label="Newer" onClick={onNewer} disabled={!onNewer}>
            <CaretLeftIcon size={18} aria-hidden="true" />
          </button>
          <button title="Older" aria-label="Older" onClick={onOlder} disabled={!onOlder}>
            <CaretRightIcon size={18} aria-hidden="true" />
          </button>
          <button title="Close" aria-label="Close preview" onClick={onClose}>
            <XIcon size={18} aria-hidden="true" />
          </button>
        </header>
        <Full key={`${item.id} ${item.event.replacingEventId() ?? ""}`} client={client} item={item} bar={bar} />
      </div>
    </dialog>
  );
}

/**
 * Opens the pictures of a chat's messages large, as the attachments grid does, stepping through those
 * among `events`. `viewer` goes on the page, and `opener` gives a message what opens its picture.
 */
export function usePictures(client: MatrixClient, events: MatrixEvent[]) {
  const [openId, setOpenId] = useState<string>();
  const items = openId
    ? attachmentsIn(events, (id) => client.isUserIgnored(id)).filter((item) => item.kind === "image")
    : [];
  const at = items.findIndex((item) => item.id === openId);
  const viewer = items[at] && (
    <Viewer
      client={client}
      item={items[at]}
      onNewer={at > 0 ? () => setOpenId(items[at - 1].id) : undefined}
      onOlder={at < items.length - 1 ? () => setOpenId(items[at + 1].id) : undefined}
      onClose={() => setOpenId(undefined)}
    />
  );
  const opener = (event: MatrixEvent) =>
    attachmentOf(event)?.kind === "image" ? () => setOpenId(event.getId()) : undefined;
  return { viewer, opener };
}

interface Props {
  client: MatrixClient;
  room: Room;
  onClose: () => void;
}

/** Everything shared in a chat, newest first, read back through its history as you scroll. */
export function Attachments({ client, room, onClose }: Props) {
  // Of the history read so far, newest first, the messages with attachments or that may turn out to have them.
  const [history, setHistory] = useState<{ events: MatrixEvent[]; oldest?: number; done?: boolean }>({ events: [] });
  const [failed, setFailed] = useState("");
  const [openId, setOpenId] = useState<string>();
  const scroller = useRef<HTMLDivElement>(null);
  const reading = useRef(false);
  // Where to read on from, never a redraw behind. Null once the start of the chat is reached.
  const from = useRef<string | null>(undefined);

  const more = async () => {
    if (reading.current || from.current === null) return;
    reading.current = true;
    setFailed("");
    try {
      const page = await loadAttachmentPage(client, room, from.current);
      from.current = page.next ?? null;
      const kept = page.events.filter((e) => attachmentOf(e) || unread(e));
      setHistory((now) => ({
        events: [...now.events, ...kept],
        oldest: page.events.at(-1)?.getTs() ?? now.oldest,
        done: !page.next,
      }));
    } catch (e) {
      setFailed(reason(e));
    } finally {
      reading.current = false;
    }
  };

  // Reads on while the end of the grid is on screen, or nearly.
  const fill = () => {
    const el = scroller.current;
    if (el && !failed && el.scrollHeight - el.scrollTop - el.clientHeight < 400) void more();
  };
  useEffect(fill, [history, failed]);
  useEffect(() => scroller.current?.focus({ preventScroll: true }), []);

  // What the chat itself holds comes last, so that it wins: it's kept up to date.
  const items = attachmentsIn([...history.events, ...room.getLiveTimeline().getEvents()], (id) =>
    client.isUserIgnored(id),
  );
  const at = items.findIndex((item) => item.id === openId);
  const open = items[at];
  // So that stepping through them doesn't stop at what has been read.
  useEffect(() => {
    if (open && at >= items.length - 2) void more();
  }, [openId, history]);

  const unreadable = history.events.filter(unread).length;
  const status = () => {
    const { oldest } = history;
    if (!history.done) {
      const back = oldest ? ` back to ${new Date(oldest).toLocaleDateString([], { month: "short", year: "numeric" })}` : "";
      return `Looking${back}…`;
    }
    return [
      // With messages that can't be read, there's no saying nothing was shared.
      !items.length && (unreadable ? "No attachments found." : "Nothing has been shared in this chat yet."),
      unreadable > 0 &&
        `${unreadable} ${unreadable === 1 ? "message" : "messages"} couldn’t be decrypted, so anything attached to ${
          unreadable === 1 ? "it" : "them"
        } isn’t here.`,
    ]
      .filter(Boolean)
      .join(" ");
  };

  return (
    <div className="attachments" ref={scroller} onScroll={fill} tabIndex={-1} role="region" aria-label="Attachments">
      <div className="attachments-head">
        <strong>Attachments</strong>
        <button className="link" onClick={onClose}>
          Back to messages
        </button>
      </div>
      <ul className="tiles">
        {items.map((item) => (
          <li key={`${item.id} ${item.event.replacingEventId() ?? ""}`}>
            <Tile client={client} item={item} onOpen={() => setOpenId(item.id)} />
          </li>
        ))}
      </ul>
      <div className="tiles-state muted small" role="status">
        {failed ? (
          <>
            Couldn’t read back through the chat: {failed}
            <button className="link" onClick={() => setFailed("")}>
              Try again
            </button>
          </>
        ) : (
          status()
        )}
      </div>
      {open && (
        <Viewer
          client={client}
          item={open}
          onNewer={at > 0 ? () => setOpenId(items[at - 1].id) : undefined}
          onOlder={at < items.length - 1 ? () => setOpenId(items[at + 1].id) : undefined}
          onClose={() => setOpenId(undefined)}
        />
      )}
    </div>
  );
}
