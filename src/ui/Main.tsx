import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { SyncState, type MatrixClient } from "matrix-js-sdk";
import { GearSixIcon } from "@phosphor-icons/react/GearSix";
import { buildChats, type Chat } from "../chats";
import { logout } from "../matrix";
import { onOwnChange, ownRevision } from "../own";
import { dismissSnooze, snoozeMessage } from "../reminders";
import { Drafts } from "../drafts";
import { faviconHref } from "../favicon";
import { pendingInvites } from "../invites";
import { onSettingsChange, settingsRevision } from "../settings";
import { snoozeWhen } from "../snooze";
import { beside, close, keepView, NOTHING, replace, savedView, show, type View } from "../split";
import { useAlarm, useClientVersion, useLatestMessages, useNewDevices, useSnoozedMessages } from "./hooks";
import { ChatList, type Found } from "./ChatList";
import { ErrorBoundary } from "./ErrorBoundary";
import { useStrayDropGuard } from "./FileDrop";
import { Invites } from "./Invites";
import { Logo } from "./Logo";
import { RoomView, type Jump } from "./RoomView";
import { SettingsDialog } from "./SettingsDialog";
import { Panes, useOnePane } from "./sidebar";
import { Spotlight } from "./Spotlight";
import { focusChat, Split, type Target } from "./Split";
import { Toast, type Notice } from "./Toast";
import { Verification } from "./Verification";

const STACKED = "tm-split-stacked";

interface PaneProps {
  client: MatrixClient;
  chat: Chat;
  version: number;
  drafts: Drafts;
  /** Only counts when the chat first appears. */
  autoFocus: boolean;
  /** Shown by the search box's arrows, and not picked yet. */
  preview: boolean;
  /** Whether another chat is on screen with this one. */
  split: boolean;
  stacked: boolean;
  onBack: () => void;
  onClose: (id: string) => void;
  onFlip: () => void;
  jump?: Jump;
  onLatest: (id: string) => void;
  /** Whether the chat's attachments show in place of its messages. */
  media: boolean;
  onMedia: (id: string, open: boolean) => void;
  onSnooze: (chat: Chat, eventId: string, until: number | null) => void;
}

// Moving between two chats must not redraw either: a redraw can scroll it while you select text to copy.
// The callbacks never change, so only these can.
const ChatPane = memo(
  function ChatPane(props: PaneProps) {
    const { client, chat, version, drafts, autoFocus, split, stacked, onBack, onClose, onFlip, jump, onLatest } = props;
    const { media, onMedia, onSnooze, preview } = props;
    const controls = split ? { stacked, onFlip, onClose: () => onClose(chat.id) } : undefined;
    const problem = (why: string) => (
      <div className="center muted">
        {why}
        {controls && <button onClick={controls.onClose}>Close</button>}
      </div>
    );
    if (chat.failed) return problem(chat.failed);
    return (
      <ErrorBoundary fallback={problem("This chat couldn’t be displayed.")}>
        <RoomView
          client={client}
          chat={chat}
          version={version}
          drafts={drafts}
          autoFocus={autoFocus}
          preview={preview}
          split={controls}
          onBack={onBack}
          jump={jump}
          onLatest={() => onLatest(chat.id)}
          media={media}
          onMedia={(open) => onMedia(chat.id, open)}
          onSnooze={(eventId, until) => onSnooze(chat, eventId, until)}
        />
      </ErrorBoundary>
    );
  },
  (a, b) =>
    a.chat === b.chat &&
    a.version === b.version &&
    a.split === b.split &&
    a.stacked === b.stacked &&
    a.jump === b.jump &&
    a.media === b.media &&
    a.preview === b.preview,
);

