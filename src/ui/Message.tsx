import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactElement,
} from "react";
import { EventStatus, type MatrixClient, type MatrixEvent, type Room, type RoomMember } from "matrix-js-sdk";
import { contentOf, plainBody, safeHtml } from "../content";
import { builtInEmoji, keepRecent, plain } from "../emoji";
import { CryptoEvent, DecryptionFailureCode, EventShieldColour, EventShieldReason } from "matrix-js-sdk/lib/crypto-api";
import { ArrowBendUpLeftIcon } from "@phosphor-icons/react/ArrowBendUpLeft";
import { ClockIcon } from "@phosphor-icons/react/Clock";
import { CopyIcon } from "@phosphor-icons/react/Copy";
import { DownloadSimpleIcon } from "@phosphor-icons/react/DownloadSimple";
import { ImageIcon } from "@phosphor-icons/react/Image";
import { PencilSimpleIcon } from "@phosphor-icons/react/PencilSimple";
import { PlayIcon } from "@phosphor-icons/react/Play";
import { PlusIcon } from "@phosphor-icons/react/Plus";
import { ProhibitIcon } from "@phosphor-icons/react/Prohibit";
import { SmileyIcon } from "@phosphor-icons/react/Smiley";
import { TrashIcon } from "@phosphor-icons/react/Trash";
import { WarningIcon } from "@phosphor-icons/react/Warning";
import { canShow, drawnBox, fileSize, noteLoaded, objectUrl, pictureSize, useMedia } from "../media";
import { outgoingFile } from "../outgoing";
import { bridgeFailure, bridgeSupport } from "../bridges";
import { list } from "../chats";
import { isMine, myIds } from "../own";
import { dismissSnooze } from "../reminders";
import { snoozeWhen } from "../snooze";
import { Avatar } from "./Avatar";
import { Dropdown } from "./Dropdown";
import { EmojiPicker } from "./EmojiPicker";
import { Mark } from "./Mark";
import { SnoozeMenu } from "./SnoozeMenu";
import { deviceId, knownDevices, knownRevision, onKnownChange, type NewDevice } from "../senders";

interface Props {
  client: MatrixClient;
  room: Room;
  event: MatrixEvent;
  grouped: boolean;
  /** Who has read up to here, for your own messages. */
  seen?: RoomMember[];
  /** Who has reacted to this by text, and with what, as folded out of the messages shown. */
  texted?: Map<string, string>;
  onReply: () => void;
  onEdit: () => void;
  onError: (message: string) => void;
  onBlock?: () => void;
  /** Opens this message's picture large. Left out if it has none to open. */
  onOpenPicture?: () => void;
  /**
   * Set when this is being read in the chat's history, where a change to an old message wouldn't
   * show, so there's no editing or deleting.
   */
  past?: boolean;
  /** Where to look up the message this one answers, if not in the chat's own timeline. */
  find?: (eventId: string) => MatrixEvent | undefined;
  /** Devices the chat's bar already points out, so these messages need no warning for them. */
  covered?: NewDevice[];
  /** While this message is snoozed, when it comes back. */
  snoozed?: number;
  /** It has come back from that, and its row is still in the list. */
  back?: boolean;
  /** Snoozes it until a time, or with null calls that off. Left out, snoozing isn't offered. */
  onSnooze?: (until: number | null) => void;
}

type Point = { x: number; y: number; above?: number };

/**
 * Where the browser's own menu has something of its own to offer: links, players and selected words. A
 * message's picture isn't one, as its menu here can copy and save it.
 */
function browserMenu(e: MouseEvent<HTMLElement>): boolean {
  if (e.shiftKey || (e.target as Element).closest("a[href], img:not(.media), video, audio, input, textarea"))
    return true;
  const selection = window.getSelection();
  return !!selection && !selection.isCollapsed && e.currentTarget.contains(selection.anchorNode);
}

