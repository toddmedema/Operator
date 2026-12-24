import { useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { EventStatus, type MatrixClient, type MatrixEvent, type Room, type RoomMember } from "matrix-js-sdk";
import { contentOf, plainBody, safeHtml } from "../content";
import { keepRecent, plain } from "../emoji";
import { CryptoEvent, DecryptionFailureCode, EventShieldColour, EventShieldReason } from "matrix-js-sdk/lib/crypto-api";
import { ArrowBendUpLeftIcon } from "@phosphor-icons/react/ArrowBendUpLeft";
import { DownloadSimpleIcon } from "@phosphor-icons/react/DownloadSimple";
import { ImageIcon } from "@phosphor-icons/react/Image";
import { PencilSimpleIcon } from "@phosphor-icons/react/PencilSimple";
import { PlayIcon } from "@phosphor-icons/react/Play";
import { ProhibitIcon } from "@phosphor-icons/react/Prohibit";
import { SmileyIcon } from "@phosphor-icons/react/Smiley";
import { TrashIcon } from "@phosphor-icons/react/Trash";
import { UserCheckIcon } from "@phosphor-icons/react/UserCheck";
import { UserMinusIcon } from "@phosphor-icons/react/UserMinus";
import { WarningIcon } from "@phosphor-icons/react/Warning";
import { canShow, drawnBox, fileSize, noteLoaded, objectUrl, pictureSize, useMedia } from "../media";
import { outgoingFile } from "../outgoing";
import { botsIn } from "../contacts";
import { isBridged, isMine, myIds, setOwnAccount } from "../own";
import { Avatar } from "./Avatar";
import { Mark } from "./Mark";
import { deviceId, knownDevices, knownRevision, onKnownChange, type NewDevice } from "../senders";

interface Props {
  client: MatrixClient;
  room: Room;
  event: MatrixEvent;
  grouped: boolean;
  /** Who has read up to here, for your own messages. */
  seen?: RoomMember[];
  onReply: () => void;
  onEdit: () => void;
  onError: (message: string) => void;
  onBlock?: () => void;
  /**
   * Set when this is being read in the chat's history, where a change to an old message wouldn't
   * show, so there's no editing or deleting.
   */
  past?: boolean;
  /** Where to look up the message this one answers, if not in the chat's own timeline. */
  find?: (eventId: string) => MatrixEvent | undefined;
  /** Devices the chat's bar already points out, so these messages need no warning for them. */
  covered?: NewDevice[];
}

const QUICK = ["👍", "❤️", "😂", "😮", "😢", "🎉"];
/** The only keys a button here will send: each of those, with and without U+FE0F. */
const SENDABLE = QUICK.flatMap((q) => [plain(q), `${plain(q)}\uFE0F`]);
const builtIn = (key: string) => QUICK.find((q) => plain(q) === plain(key));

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
}