export function Main({ client, drafts: kept }: { client: MatrixClient; drafts?: Drafts }) {
  const version = useClientVersion(client);
  const [nickVersion, setNickVersion] = useState(0);
  const devices = useNewDevices(client, version);
  // Saying which accounts are you changes what's unread, and which side of a chat their messages are on.
  const own = useSyncExternalStore(onOwnChange, ownRevision);
  // Accepting invites automatically or not decides whether any are waiting for you.
  const switched = useSyncExternalStore(onSettingsChange, settingsRevision);
  const latestMessages = useLatestMessages(client, version);
  const snoozedMessages = useSnoozedMessages(client, version);
  // The last snooze to come due while the app was open.
  const [rung, setRung] = useState(0);
  const chats = useMemo(
    () => buildChats(client, devices, latestMessages.messages, snoozedMessages.found),
    [client, version, nickVersion, devices, own, switched, latestMessages.revision, snoozedMessages.revision, rung],
  );
  const invites = useMemo(() => pendingInvites(client), [client, version, switched]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  useAlarm(Math.min(...chats.flatMap((c) => c.snoozes?.away.map((m) => m.until) ?? [])), setRung);
  const [notice, setNotice] = useState<Notice | null>(null);
  // What was open before a reload. Undefined the first time, until a chat is opened or closed.
  const [view, setView] = useState(savedView);
  const landed = useRef(false);
  const [stacked, setStacked] = useState(() => localStorage.getItem(STACKED) === "1");
  const [drafts] = useState(() => kept ?? new Drafts());
  const dragged = useRef<string | null>(null);
  // Chats showing a search result among its neighbours, instead of their latest messages.
  const [jumps, setJumps] = useState<Record<string, Jump>>({});
  const visits = useRef(0);
  // Chats showing their attachments, instead of their messages.
  const [media, setMedia] = useState<string[]>([]);
  // The search result the sidebar's arrows are on: on screen, but not picked, so not marked read or
  // kept for a reload.
  const [peek, setPeek] = useState<{ id: string; jump?: Jump }>();
  // Once the arrows have moved the screen, a chat that appears leaves the cursor where it is.
  const [keepCursor, setKeepCursor] = useState(false);
  const onePane = useOnePane();
  // The last chat jumped to from outside the list, which scrolls to it.
  const [reveal, setReveal] = useState<{ id: string }>();
  useStrayDropGuard();
  const live = client.getSyncState() === SyncState.Syncing;

  const onScreen = peek ? show(view ?? NOTHING, peek.id) : view;
  const open = (onScreen?.ids ?? []).flatMap((id) => chats.find((c) => c.id === id) ?? []);
  const active = open.find((c) => c.id === onScreen?.active)?.id ?? open[0]?.id ?? null;
  const current: View = { ids: open.map((c) => c.id), active };
  const latest = useRef(current);
  latest.current = current;
  // A narrow window has room for one. The other isn't rendered, so it isn't marked read unseen.
  const shown = onePane ? open.filter((c) => c.id === active) : open;
  const other = shown.find((c) => c.id !== active)?.id ?? null;

  useEffect(() => {
    // The sync cache renders first and may be out of date, so wait for the server.
    if (landed.current || !live) return;
    landed.current = true;
    // The top chat opens by itself only if there's nothing to go back to, or none of it is still here.
    if (view && (open.length || !view.ids.length)) return;
    const top = chats.find((c) => !c.archived && !c.failed);
    setView(top ? show(NOTHING, top.id) : NOTHING);
  }, [live, chats]);
  // A message come back counts, even where the chat is muted or archived: you asked to be reminded.
  // So does an invite waiting, which is how a bridge starts a new conversation.
  const unread =
    chats.filter((c) => c.snoozes?.back.length || (c.unread && !c.muted && !c.archived)).length + invites.length;

  useEffect(() => {
    document.title = unread ? `(${unread}) The Matrix` : "The Matrix";
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (icon) icon.href = faviconHref(unread);
  }, [unread]);

  useEffect(() => localStorage.setItem(STACKED, stacked ? "1" : "0"), [stacked]);
  useEffect(() => {
    if (view) keepView(view);
  }, [view]);

  const peeked = useRef(peek);
  peeked.current = peek;
  /** Forgets what the arrows showed: something else has been picked. */
  const unpeek = useCallback(() => {
    peeked.current = undefined;
    setPeek(undefined);
    setKeepCursor(false);
  }, []);

  /** Shows a new view and puts the cursor in `id`. A chat that is only now appearing takes it by itself. */
  const go = (next: View, id: string | null) => {
    unpeek();
    setView(next);
    if (id) focusChat(id);
  };

  const showMedia = useCallback(
    (id: string, open: boolean) =>
      setMedia((ids) => (ids.includes(id) === open ? ids : open ? [...ids, id] : ids.filter((other) => other !== id))),
    [],
  );
  const toLatest = useCallback((id: string) => {
    setJumps(({ [id]: _, ...rest }) => rest);
    showMedia(id, false);
  }, []);

  // Picking a chat in the list is asking for its latest messages.
  const select = (id: string) => {
    toLatest(id);
    go(show(latest.current, id), id);
  };

  const openMessage = (id: string, event: string) => {
    // Picking the message the arrows are on keeps it as it is, without loading it again.
    const jump = peek?.id === id && peek.jump?.event === event ? peek.jump : { event, n: ++visits.current };
    setJumps((now) => ({ ...now, [id]: jump }));
    showMedia(id, false);
    go(show(latest.current, id), id);
    return jump.n;
  };

  /** Opens what ⌘K found, and brings the chat into view in the list. */
  const found = ({ chatId, eventId }: Found) => {
    setReveal({ id: chatId });
    if (eventId) openMessage(chatId, eventId);
    else select(chatId);
  };

  /** Shows what the search box's arrows are on. Null goes back to what was there. */
  const peekAt = (found: Found | null) => {
    if (!found && !peeked.current) return;
    const jump = found?.eventId ? { event: found.eventId, n: ++visits.current } : undefined;
    setPeek(found ? { id: found.chatId, jump } : undefined);
    setKeepCursor(true);
  };

  /** Picks what the arrows showed, as clicking into it does. */
  const settle = useCallback(() => {
    const now = peeked.current;
    unpeek();
    if (!now) return;
    setView(latest.current);
    setJumps(({ [now.id]: _, ...rest }) => (now.jump ? { ...rest, [now.id]: now.jump } : rest));
    showMedia(now.id, false);
  }, []);

  // A chat that leaves the screen starts at its latest when it comes back.
  useEffect(() => {
    // One the arrows only passed over hasn't left.
    if (peek) return;
    setJumps((now) => {
      const kept = Object.entries(now).filter(([id]) => current.ids.includes(id));
      return kept.length === Object.keys(now).length ? now : Object.fromEntries(kept);
    });
    setMedia((ids) => (ids.every((id) => current.ids.includes(id)) ? ids : ids.filter((id) => current.ids.includes(id))));
  }, [current.ids.join(" "), !peek]);

  const openBeside = (id: string) => go(beside(latest.current, id), id);

  const drop = (id: string, { pane, edge }: Target) => {
    if (pane) return go(replace(latest.current, pane, id), id);
    if (!edge) return select(id);
    setStacked(edge === "top" || edge === "bottom");
    go(beside(latest.current, id, edge === "top" || edge === "left"), id);
  };

  // These reach the chats on screen, which don't redraw to pick up new ones, so they never change.
  const closeChats = useCallback((gone: string[]) => {
    if (!latest.current.ids.some((id) => gone.includes(id))) return;
    settle();
    const next = close(latest.current, gone);
    setView(next);
    if (next.active) focusChat(next.active);
  }, []);
  const closeChat = useCallback((id: string) => closeChats([id]), [closeChats]);
  const snooze = useCallback(
    async (chat: Chat, eventId: string, until: number | null) => {
      try {
        const takeBack = await snoozeMessage(client, chat.room, eventId, until);
        const undo = async () => {
          try {
            await takeBack();
            setNotice(null);
          } catch (e) {
            console.error(e);
            setNotice({ text: "Couldn’t undo. Try again from Snoozed, under More filters." });
          }
        };
        setNotice({ text: until === null ? "Unsnoozed" : `Snoozed until ${snoozeWhen(until)}`, undo });
      } catch (e) {
        console.error(e);
        setNotice({ text: "That didn’t save. Try again in a moment." });
      }
    },
    [client],
  );

  // A message come back stays listed until you have opened it and moved on: to another chat, to the latest
  // messages of this one, or away altogether.
  const [viewing, setViewing] = useState<{ chat: string; event: string; n: number } | null>(null);
  const dismiss = (chat: string, event: string) => {
    const room = client.getRoom(chat);
    if (room) void dismissSnooze(client, room, event).catch(console.warn);
  };
  const openReminder = (id: string, event: string) => {
    // Going straight from one to another is moving on from the first. Opening the same one again isn't.
    if (viewing && viewing.event !== event) dismiss(viewing.chat, viewing.event);
    setViewing({ chat: id, event, n: openMessage(id, event) });
  };
  // What the search box's arrows are only passing over hasn't been moved on to.
  const stillViewing =
    !!viewing && (!!peek || (shown.some((c) => c.id === viewing.chat) && jumps[viewing.chat]?.n === viewing.n));
  useEffect(() => {
    if (!viewing || stillViewing) return;
    setViewing(null);
    dismiss(viewing.chat, viewing.event);
  }, [viewing, stillViewing]);

  const back = useCallback(() => {
    unpeek();
    setView(NOTHING);
  }, []);
  const flip = useCallback(() => setStacked((value) => !value), []);
  const activate = useCallback((id: string) => {
    // Clicking into what the arrows showed picks it. Clicking into the chat beside it doesn't.
    if (peeked.current?.id === id) {
      setReveal({ id });
      settle();
    } else unpeek();
    setView((v) => (v && v.active !== id ? { ...v, active: id } : v));
  }, []);

  const offline = client.getSyncState() === SyncState.Error || client.getSyncState() === SyncState.Reconnecting;

  return (
    <div className={`app ${shown.length ? "has-chat" : ""}`}>
      <Verification client={client} />
      <Spotlight
        client={client}
        chats={chats}
        open={[active, other]}
        onSelect={(chatId) => found({ chatId })}
        onOpenMessage={(chatId, eventId) => found({ chatId, eventId })}
      />
      {offline && <div className="banner warn">Connection lost. Retrying…</div>}
      <Panes
        sidebar={(compact) => (
          <>
            <ChatList
              client={client}
              chats={chats}
              selected={active}
              beside={other}
              onSelect={select}
              onBeside={onePane ? undefined : openBeside}
              onClose={closeChats}
              onDrag={onePane ? undefined : (id) => (dragged.current = id)}
              onRenamed={() => setNickVersion((v) => v + 1)}
              onSnooze={snooze}
              onOpenReminder={openReminder}
              viewing={stillViewing ? viewing!.event : undefined}
              onOpenMessage={openMessage}
              onPeek={onePane ? undefined : peekAt}
              reveal={reveal}
              compact={compact}
            />
            <Invites client={client} invites={invites} compact={compact} />
            {!compact && (
              <footer>
                <span title={client.getDeviceId() ?? ""}>{client.getUserId()}</span>
                <button className="gear" title="Settings" aria-label="Settings" onClick={() => setSettingsOpen(true)}>
                  <GearSixIcon size={16} aria-hidden="true" />
                </button>
                <button
                  className="link"
                  onClick={() => {
                    if (confirm("Sign out? Encryption keys held only by this browser will be deleted.")) void logout(client);
                  }}
                >
                  Sign out
                </button>
              </footer>
            )}
          </>
        )}
      >
        <Split
          active={active}
          stacked={stacked}
          dragged={() => dragged.current}
          onActivate={activate}
          onDrop={drop}
          empty={
            <div className="center muted">
              <Logo />
              Select a chat
            </div>
          }
          panes={shown.map((chat) => ({
            id: chat.id,
            content: (
              <ChatPane
                client={client}
                chat={chat}
                version={version}
                drafts={drafts}
                autoFocus={chat.id === active && !keepCursor}
                preview={chat.id === peek?.id}
                split={shown.length > 1}
                stacked={stacked}
                onBack={back}
                onClose={closeChat}
                onFlip={flip}
                jump={chat.id === peek?.id ? peek.jump : jumps[chat.id]}
                onLatest={toLatest}
                media={chat.id !== peek?.id && media.includes(chat.id)}
                onMedia={showMedia}
                onSnooze={snooze}
              />
            ),
          }))}
        />
      </Panes>
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
      <Toast notice={notice} onDone={() => setNotice(null)} />
    </div>
  );
}