/** Puts a picture on the clipboard, which takes only PNG. */
function copyPicture(img: HTMLImageElement) {
  // Handed over as a promise, as Safari only allows the write straight from the click.
  const png = new Promise<Blob>((done, fail) => {
    const canvas = document.createElement("canvas");
    Object.assign(canvas, { width: img.naturalWidth, height: img.naturalHeight });
    canvas.getContext("2d")!.drawImage(img, 0, 0);
    canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error("Couldn’t copy that picture"))), "image/png");
  });
  return navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

function savePicture(img: HTMLImageElement) {
  Object.assign(document.createElement("a"), { href: img.src, download: img.alt }).click();
}

const QUICK = ["👍", "❤️", "😂", "😮", "😢", "🎉"];

function linkify(text: string) {
  return text.split(/(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'])/g).map((part, i) =>
    i % 2 ? (
      <a key={i} href={part} target="_blank" rel="noopener noreferrer">
        {part}
      </a>
    ) : (
      part
    ),
  );
}

interface MediaProps {
  client: MatrixClient;
  content: any;
  sticker: boolean;
  /** Set on a message sent from this page. */
  txnId?: string;
  onOpen?: () => void;
}

function Media({ client, content, sticker, txnId, onOpen }: MediaProps) {
  const kind = sticker ? "m.image" : content.msgtype;
  const source = { url: content.url, file: content.file, mimetype: content.info?.mimetype };
  const [requested, setRequested] = useState(false);
  const bytes = content.info?.size;
  const auto = kind === "m.image" && Number.isSafeInteger(bytes) && bytes > 0 && bytes <= 5 * 1024 ** 2;
  // Until the upload is done there's no address to load from.
  const uploaded = !!(content.url || content.file);
  // A picture being sent is drawn from the file you attached, and goes on being: fetching it back
  // would blank it for a moment and move the chat.
  const [file, setFile] = useState(() => {
    const sending = outgoingFile(txnId);
    return sending && canShow(sending.type) ? sending : undefined;
  });
  const [own, setOwn] = useState<string>();
  useLayoutEffect(() => {
    if (!file) return;
    let url: ReturnType<typeof objectUrl>;
    try {
      url = objectUrl(file);
    } catch {
      return setFile(undefined); // Too big to keep a copy of. It's loaded like any other.
    }
    setOwn(url.src);
    return url.release;
  }, [file]);
  const { src, failed } = useMedia(client, source, !file && uploaded && (auto || requested), auto);
  // Redraws once a picture has shown its true size, in case its sender said otherwise.
  const [, measured] = useReducer((n: number) => n + 1, 0);
  const name =
    typeof content.filename === "string" ? content.filename : typeof content.body === "string" ? content.body : "file";

  const mxc = content.file ? content.file.url : content.url;
  const size = file ? fileSize(file) : pictureSize(mxc, content.info);
  const box = size && drawnBox(size);
  // Around a picture even before it can be opened, so it isn't drawn afresh once it can. Stickers don't open.
  const openable = (picture: ReactElement) =>
    sticker ? (
      picture
    ) : (
      <button className="picture" aria-label={`Open ${name}`} aria-disabled={!onOpen} onClick={onOpen}>
        {picture}
      </button>
    );
  if (file) return openable(<img className="media" src={own} alt={name} {...box} />);
  if (failed)
    return (
      <span className="muted">
        Couldn’t load {name}: {failed}
      </span>
    );
  if (kind === "m.image" && (requested || auto)) {
    if (src)
      return openable(
        <img
          className="media"
          src={src}
          alt={name}
          {...box}
          onLoad={(e) => {
            noteLoaded(mxc, e.currentTarget);
            measured();
          }}
        />,
      );
    if (!box) return <span className="muted">Loading image…</span>;
    // Its room is held, so that nothing moves when it arrives.
    return (
      <svg className="media" {...box} viewBox={`0 0 ${box.width} ${box.height}`} role="img" aria-label={`Loading ${name}`}>
        <text x="50%" y="50%">
          Loading image…
        </text>
      </svg>
    );
  }
  if (!src) {
    const [Icon, action] =
      kind === "m.image"
        ? [ImageIcon, "Load image"]
        : kind === "m.video"
          ? [PlayIcon, "Load video"]
          : kind === "m.audio"
            ? [PlayIcon, "Load audio"]
            : [DownloadSimpleIcon, "Get"];
    return (
      <button disabled={requested || !uploaded} onClick={() => setRequested(true)}>
        <Icon className="inline" size={16} aria-hidden="true" /> {action}:{" "}
        {name}
      </button>
    );
  }
  if (kind === "m.video") return <video className="media" src={src} controls />;
  if (kind === "m.audio") return <audio src={src} controls />;
  return (
    <a href={src} download={name}>
      Save {name}
    </a>
  );
}

// A reason is only as fresh as the last decryption attempt, so none of these say
// what the backup or verification state is now. The bar at the top does that.
const undecryptable: Partial<Record<DecryptionFailureCode, string>> = {
  [DecryptionFailureCode.MEGOLM_UNKNOWN_INBOUND_SESSION_ID]: "The sender hasn’t shared its key with this session.",
  [DecryptionFailureCode.MEGOLM_KEY_WITHHELD]: "The sender withheld its key from this session.",
  [DecryptionFailureCode.MEGOLM_KEY_WITHHELD_FOR_UNVERIFIED_DEVICE]:
    "The sender only shares keys with verified sessions.",
  [DecryptionFailureCode.OLM_UNKNOWN_MESSAGE_INDEX]: "The key this session got doesn’t reach back to this message.",
  [DecryptionFailureCode.HISTORICAL_MESSAGE_NO_KEY_BACKUP]:
    "Sent before you signed in here, and there is no key backup.",
  [DecryptionFailureCode.HISTORICAL_MESSAGE_BACKUP_UNCONFIGURED]:
    "Sent before you signed in here, so it needs a key from your key backup.",
  [DecryptionFailureCode.HISTORICAL_MESSAGE_WORKING_BACKUP]:
    "Sent before you signed in here, and your key backup hasn’t supplied its key.",
  [DecryptionFailureCode.HISTORICAL_MESSAGE_USER_NOT_JOINED]: "Sent when you weren’t in this chat.",
  [DecryptionFailureCode.SENDER_IDENTITY_PREVIOUSLY_VERIFIED]: "The sender’s verified identity has changed.",
};

function Body({ client, event, onOpenPicture }: Pick<Props, "client" | "event" | "onOpenPicture">) {
  if (event.isRedacted()) return <span className="muted">Message deleted</span>;
  if (event.isDecryptionFailure()) {
    const why = event.decryptionFailureReason && undecryptable[event.decryptionFailureReason];
    return <span className="muted">Unable to decrypt. {why}</span>;
  }
  if (event.getType() === "m.room.encrypted") return <span className="muted">Decrypting…</span>;

  const content = contentOf(event);
  const sticker = event.getType() === "m.sticker";
  if (sticker || ["m.image", "m.file", "m.video", "m.audio"].includes(content.msgtype!)) {
    return (
      <>
        {/* Keyed by what stays put: a message's ID changes once the server has it. */}
        <Media
          key={event.replacingEventId() ?? event.getTxnId() ?? event.getId()}
          client={client}
          content={content}
          sticker={sticker}
          txnId={event.getTxnId()}
          onOpen={onOpenPicture}
        />
        {typeof content.filename === "string" &&
          typeof content.body === "string" &&
          content.filename !== content.body && <div>{content.body}</div>}
      </>
    );
  }
  const html = content.format === "org.matrix.custom.html" && typeof content.formatted_body === "string";
  return html ? (
    <div className="html" dangerouslySetInnerHTML={{ __html: safeHtml(content.formatted_body as string) }} />
  ) : (
    <div className={`text ${content.msgtype === "m.notice" ? "muted" : ""}`}>
      {content.msgtype === "m.emote" && `* ${event.sender?.name ?? event.getSender()} `}
      {linkify(plainBody(event))}
    </div>
  );
}

/** Mirrors Element's warning shields for messages whose origin cannot be fully trusted. */
const reasons: Partial<Record<EventShieldReason, string>> = {
  [EventShieldReason.UNVERIFIED_IDENTITY]: "Sent by someone you have not verified",
  [EventShieldReason.UNSIGNED_DEVICE]: "Sent by a device its owner has not verified",
  [EventShieldReason.UNKNOWN_DEVICE]: "Sent by an unknown or deleted device",
  [EventShieldReason.AUTHENTICITY_NOT_GUARANTEED]: "Authenticity can't be guaranteed on this device",
  [EventShieldReason.SENT_IN_CLEAR]: "Sent without encryption",
  [EventShieldReason.VERIFICATION_VIOLATION]: "A previously verified identity has changed",
  [EventShieldReason.MISMATCHED_SENDER]: "The sender does not match the device that encrypted it",
};

const warning = (why: string) => (
  <Mark className="shield" label={why}>
    <WarningIcon size={15} weight="fill" />
  </Mark>
);

interface ShieldProps {
  client: MatrixClient;
  event: MatrixEvent;
  /** Devices a bar above these messages already points out. */
  covered?: NewDevice[];
}

export type Trust = { colour: EventShieldColour; reason: EventShieldReason | null };

export async function trustOf(client: MatrixClient, event: MatrixEvent): Promise<Trust> {
  const info = await client
    .getCrypto()
    ?.getEncryptionInfoForEvent(event)
    .catch(() => null);
  return { colour: info?.shieldColour ?? EventShieldColour.GREY, reason: info?.shieldReason ?? null };
}

/** What a message's shield says, given what the crypto says of it, or null if it gets none. */
export function shieldWarning(
  client: MatrixClient,
  event: MatrixEvent,
  trust: Trust | undefined,
  covered?: NewDevice[],
): string | null {
  const displayed = event.replacingEvent() ?? event;
  if (
    client.getRoom(event.getRoomId())?.hasEncryptionStateEvent() &&
    !displayed.isEncrypted() &&
    !displayed.isRedacted() &&
    !displayed.status
  ) {
    return "Sent without encryption";
  }
  // Grey shields are deliberately not shown; only red ones warn.
  if (trust?.colour !== EventShieldColour.RED) return null;
  // Another account's device sending for them, as a bridge's does, is pointed out once rather than
  // on every message: by the chat's bar until it's known, and not at all after.
  if (trust.reason === EventShieldReason.MISMATCHED_SENDER) {
    const id = deviceId(displayed);
    if (id && (covered?.some((d) => d.id === id) || knownDevices(client).has(id))) return null;
  }
  return reasons[trust.reason ?? EventShieldReason.UNKNOWN] ?? "Unable to verify sender";
}

export function Shield({ client, event, covered }: ShieldProps) {
  const displayed = event.replacingEvent() ?? event;
  useSyncExternalStore(onKnownChange, knownRevision);
  const [trust, setTrust] = useState<Trust>();
  useEffect(() => {
    let revision = 0;
    const check = async () => {
      const current = ++revision;
      setTrust(undefined);
      if (!displayed.isEncrypted() || displayed.isRedacted() || displayed.status) return;
      const found = await trustOf(client, displayed);
      if (current === revision) setTrust(found);
    };
    void check();
    client.on(CryptoEvent.UserTrustStatusChanged, check);
    client.on(CryptoEvent.DevicesUpdated, check);
    return () => {
      revision++;
      client.off(CryptoEvent.UserTrustStatusChanged, check);
      client.off(CryptoEvent.DevicesUpdated, check);
    };
  }, [client, displayed, displayed.getType(), displayed.status]);

  const why = shieldWarning(client, event, trust, covered);
  return why ? warning(why) : null;
}

/** The pictures of those who have read this far, with their names on hover. */
function Readers({ client, readers }: { client: MatrixClient; readers: RoomMember[] }) {
  const label = `Seen by ${readers.map((m) => m.name).join(", ")}`;
  return (
    <div className="seen muted small" role="img" aria-label={label} title={label}>
      {readers.slice(0, 5).map((m) => (
        <Avatar key={m.userId} client={client} mxc={m.getMxcAvatarUrl()} name={m.name} />
      ))}
      {readers.length > 5 && `+${readers.length - 5}`}
    </div>
  );
}

export function Message(props: Props) {
  const { client, room, event, grouped, seen: seenBy, onReply, onEdit, onError, onBlock, past, find } = props;
  const { snoozed, back, onSnooze, texted } = props;
  // The reactions offered beside the message: the quick ones, or with "all" the picker of every emoji over them.
  const [picking, setPicking] = useState<false | "quick" | "all">(false);
  const more = useRef<HTMLButtonElement>(null);
  // The menu open on this message: everything that can be done with it, or the times to snooze it until.
  // `picture` is the one that was right-clicked.
  const [menu, setMenu] = useState<{
    anchor: HTMLElement;
    point: Point;
    view: "all" | "snooze";
    picture?: HTMLImageElement;
  } | null>(null);
  const actions = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The picker sees to closing itself.
    if (picking !== "quick") return;
    const outside = (e: Event) => {
      if (!actions.current?.contains(e.target as Node)) setPicking(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // So the same press doesn't also clear the picked chats.
      e.preventDefault();
      setPicking(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [picking]);
  const me = client.getSafeUserId();
  const sender = event.sender?.name ?? event.getSender()!;
  // Sent as you, so you can change it. `mine` also covers your accounts on other networks.
  const here = event.getSender() === me;
  const mine = isMine(room, event, myIds(client));
  const canReact = bridgeSupport(room).reactions;
  const sent = !event.status && !!event.getId()?.startsWith("$");
  // Not at the server yet. The bubble only fades, since a line added and then removed would move the chat.
  const sending = !!event.status && event.status !== EventStatus.SENT && event.status !== EventStatus.NOT_SENT;

  // What the bridge says it couldn't pass on: this message of yours, or else your change to it.
  const reportable = here && sent && !event.isRedacted();
  const lost = reportable ? bridgeFailure(room, event.getId()!) : null;
  const edit = event.replacingEventId();
  const lostEdit = reportable && !lost && edit ? bridgeFailure(room, edit) : null;
  const failure = lost ?? lostEdit;

  const replyId =
    event.getWireContent()["m.relates_to"]?.["m.in_reply_to"]?.event_id ??
    contentOf(event)["m.relates_to"]?.["m.in_reply_to"]?.event_id;
  const replied = replyId ? (find ? find(replyId) : room.findEventById(replyId)) : undefined;

  // Both forms of an emoji share a chip. `key` is one that was received, to send so other apps count it with that.
  const reactions = new Map<string, { key: string; senders: Set<string>; own: string[]; real?: boolean }>();
  const related = event.getId()
    ? room.relations.getChildEventsForEvent(event.getId()!, "m.annotation", "m.reaction")
    : undefined;
  for (const r of related?.getRelations() ?? []) {
    const key = contentOf(r)["m.relates_to"]?.key;
    if (r.isRedacted() || typeof key !== "string" || !key) continue;
    if (client.isUserIgnored(r.getSender()!)) continue;
    const entry = reactions.get(plain(key)) ?? { key, senders: new Set<string>(), own: [] };
    entry.senders.add(r.getSender()!);
    entry.real = true;
    if (r.getSender() === me) entry.own.push(r.getId()!);
    reactions.set(plain(key), entry);
  }
  for (const [who, key] of texted ?? []) {
    const entry = reactions.get(plain(key)) ?? { key, senders: new Set<string>(), own: [] };
    entry.senders.add(who);
    reactions.set(plain(key), entry);
  }

  const attempt = (work: Promise<unknown>) => void work.catch((e) => onError(e?.data?.error ?? e.message));

  const react = (key: string) => {
    setPicking(false);
    const entry = reactions.get(plain(key));
    if (entry?.own.length) {
      // Every one of yours under this chip, in case you have both forms.
      if (!past) entry.own.forEach((id) => attempt(client.redactEvent(room.roomId, id)));
      return;
    }
    // Only a built-in emoji is sent: as it was received, if that's it with or without U+FE0F and no more.
    const emoji = builtInEmoji(key);
    if (!emoji) return;
    const forms = [emoji, plain(emoji), `${plain(emoji)}\uFE0F`];
    keepRecent(emoji);
    attempt(
      client.sendEvent(
        room.roomId,
        "m.reaction" as any,
        {
          "m.relates_to": {
            rel_type: "m.annotation",
            event_id: event.getId(),
            key: entry && forms.includes(entry.key) ? entry.key : emoji,
          },
        } as any,
      ),
    );
  };

  const usable = sent && !event.isRedacted();
  const snoozable = usable && !!onSnooze;
  /** Opens the snooze times beside the button that asked for them, or closes them if it opened them. */
  const openSnooze = (button: HTMLElement) => {
    const box = button.getBoundingClientRect();
    const point = { x: box.left, y: box.bottom + 4, above: box.top - 4 };
    setPicking(false);
    setMenu(menu?.anchor === button ? null : { anchor: button, point, view: "snooze" });
  };

  // What can be done with the message, offered by the buttons beside it and by right-clicking it.
  const offered = [
    { label: "Reply", Icon: ArrowBendUpLeftIcon, run: onReply },
    here && !past && contentOf(event).msgtype === "m.text" && { label: "Edit", Icon: PencilSimpleIcon, run: onEdit },
    !mine &&
      onBlock && { label: `Block ${event.getSender()}`, Icon: ProhibitIcon, run: onBlock, destructive: true },
    here &&
      !past && {
        label: "Delete",
        Icon: TrashIcon,
        run: () => confirm("Delete this message?") && attempt(client.redactEvent(room.roomId, event.getId()!)),
        destructive: true,
      },
  ].filter((a) => !!a);
  const text = ["m.text", "m.notice", "m.emote"].includes(contentOf(event).msgtype ?? "") && !event.isDecryptionFailure();
  const snoozeLabel = snoozed ? "Change snooze time" : "Snooze";
  /** Takes back the snooze, or the reminder it has turned into. */
  const unsnooze = snoozed
    ? () => onSnooze?.(null)
    : back
      ? () => attempt(dismissSnooze(client, room, event.getId()!))
      : undefined;
  const picture = menu?.picture;
  // Reply comes first, and what can't be taken back comes last, below a line.
  const [reply, ...others] = offered;
  const item = ({ label, Icon, run, destructive }: (typeof offered)[number]) => (
    <button
      key={label}
      role="menuitem"
      // Gets the cursor, rather than a reaction that Enter would send.
      data-first={label === "Reply" || undefined}
      className={destructive ? "danger" : undefined}
      title={label}
      onClick={run}
    >
      <Icon size={16} aria-hidden="true" /> {label.startsWith("Block ") ? `Block ${sender}…` : label}
    </button>
  );

  // Your messages sit on the right with no avatar or name; everyone else's sit on the left.
  return (
    <div
      className={`message ${grouped ? "grouped" : ""} ${mine ? "mine" : ""} ${menu ? "menu-open" : ""}`}
      onContextMenu={(e) => {
        // A menu is drawn elsewhere on the page, but React still passes its clicks up through here.
        if (!usable || !e.currentTarget.contains(e.target as Node) || browserMenu(e)) return;
        e.preventDefault();
        setPicking(false);
        const picture = (e.target as Element).closest<HTMLImageElement>("img.media") ?? undefined;
        setMenu({ anchor: e.currentTarget, point: { x: e.clientX, y: e.clientY }, view: "all", picture });
      }}
    >
      {!mine && (
        <div className="gutter">
          {!grouped && <Avatar client={client} mxc={event.sender?.getMxcAvatarUrl()} name={sender} />}
        </div>
      )}
      <div className="column">
        {!grouped && (
          <div className="meta">
            {mine ? <span className="sr-only">You</span> : <strong title={event.getSender()}>{sender}</strong>}
            <span className="time">
              {new Date(event.getTs()).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
            </span>
          </div>
        )}
        <div className="line">
          <div className={`bubble ${sending ? "sending" : ""}`} title={sending ? "Sending…" : undefined}>
            {replyId && (
              <blockquote className="reply">
                {replied && client.isUserIgnored(replied.getSender()!)
                  ? "A message from someone you blocked"
                  : replied
                    ? `${replied.sender?.name ?? replied.getSender()}: ${plainBody(replied).slice(0, 120)}`
                    : "In reply to an earlier message"}
              </blockquote>
            )}
            <Body client={client} event={event} onOpenPicture={props.onOpenPicture} />
            <span className="flags">
              <Shield client={client} event={event} covered={props.covered} />
              {event.replacingEventId() && !event.isRedacted() && <span className="muted small">(edited)</span>}
              {failure && (
                <span className="error">
                  {failure.unsure
                    ? `${lostEdit ? "Edit may" : "May"} not have been delivered`
                    : `${lostEdit ? "Edit not" : "Not"} delivered`}
                  {failure.why && `: ${failure.why}`}
                </span>
              )}
              {event.status === EventStatus.NOT_SENT && (
                <>
                  <span className="error">Not sent</span>
                  {event.isEncrypted() ? (
                    <span>Discard and resend to check recipients again.</span>
                  ) : (
                    <button className="link" onClick={() => attempt(client.resendEvent(event, room))}>
                      Retry
                    </button>
                  )}
                  <button className="link" onClick={() => client.cancelPendingEvent(event)}>
                    Discard
                  </button>
                </>
              )}
            </span>
            {sending && <span className="sr-only">Sending…</span>}
          </div>
          {usable && (
            <div className="tools">
              <div ref={actions} className={`actions ${picking || menu ? "open" : ""}`}>
                {picking ? (
                  <>
                    {QUICK.map((k) => (
                      <button key={k} onClick={() => react(k)}>
                        {k}
                      </button>
                    ))}
                    <button
                      ref={more}
                      onClick={() => setPicking(picking === "all" ? "quick" : "all")}
                      title="More emoji"
                      aria-label="More emoji"
                      aria-haspopup="dialog"
                      aria-expanded={picking === "all"}
                    >
                      <PlusIcon size={16} aria-hidden="true" />
                    </button>
                  </>
                ) : (
                  <>
                    {canReact && (
                      <button onClick={() => setPicking("quick")} title="React" aria-label="React">
                        <SmileyIcon size={16} aria-hidden="true" />
                      </button>
                    )}
                    {offered.map(({ label, Icon, run, destructive }, i) => (
                      <Fragment key={label}>
                        <button
                          className={destructive ? "destructive" : undefined}
                          onClick={run}
                          title={label}
                          aria-label={label}
                        >
                          <Icon size={16} aria-hidden="true" />
                        </button>
                        {/* After Reply, where it's close to hand. */}
                        {i === 0 && snoozable && (
                          <button
                            onClick={(e) => openSnooze(e.currentTarget)}
                            title={snoozeLabel}
                            aria-label={snoozeLabel}
                            aria-haspopup="menu"
                            aria-expanded={menu?.view === "snooze"}
                          >
                            <ClockIcon size={16} aria-hidden="true" />
                          </button>
                        )}
                      </Fragment>
                    ))}
                  </>
                )}
              </div>
            </div>
          )}
        </div>
        {(snoozed || back) && snoozable && (
          <div className="snoozed-note">
            <button
              onClick={(e) => openSnooze(e.currentTarget)}
              aria-haspopup="menu"
              title={snoozed ? "Change or remove the snooze" : "Snooze again, or remove the reminder"}
            >
              <ClockIcon className="inline" size={12} aria-hidden="true" />{" "}
              {snoozed ? `Snoozed until ${snoozeWhen(snoozed)}` : "Back from snooze"}
            </button>
          </div>
        )}
        {reactions.size > 0 && (
          <div className="reactions">
            {[...reactions].map(([id, r]) => (
              <button
                key={id}
                disabled={r.own.length ? past : !canReact || !builtInEmoji(id)}
                title={
                  r.real
                    ? "Reactions are public to the homeserver"
                    : `By text from ${list([...r.senders].map((id) => room.getMember(id)?.name ?? id))}`
                }
                className={r.own.length ? "on" : ""}
                onClick={() => react(r.key)}
              >
                {(builtInEmoji(id) ?? r.key).slice(0, 16)}
                {r.senders.size > 1 && ` ${r.senders.size}`}
              </button>
            ))}
          </div>
        )}
        {seenBy && <Readers client={client} readers={seenBy} />}
      </div>
      {usable && picking === "all" && (
        // Anchored to the whole row, so a press on a quick one there still counts.
        <EmojiPicker
          anchor={actions.current!}
          onPick={react}
          onClose={(refocus) => {
            setPicking(refocus ? "quick" : false);
            if (refocus) more.current?.focus();
          }}
          closeOnScroll
        />
      )}
      {menu?.view === "snooze" && onSnooze && (
        <SnoozeMenu
          anchor={menu.anchor}
          point={menu.point}
          onPick={onSnooze}
          onUnsnooze={unsnooze}
          unsnoozeLabel={snoozed ? "Unsnooze" : "Remove reminder"}
          onClose={() => setMenu(null)}
        />
      )}
      {menu?.view === "all" && (
        <Dropdown anchor={menu.anchor} point={menu.point} label="Message actions" onClose={() => setMenu(null)}>
          {canReact && (
            <>
              <div className="dropdown-reactions" role="group" aria-label="React">
                {QUICK.map((k) => (
                  <button key={k} role="menuitem" onClick={() => react(k)}>
                    {k}
                  </button>
                ))}
                <button role="menuitem" title="More emoji" aria-label="More emoji" onClick={() => setPicking("all")}>
                  <PlusIcon size={18} aria-hidden="true" />
                </button>
              </div>
              <hr />
            </>
          )}
          {reply && item(reply)}
          {snoozable && (
            <button role="menuitem" data-stay onClick={() => setMenu({ ...menu, view: "snooze" })}>
              <ClockIcon size={16} aria-hidden="true" /> {snoozeLabel}…
            </button>
          )}
          {text && navigator.clipboard && (
            <button role="menuitem" onClick={() => attempt(navigator.clipboard.writeText(plainBody(event)))}>
              <CopyIcon size={16} aria-hidden="true" /> Copy text
            </button>
          )}
          {picture && (
            <>
              {!!navigator.clipboard?.write && typeof ClipboardItem !== "undefined" && (
                <button role="menuitem" onClick={() => attempt(copyPicture(picture))}>
                  <CopyIcon size={16} aria-hidden="true" /> Copy image
                </button>
              )}
              <button role="menuitem" onClick={() => savePicture(picture)}>
                <DownloadSimpleIcon size={16} aria-hidden="true" /> Save image
              </button>
            </>
          )}
          {others.filter((a) => !a.destructive).map(item)}
          {others.some((a) => a.destructive) && <hr />}
          {others.filter((a) => a.destructive).map(item)}
        </Dropdown>
      )}
    </div>
  );
}
