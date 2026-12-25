import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ClipboardEvent } from "react";
import { CryptoEvent } from "matrix-js-sdk/lib/crypto-api";
import { RoomStateEvent, type MatrixClient, type MatrixEvent } from "matrix-js-sdk";
import { ArrowLeftIcon } from "@phosphor-icons/react/ArrowLeft";
import { ArrowUpIcon } from "@phosphor-icons/react/ArrowUp";
import { CircleNotchIcon } from "@phosphor-icons/react/CircleNotch";
import { ColumnsIcon } from "@phosphor-icons/react/Columns";
import { ImageIcon } from "@phosphor-icons/react/Image";
import { InfoIcon } from "@phosphor-icons/react/Info";
import { LockSimpleIcon } from "@phosphor-icons/react/LockSimple";
import { PaperclipIcon } from "@phosphor-icons/react/Paperclip";
import { RowsIcon } from "@phosphor-icons/react/Rows";
import { SmileyIcon } from "@phosphor-icons/react/Smiley";
import { WarningIcon } from "@phosphor-icons/react/Warning";
import { XIcon } from "@phosphor-icons/react/X";
import { XCircleIcon } from "@phosphor-icons/react/XCircle";
import { acceptChat, isDisplayable, lastMessage, markRead, seenNotes, typingText, type Chat } from "../chats";
import { ChatName } from "./ChatText";
import { markDevicesKnown } from "../senders";
import { settings } from "../settings";
import { isMine, myIds, stopAsking, unclaimedNetwork } from "../own";
import { audience, revokeBridgeTrust, type Recipient } from "../recipients";
import { confirmAndBlock, blockTarget, isFlagged, isOneToOne, markKnown, repliedIn } from "../contacts";
import { plainBody } from "../content";
import { canShow, encryptionState, fileContent, pastedImages, sendFile } from "../media";
import { addOutgoing, onOutgoingChange, outgoingRevision, removeOutgoing, withOutgoing } from "../outgoing";
import { Drafts, type Draft } from "../drafts";
import { replaceRange } from "../emoji";
import { Attachments, usePictures } from "./Attachments";
import { Avatar, roomAvatar } from "./Avatar";
import { Dropdown } from "./Dropdown";
import { EmojiPicker } from "./EmojiPicker";
import { useEmojiSuggest } from "./EmojiSuggest";
import { NewMark } from "./NewMark";
import { History } from "./History";
import { FileDrop, type Dropped } from "./FileDrop";
import { Members } from "./Members";
import { Message } from "./Message";
import { useTapbacks } from "./useTapbacks";
import { DeviceNote } from "./DeviceNote";
import { Rows } from "./Rows";
import { Staged } from "./Staged";
import { useTypingNotice } from "./hooks";

const sizeOf = (el: Element) => `${el.clientWidth}x${el.clientHeight}`;

/** `n` tells one visit to a message from the next. */
export interface Jump {
  event: string;
  n: number;
}

interface Props {
  client: MatrixClient;
  chat: Chat;
  version: number;
  onBack: () => void;
  /** Where drafts wait while their chat is off screen. */
  drafts?: Drafts;
  autoFocus?: boolean;
  /** Only being looked at from the search box, so nothing is marked read and the cursor stays there. */
  preview?: boolean;
  /** Set while another chat is on screen with this one. */
  split?: { stacked: boolean; onFlip: () => void; onClose: () => void };
  /** A message to show among those around it, instead of the latest ones. */
  jump?: Jump;
  /** Goes back to the latest messages. */
  onLatest?: () => void;
  /** Whether the chat's attachments show in place of its messages. */
  media?: boolean;
  onMedia?: (open: boolean) => void;
  /** Snoozes a message until a time, or with null calls that off. Left out, snoozing isn't offered. */
  onSnooze?: (eventId: string, until: number | null) => void;
}