function Media({ client, content, sticker, txnId }: MediaProps) {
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
  if (file) return <img className="media" src={own} alt={name} {...box} />;
  if (failed)
    return (
      <span className="muted">
        Couldn’t load {name}: {failed}
      </span>
    );
  if (kind === "m.image" && (requested || auto)) {
    if (src)
      return (
        <img
          className="media"
          src={src}
          alt={name}
          {...box}
          onLoad={(e) => {
            noteLoaded(mxc, e.currentTarget);
            measured();
          }}
        />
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

function Body({ client, event }: { client: MatrixClient; event: MatrixEvent }) {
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

export function Shield({ client, event, covered }: ShieldProps) {
  const displayed = event.replacingEvent() ?? event;
  useSyncExternalStore(onKnownChange, knownRevision);
  const [shield, setShield] = useState<{ colour: EventShieldColour; reason: EventShieldReason | null }>();
  useEffect(() => {
    let revision = 0;
    const check = async () => {
      const current = ++revision;
      setShield(undefined);
      if (!displayed.isEncrypted() || displayed.isRedacted() || displayed.status) return;
      const info = await client
        .getCrypto()
        ?.getEncryptionInfoForEvent(displayed)
        .catch(() => null);
      if (current === revision)
        setShield({
          colour: info?.shieldColour ?? EventShieldColour.GREY,
          reason: info?.shieldReason ?? null,
        });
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

  if (
    client.getRoom(event.getRoomId())?.hasEncryptionStateEvent() &&
    !displayed.isEncrypted() &&
    !displayed.isRedacted() &&
    !displayed.status
  ) {
    return warning("Sent without encryption");
  }
  // Grey shields are deliberately not shown; only red ones warn.
  if (shield?.colour !== EventShieldColour.RED) return null;
  // Another account's device sending for them, as a bridge's does, is pointed out once rather than
  // on every message: by the chat's bar until it's known, and not at all after.
  if (shield.reason === EventShieldReason.MISMATCHED_SENDER) {
    const id = deviceId(displayed);
    if (id && (covered?.some((d) => d.id === id) || knownDevices(client).has(id))) return null;
  }
  const why = reasons[shield.reason ?? EventShieldReason.UNKNOWN] ?? "Unable to verify sender";
  return warning(why);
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
  const [picking, setPicking] = useState(false);
  const actions = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!picking) return;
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
  const bot = isBridged(room) && botsIn(room).has(event.getSender()!);
  const sent = !event.status && !!event.getId()?.startsWith("$");
  // Not at the server yet. The bubble only fades, since a line added and then removed would move the chat.
  const sending = !!event.status && event.status !== EventStatus.SENT && event.status !== EventStatus.NOT_SENT;

  const replyId =
    event.getWireContent()["m.relates_to"]?.["m.in_reply_to"]?.event_id ??
    contentOf(event)["m.relates_to"]?.["m.in_reply_to"]?.event_id;
  const replied = replyId ? (find ? find(replyId) : room.findEventById(replyId)) : undefined;

  // Both forms of an emoji share a chip. `key` is one that was received, to send so other apps count it with that.
  const reactions = new Map<string, { key: string; senders: Set<string>; own: string[] }>();
  const related = event.getId()
    ? room.relations.getChildEventsForEvent(event.getId()!, "m.annotation", "m.reaction")
    : undefined;
  for (const r of related?.getRelations() ?? []) {
    const key = contentOf(r)["m.relates_to"]?.key;
    if (r.isRedacted() || typeof key !== "string" || !key) continue;
    if (client.isUserIgnored(r.getSender()!)) continue;
    const entry = reactions.get(plain(key)) ?? { key, senders: new Set<string>(), own: [] };
    entry.senders.add(r.getSender()!);
    if (r.getSender() === me) entry.own.push(r.getId()!);
    reactions.set(plain(key), entry);
  }

  const run = (work: Promise<unknown>) => void work.catch((e) => onError(e?.data?.error ?? e.message));

  const react = (key: string) => {
    setPicking(false);
    const entry = reactions.get(plain(key));
    if (entry?.own.length) {
      // Every one of yours under this chip, in case you have both forms.
      if (!past) entry.own.forEach((id) => run(client.redactEvent(room.roomId, id)));
      return;
    }
    const quick = builtIn(key);
    if (!quick) return;
    keepRecent(quick);
    run(
      client.sendEvent(
        room.roomId,
        "m.reaction" as any,
        {
          "m.relates_to": {
            rel_type: "m.annotation",
            event_id: event.getId(),
            key: entry && SENDABLE.includes(entry.key) ? entry.key : quick,
          },
        } as any,
      ),
    );
  };

  /** Says whether the account that sent this is you on another network. */
  const claim = (yes: boolean) => {
    const id = event.getSender()!;
    if (
      yes &&
      !confirm(
        `Is ${sender} (${id}) you? Its messages${bot ? ", other than notices," : ""} will show as yours, ` +
          "in every chat, in this browser.",
      )
    )
      return;
    try {
      setOwnAccount(client, id, yes);
    } catch {
      onError("That couldn’t be saved in this browser.");
    }
  };

  // Your messages sit on the right with no avatar or name; everyone else's sit on the left.
  return (
    <div className={`message ${grouped ? "grouped" : ""} ${mine ? "mine" : ""}`}>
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
            <Body client={client} event={event} />
            <span className="flags">
              <Shield client={client} event={event} covered={props.covered} />
              {event.replacingEventId() && !event.isRedacted() && <span className="muted small">(edited)</span>}
              {event.status === EventStatus.NOT_SENT && (
                <>
                  <span className="error">Not sent</span>
                  {event.isEncrypted() ? (
                    <span>Discard and resend to check recipients again.</span>
                  ) : (
                    <button className="link" onClick={() => run(client.resendEvent(event, room))}>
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
          {sent && !event.isRedacted() && (
            <div className="tools">
              <div ref={actions} className={`actions ${picking ? "open" : ""}`}>
                {picking ? (
                  QUICK.map((k) => (
                    <button key={k} onClick={() => react(k)}>
                      {k}
                    </button>
                  ))
                ) : (
                  <>
                    <button onClick={() => setPicking(true)} title="React" aria-label="React">
                      <SmileyIcon size={16} aria-hidden="true" />
                    </button>
                    <button onClick={onReply} title="Reply" aria-label="Reply">
                      <ArrowBendUpLeftIcon size={16} aria-hidden="true" />
                    </button>
                    {here && !past && contentOf(event).msgtype === "m.text" && (
                      <button onClick={onEdit} title="Edit" aria-label="Edit">
                        <PencilSimpleIcon size={16} aria-hidden="true" />
                      </button>
                    )}
                    {!mine && isBridged(room) && !(bot && contentOf(event).msgtype === "m.notice") && (
                      <button onClick={() => claim(true)} title="This is me" aria-label="This is me">
                        <UserCheckIcon size={16} aria-hidden="true" />
                      </button>
                    )}
                    {mine && !here && (
                      <button
                        onClick={() => claim(false)}
                        title={`Not me: ${event.getSender()}`}
                        aria-label="Not me"
                      >
                        <UserMinusIcon size={16} aria-hidden="true" />
                      </button>
                    )}
                    {!mine && onBlock && (
                      <button
                        className="destructive"
                        onClick={onBlock}
                        title={`Block ${event.getSender()}`}
                        aria-label={`Block ${event.getSender()}`}
                      >
                        <ProhibitIcon size={16} aria-hidden="true" />
                      </button>
                    )}
                    {here && !past && (
                      <button
                        className="destructive"
                        title="Delete"
                        aria-label="Delete"
                        onClick={() =>
                          confirm("Delete this message?") && run(client.redactEvent(room.roomId, event.getId()!))
                        }
                      >
                        <TrashIcon size={16} aria-hidden="true" />
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>
        {reactions.size > 0 && (
          <div className="reactions">
            {[...reactions].map(([id, r]) => (
              <button
                key={id}
                disabled={r.own.length ? past : !builtIn(id)}
                title="Reactions are public to the homeserver"
                className={r.own.length ? "on" : ""}
                onClick={() => react(r.key)}
              >
                {(builtIn(id) ?? r.key).slice(0, 16)}
                {r.senders.size > 1 && ` ${r.senders.size}`}
              </button>
            ))}
          </div>
        )}
        {seenBy && <Readers client={client} readers={seenBy} />}
      </div>
    </div>
  );
}