export function RoomView(props: Props) {
  const { client, chat, version, onBack, drafts, autoFocus = true, split, jump, onLatest, media, onMedia } = props;
  const { onSnooze, preview } = props;
  const { room } = chat;
  const [store] = useState(() => drafts ?? new Drafts());
  const [saved] = useState(() => store.get(room.roomId));
  const [text, setText] = useState(saved?.text ?? "");
  const [replyTo, setReplyTo] = useState<Draft["replyTo"]>(saved?.replyTo ?? null);
  const [editing, setEditing] = useState<string | null>(saved?.editing ?? null);
  const [files, setFiles] = useState<File[]>(saved?.files ?? []);
  const [error, setError] = useState(saved?.error ?? "");
  const [uploads, setUploads] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [atStart, setAtStart] = useState(false);
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [changed, setChanged] = useState<string[]>([]);
  // The info button, while the recipient list it opens is showing.
  const [info, setInfo] = useState<HTMLElement | null>(null);
  // The message being answered, when it was picked from the chat's history.
  const [answering, setAnswering] = useState<MatrixEvent>();
  // Likewise the emoji button, while the picker is showing.
  const [emoji, setEmoji] = useState<HTMLElement | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  // The member count in the top bar, which opens the list of them.
  const members = useRef<HTMLButtonElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const size = useRef("");
  const anchor = useRef<number | null>(null);
  const declared = room.hasEncryptionStateEvent();
  const [encrypted, setEncrypted] = useState<boolean | null>(null);
  const [incomplete, setIncomplete] = useState(false);
  useEffect(() => {
    let live = true;
    void encryptionState(client, room).then(
      (value) => {
        if (live) setEncrypted(value);
      },
      () => {
        if (live) setEncrypted(null);
      },
    );
    return () => {
      live = false;
    };
  }, [client, room, declared, version]);
  const events = room
    .getLiveTimeline()
    .getEvents()
    .filter((e) => isDisplayable(e) && !client.isUserIgnored(e.getSender()!));
  const pictures = usePictures(client, events);
  const seen = seenNotes(client, room);
  // By message ID, when each snoozed one comes back, and which ones have.
  const snoozed = new Map(chat.snoozes?.away.map((m) => [m.id, m.until]));
  const returned = new Set(chat.snoozes?.back.map((m) => m.id));
  // Reactions that arrived as texts are drawn on what they react to. One you snoozed stays a message.
  const { shown, reactions: texted } = useTapbacks(client, room, events, chat.newDevices, (e) =>
    snoozed.has(e.getId()!) || returned.has(e.getId()!),
  );
  const snoozing = onSnooze && ((event: MatrixEvent) => (until: number | null) => onSnooze(event.getId()!, until));
  useSyncExternalStore(onOutgoingChange, outgoingRevision);
  // Read on each redraw, which every sync causes. The SDK's typing event is not reliable: after a
  // gap in the timeline it stops firing for that room.
  const typing = typingText(client, room);
  const noticeTyping = useTypingNotice(client, room.roomId);
  const write = (value: string) => {
    setText(value);
    // Rewriting an old message is not something for others to wait on.
    noticeTyping(!editing && !!value.trim());
  };
  const suggest = useEmojiSuggest(box, text, write);

  const loadOlder = async (count = 40) => {
    const el = scroller.current;
    if (!el || loadingOlder || atStart) return;
    setLoadingOlder(true);
    anchor.current = el.scrollHeight - el.scrollTop;
    try {
      await client.scrollback(room, count);
      // A bridge can bury the messages under updates to members and settings. With none showing there
      // is nothing to scroll, so read back until one turns up.
      while (
        room.getLiveTimeline().getPaginationToken("b" as any) &&
        !lastMessage(room, (userId) => client.isUserIgnored(userId))
      ) {
        await client.scrollback(room, 200);
      }
      setAtStart(!room.getLiveTimeline().getPaginationToken("b" as any));
    } catch (e) {
      console.warn(e);
    } finally {
      setLoadingOlder(false);
    }
  };

  useEffect(() => {
    void room.loadMembersIfNeeded().catch(console.warn);
    if (events.length < 24) void loadOlder(48);
  }, [room]);

  useEffect(() => store.keep(room.roomId, { text, replyTo, editing, files }), [store, room, text, replyTo, editing, files]);
  useEffect(
    () =>
      store.watch(room.roomId, (unsent) => {
        setText((now) => [unsent.text, now].filter(Boolean).join("\n"));
        setFiles((now) => [...unsent.files, ...now]);
        setError(unsent.error);
      }),
    [store, room],
  );

  // A draft that comes back carries on from its end, not its start.
  useLayoutEffect(() => {
    if (saved?.text) box.current?.setSelectionRange(saved.text.length, saved.text.length);
  }, []);

  // A chat that changes size, as when another opens beside it, keeps its newest message in view.
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      size.current = sizeOf(el);
      if (stuck.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Coming back from the history lands on the newest message.
  useLayoutEffect(() => {
    if (!jump) stuck.current = true;
  }, [jump]);

  // Keep the view at the bottom for new messages, and in place when older ones load above.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (stuck.current) el.scrollTop = el.scrollHeight;
    else if (anchor.current !== null && !loadingOlder) el.scrollTop = el.scrollHeight - anchor.current;
    if (!loadingOlder) anchor.current = null;
  });

  useEffect(() => {
    const read = () => {
      // Looking back through history or attachments says nothing about having seen what's new.
      if (!preview && !jump && !media && stuck.current && document.visibilityState === "visible")
        void markRead(client, room).catch(console.warn);
    };
    read();
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, [client, room, events.at(-1)?.getId(), jump, media, preview]);

  // Back from the attachments, the cursor returns to the message box.
  const covered = useRef(media);
  useEffect(() => {
    if (covered.current && !media && !preview) box.current?.focus();
    covered.current = media;
  }, [media]);

  // Answering someone, here or in another app, makes them a known contact.
  const answered = chat.isNew === false && isFlagged(room) && repliedIn(room, client.getSafeUserId());
  useEffect(() => {
    if (answered && !preview) void markKnown(client, room).catch(console.warn);
  }, [client, room, answered, preview]);

  const blockSender = async (userId?: string) => {
    setError("");
    try {
      const target = userId
        ? { userId, leave: await isOneToOne(client, room, userId) }
        : await blockTarget(client, room);
      if (!target) return setError("To block someone in this group, use the block button on one of their messages.");
      if ((await confirmAndBlock(client, room, target.userId, target.leave)) === "left") (split?.onClose ?? onBack)();
    } catch (e: any) {
      setError(e?.data?.error ?? e?.message ?? "Could not block");
    }
  };

  // Warn when someone's cryptographic identity has changed since it was first seen.
  useEffect(() => {
    if (!encrypted) return;
    let live = true;
    let pending = false;
    let running = false;
    const scan = async () => {
      pending = true;
      if (running) return;
      running = true;
      while (live && pending) {
        pending = false;
        try {
          const members = await audience(client, room);
          const flagged: string[] = [];
          for (const m of members) {
            if (!live) return;
            const status = await client.getCrypto()!.getUserVerificationStatus(m.id);
            if (status.needsUserApproval) flagged.push(m.id);
          }
          if (live) {
            setRecipients(members);
            setChanged(flagged);
            setIncomplete(false);
          }
        } catch {
          if (live) setIncomplete(true);
        }
      }
      running = false;
    };
    void scan();
    client.on(CryptoEvent.UserTrustStatusChanged, scan);
    const stateChanged = (event: MatrixEvent) => {
      if (
        event.getRoomId() === room.roomId &&
        (event.getType() === "m.room.member" || event.getType() === "m.room.history_visibility")
      )
        void scan();
    };
    client.on(RoomStateEvent.Events, stateChanged);
    return () => {
      live = false;
      client.off(CryptoEvent.UserTrustStatusChanged, scan);
      client.off(RoomStateEvent.Events, stateChanged);
    };
  }, [client, room, encrypted]);

  const accept = async (userId: string) => {
    const crypto = client.getCrypto()!;
    const status = await crypto.getUserVerificationStatus(userId);
    if (status.wasCrossSigningVerified()) await crypto.withdrawVerificationRequirement(userId);
    else await crypto.pinCurrentUserIdentity(userId);
    setChanged((list) => list.filter((u) => u !== userId));
  };

  const send = async () => {
    if (preventSend) return;
    const body = text.trim();
    // An edit only changes words, so attached files wait for the next message.
    const attached = editing ? [] : files;
    if (!body && !attached.length) return;
    setError("");
    // If you've switched that on, replying accepts the new devices the bar was naming when you sent. Only a
    // reply made here counts: the server could make up one that seems to come from your other apps.
    const accepted = editing || !settings().autoTrust ? [] : chat.newDevices.map((d) => d.id);
    const content: any = { msgtype: "m.text", body, "m.mentions": {} };
    const reply =
      !editing && replyTo
        ? {
            "m.relates_to": { "m.in_reply_to": { event_id: replyTo.id } },
            "m.mentions": { user_ids: [replyTo.sender] },
          }
        : undefined;
    if (editing) {
      content["m.new_content"] = { msgtype: "m.text", body, "m.mentions": {} };
      content["m.relates_to"] = { rel_type: "m.replace", event_id: editing };
      content.body = `* ${body}`;
    } else Object.assign(content, reply);
    setText("");
    setReplyTo(null);
    setEditing(null);
    if (attached.length) setFiles([]);
    noticeTyping(false);
    onLatest?.();
    stuck.current = true;
    let left = attached;
    if (attached.length) setUploads((n) => n + 1);
    // Any words are the reply. Without them the first file is.
    const replying = (i: number) => (!body && i === 0 ? reply : undefined);
    // With files to upload, everything shows in the chat at once, so it doesn't jump as each one lands.
    const shown = attached.map((file, i) => addOutgoing(client, room.roomId, fileContent(file, replying(i)), file));
    const words = attached.length && body ? addOutgoing(client, room.roomId, content) : undefined;
    try {
      for (const [i, file] of attached.entries()) {
        await sendFile(client, room.roomId, file, replying(i), shown[i]);
        left = attached.slice(i + 1);
      }
      if (body) await client.sendMessage(room.roomId, content, words);
      markDevicesKnown(client, accepted);
    } catch (e: any) {
      store.giveBack(room.roomId, { text: body, files: left, error: e?.data?.error ?? e?.message ?? "Could not send" });
    } finally {
      if (attached.length) {
        setUploads((n) => n - 1);
        removeOutgoing(words ? [...shown, words] : shown);
      }
    }
  };

  // Nothing attached or pasted is posted until Send, so a stray paste or a wrong pick never is.
  const add = (added: File[]) => {
    onMedia?.(false); // So the message box, where they wait, is in view.
    if (editing) return setError("Cancel the edit before adding a file.");
    setError("");
    setFiles((now) => [...now, ...added]);
    box.current?.focus(); // So Enter sends.
  };

  const drop = ({ files: dropped, folders }: Dropped) => {
    if (dropped.length) add(dropped);
    if (folders) setError("Folders can’t be attached. Drop the files inside instead.");
  };

  const paste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = pastedImages(e.clipboardData);
    if (!pasted.length) return;
    e.preventDefault();
    const usable = pasted.filter((file) => canShow(file.type));
    add(usable);
    if (!editing && usable.length < pasted.length)
      setError("That image type can’t be pasted. Attach it with the paperclip.");
  };

  const blocked = recipients.filter((m) => client.isUserIgnored(m.id));
  const invited = recipients.filter((m) => m.invited);
  const preventSend =
    encrypted === null ||
    (declared && !encrypted) ||
    (encrypted && (incomplete || changed.length > 0 || !recipients.length));
  // The message being answered may be older than what has loaded since a reload.
  const quoted = replyTo
    ? (room.findEventById(replyTo.id) ?? (answering?.getId() === replyTo.id ? answering : undefined))
    : undefined;
  const reply = (event: MatrixEvent) => {
    setEditing(null);
    setReplyTo({ id: event.getId()!, sender: event.getSender()! });
  };
  // Not in a stranger's chat, which could say it's bridged to get you to call their account yours.
  const askOn = chat.isNew ? null : unclaimedNetwork(client, room);
  const ready = !!text.trim() || (!editing && files.length > 0);
  const uploading = uploads > 0 && !ready;
  return (
    <div className="room" onKeyDown={(e) => e.key === "Escape" && media && !e.defaultPrevented && onMedia?.(false)}>
      <header>
        <button className="back" onClick={onBack} title="Back to list" aria-label="Back to list">
          <ArrowLeftIcon size={18} aria-hidden="true" />
        </button>
        <Avatar client={client} mxc={roomAvatar(room)} name={chat.name} />
        <div className="title">
          <h2>
            <ChatName chat={chat} />
            {chat.isNew && <NewMark />}
          </h2>
          <div className="muted small">
            {encrypted === null || (declared && !encrypted) ? (
              "Encryption unconfirmed"
            ) : encrypted ? (
              <>
                <LockSimpleIcon className="inline" size={12} weight="fill" aria-hidden="true" /> End-to-end encrypted
              </>
            ) : (
              "Not end-to-end encrypted"
            )}
            {chat.network && ` · ${chat.isNew ? "Unverified label: " : ""}${chat.network}`} ·{" "}
            <Members client={client} room={room} button={members} onError={setError} />
            {encrypted && blocked.length > 0 && (
              <>
                {" · "}
                <WarningIcon className="inline shield" size={12} weight="fill" aria-hidden="true" /> Blocked members can
                still read messages
              </>
            )}
          </div>
        </div>
        {encrypted && recipients.length > 0 && (
          <button
            className="room-info"
            title="Eligible recipients"
            aria-label="Eligible recipients"
            aria-haspopup="dialog"
            aria-expanded={!!info}
            onClick={(e) => setInfo(info ? null : e.currentTarget)}
          >
            <InfoIcon size={18} aria-hidden="true" />
          </button>
        )}
        <button
          className="room-media"
          title="Attachments"
          aria-label="Attachments"
          aria-pressed={!!media}
          onClick={() => onMedia?.(!media)}
        >
          <ImageIcon size={18} aria-hidden="true" />
        </button>
        {split && (
          <div className="pane-tools">
            <button
              className="flip"
              title={split.stacked ? "Side by side" : "Stack"}
              aria-label={split.stacked ? "Side by side" : "Stack"}
              onClick={split.onFlip}
            >
              {split.stacked ? <ColumnsIcon size={18} aria-hidden="true" /> : <RowsIcon size={18} aria-hidden="true" />}
            </button>
            <button title="Close" aria-label="Close" onClick={split.onClose}>
              <XIcon size={18} aria-hidden="true" />
            </button>
          </div>
        )}
      </header>
      {info && (
        <Dropdown anchor={info} role="dialog" label="Eligible recipients" onClose={() => setInfo(null)}>
          <div className="recipients">
            <strong>
              {recipients.length} eligible recipients including you · {invited.length} invited
            </strong>
            {recipients.map((m) => (
              <div key={m.id}>
                {m.id}
                {m.invited && " (invited)"}
                {client.isUserIgnored(m.id) && " (blocked)"}
              </div>
            ))}
          </div>
          <hr />
          <button onClick={() => void revokeBridgeTrust(client, room).catch((e) => setError(e.message))}>
            Review trusted bridge devices
          </button>
        </Dropdown>
      )}

      {(chat.isNew || chat.newDevices.length > 0) && (
        <div className="banner">
          <span>
            {chat.isNew && (
              <>
                New contact
                {chat.inviter && (
                  <>
                    : invited by <strong>{chat.inviter}</strong>
                  </>
                )}
                . Check the address before you trust the name.{" "}
              </>
            )}
            {chat.newDevices.map((device) => (
              <DeviceNote key={device.id} client={client} room={room} device={device} />
            ))}
          </span>
          <button onClick={() => void acceptChat(client, chat).catch((e) => setError(e.message))}>Mark trusted</button>
          {chat.isNew && (
            <button className="danger" onClick={() => void blockSender()}>
              Block
            </button>
          )}
        </div>
      )}
      {incomplete && <div className="banner warn">Identity checks incomplete</div>}
      {changed.map((userId) => (
        <div className="banner warn" key={userId}>
          <span>
            <strong>{userId}</strong>’s encryption identity changed. Check with them before sending anything sensitive.
          </span>
          <button onClick={() => void accept(userId)}>Accept</button>
        </div>
      ))}

      {askOn && (
        <div className="banner ask-me">
          <span>
            Which member is you on <strong>{askOn}</strong>? Until you pick, what you send from there may show as someone
            else’s.
          </span>
          <button onClick={() => members.current?.click()}>Choose…</button>
          <button
            title={`Don’t ask about ${askOn} again. You can still choose from the member count above.`}
            onClick={() => {
              try {
                stopAsking(client, askOn);
              } catch {
                setError("That couldn’t be saved in this browser.");
              }
            }}
          >
            Don’t ask again
          </button>
        </div>
      )}

      <div className="room-main">
        {/* Still laid out under the attachments, so that it's as you left it afterwards. */}
        <div className="room-chat" inert={media}>
          <div
            className="timeline"
            // Kept while the history shows, so it's as you left it.
            hidden={!!jump}
            ref={scroller}
            onScroll={(e) => {
              const el = e.currentTarget;
              // A scroll still on its way when the chat changes size says nothing about where you meant to be.
              if (!size.current || size.current === sizeOf(el))
                stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
              if (el.scrollTop < 100) void loadOlder();
            }}
            // Images have no height until they load, which would push the newest message out of view.
            onLoadCapture={(e) => {
              if (stuck.current) e.currentTarget.scrollTop = e.currentTarget.scrollHeight;
            }}
          >
            {!atStart && (
              <button className="link older" onClick={() => void loadOlder()} disabled={loadingOlder}>
                {loadingOlder ? "Loading…" : "Load older messages"}
              </button>
            )}
            <Rows events={withOutgoing(room.roomId, shown)} mine={(event) => isMine(room, event, myIds(client))}>
              {(event, grouped) => (
                <Message
                  client={client}
                  room={room}
                  event={event}
                  grouped={grouped}
                  onReply={() => reply(event)}
                  seen={seen.get(event.getId()!)}
                  texted={texted.get(event.getId()!)}
                  covered={chat.newDevices}
                  onEdit={() => {
                    noticeTyping(false);
                    setReplyTo(null);
                    setEditing(event.getId()!);
                    setText(plainBody(event));
                  }}
                  onError={setError}
                  onBlock={() => void blockSender(event.getSender())}
                  onOpenPicture={pictures.opener(event)}
                  snoozed={snoozed.get(event.getId()!)}
                  back={returned.has(event.getId()!)}
                  onSnooze={snoozing?.(event)}
                />
              )}
            </Rows>
            {typing && (
              <div className="typing muted small" role="status">
                {typing}
              </div>
            )}
          </div>
          {pictures.viewer}
          {jump && (
            <History
              key={jump.n}
              client={client}
              room={room}
              eventId={jump.event}
              onReply={(event) => {
                reply(event);
                setAnswering(event);
                box.current?.focus();
              }}
              onError={setError}
              onBlock={(userId) => void blockSender(userId)}
              onLatest={() => onLatest?.()}
              covered={chat.newDevices}
              snoozed={snoozed}
              returned={returned}
              onSnooze={snoozing}
            />
          )}

          <div className="composer">
            {error && <div className="error">{error}</div>}
            <div className="compose-field">
              {suggest.list}
              {(replyTo || editing) && (
                <div className="context">
                  <span>
                    {editing
                      ? "Editing your message"
                      : quoted
                        ? `Replying to: ${plainBody(quoted).slice(0, 80)}`
                        : "Replying to an earlier message"}
                  </span>
                  <button
                    title="Cancel"
                    aria-label="Cancel"
                    onClick={() => {
                      if (editing) setText("");
                      setReplyTo(null);
                      setEditing(null);
                    }}
                  >
                    <XCircleIcon size={18} weight="fill" aria-hidden="true" />
                  </button>
                </div>
              )}
              {files.length > 0 && (
                <Staged
                  files={files}
                  onRemove={(index) => {
                    setFiles((now) => now.filter((_, i) => i !== index));
                    box.current?.focus(); // So Enter still sends.
                  }}
                />
              )}
              <div className="compose-row">
                <textarea
                  ref={box}
                  rows={Math.min(6, text.split("\n").length)}
                  value={text}
                  // With two chats up, the box says which one it sends to.
                  placeholder={split ? `Message ${chat.name}` : "Message"}
                  aria-label="Message"
                  autoFocus={autoFocus}
                  {...suggest.boxProps}
                  onChange={(e) => {
                    write(e.target.value);
                    suggest.follow(e.target);
                  }}
                  onPaste={paste}
                  onKeyDown={(e) => {
                    if (suggest.key(e)) return;
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      // A held Enter, say one that just picked this chat from search, must not send its draft.
                      if (!e.repeat) void send();
                    }
                  }}
                />
                <button
                  className="emoji-open"
                  title="Emoji"
                  aria-label="Emoji"
                  aria-haspopup="dialog"
                  aria-expanded={!!emoji}
                  onClick={(e) => {
                    setEmoji(emoji ? null : e.currentTarget);
                    if (emoji) box.current?.focus();
                  }}
                >
                  <SmileyIcon size={18} aria-hidden="true" />
                </button>
                <label className="attach" title="Attach files">
                  <PaperclipIcon size={18} aria-hidden="true" />
                  <input
                    type="file"
                    multiple
                    aria-label="Attach files"
                    onChange={(e) => {
                      const picked = [...(e.target.files ?? [])];
                      e.target.value = "";
                      if (picked.length) add(picked);
                    }}
                  />
                </label>
                <button
                  className="send"
                  title={uploading ? "Uploading…" : "Send"}
                  aria-label={uploading ? "Uploading…" : "Send"}
                  onClick={() => void send()}
                  disabled={!ready || preventSend}
                >
                  {uploading ? (
                    <CircleNotchIcon className="spin" size={16} aria-hidden="true" />
                  ) : (
                    <ArrowUpIcon size={16} weight="bold" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
        {media && <Attachments client={client} room={room} onClose={() => onMedia?.(false)} />}
      </div>
      {emoji && (
        <EmojiPicker
          anchor={emoji}
          onPick={(char) => {
            const el = box.current!;
            write(replaceRange(el, el.selectionStart, el.selectionEnd, char));
          }}
          onClose={(refocus) => {
            setEmoji(null);
            if (refocus) box.current?.focus();
          }}
        />
      )}
      <FileDrop name={chat.name} refusal={editing ? "Cancel the edit before adding a file" : undefined} onDrop={drop} />
    </div>
  );
}
