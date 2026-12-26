import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
} from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { CheckIcon } from "@phosphor-icons/react/Check";
import { CircleNotchIcon } from "@phosphor-icons/react/CircleNotch";
import { ClockIcon } from "@phosphor-icons/react/Clock";
import { DotsThreeIcon } from "@phosphor-icons/react/DotsThree";
import { WarningIcon } from "@phosphor-icons/react/Warning";
import { XIcon } from "@phosphor-icons/react/X";
import { blockTarget, confirmAndBlock, unblock } from "../contacts";
import { CHAT_DRAG } from "../split";
import {
  acceptChat,
  applyAction,
  badgeTone,
  canTrust,
  fullName,
  matches,
  setNickname,
  tone,
  type Action,
  type Chat,
} from "../chats";
import { isMac, searchHint } from "../keys";
import { dismissSnooze } from "../reminders";
import { snoozeWhen } from "../snooze";
import { Avatar, roomAvatar } from "./Avatar";
import { ChatMatches } from "./ChatMatches";
import { ChatName, ChatText } from "./ChatText";
import { trustQuestion } from "./DeviceNote";
import { Dropdown } from "./Dropdown";
import { useInDropdown } from "./InChats";
import { MessageResults, typeToSearch, useHistorySearch, useScoped } from "./Search";
import { SnoozeMenu } from "./SnoozeMenu";

const TABS = ["all", "unread"] as const;
// Out of the way, behind the ⋯ beside the tabs. The one being looked at shows as a tab until you leave it.
// Snoozed is a tab of its own for as long as a message is waiting there.
const TUCKED = ["snoozed", "archived", "blocked"] as const;
// A bridge's filter is its network's name behind this, so a room can't pass itself off as another filter.
const NET = "net:";
type Filter = (typeof TABS)[number] | (typeof TUCKED)[number] | `${typeof NET}${string}`;

// The tab is a way of working, so it's remembered. A search is only for this tab of the browser.
const FILTER = "op-list-filter";
const SEARCH = "op-list-search";

const savedFilter = (): Filter => {
  const saved = localStorage.getItem(FILTER);
  if (saved?.startsWith(NET)) return saved as Filter;
  return [...TABS, ...TUCKED].find((f) => f === saved) ?? "all";
};

const BULK = [
  "read",
  "trust",
  "pin",
  "unpin",
  "mute",
  "unmute",
  "archive",
  "unarchive",
  "leave",
] as const;

const BESIDE_KEY = isMac() ? "⌥ click" : "Alt click";

const LABELS: Partial<Record<Action, string>> = { read: "Mark read", trust: "Mark trusted" };
const bulkLabel = (a: Action) => LABELS[a] ?? a[0].toUpperCase() + a.slice(1);

/** A search result: a chat, or one message in it. */
export interface Found {
  chatId: string;
  eventId?: string;
}

interface Props {
  client: MatrixClient;
  chats: Chat[];
  /** The open chat, or the one being worked in when two are. */
  selected: string | null;
  /** The other chat on screen, if there is one. */
  beside?: string | null;
  onSelect: (id: string) => void;
  /** Opens a chat next to the open one. Left out when there's no room for two. */
  onBeside?: (id: string) => void;
  /** Takes these chats off the screen: closed from the menu, or going away. */
  onClose: (ids: string[]) => void;
  /** A row is being dragged toward the chats, or no longer is. */
  onDrag?: (id: string | null) => void;
  onRenamed: () => void;
  /** Snoozes one of a chat's messages until a time, or with null calls that off. */
  onSnooze?: (chat: Chat, eventId: string, until: number | null) => void;
  /** Shows a message that has come back from being snoozed. */
  onOpenReminder?: (chatId: string, eventId: string) => void;
  /** The one of those on screen. */
  viewing?: string;
  /** Shows a message found by searching. Left out, only chats are searched. */
  onOpenMessage?: (chatId: string, eventId: string) => void;
  /**
   * Shows the search result the arrows are on without picking it, or with null goes back to what was there.
   * Left out, when only one of the list and a chat fits, the arrows just move through the results.
   */
  onPeek?: (found: Found | null) => void;
  /** A chat jumped to from outside the list, which scrolls to it. A new object each time. */
  reveal?: { id: string };
  /** Only the avatars, for a sidebar dragged to its narrowest. */
  compact?: boolean;
}

export function ChatList(props: Props) {
  const { client, chats, selected, beside, onSelect, onBeside, onClose, onDrag, onRenamed, onOpenMessage, compact = false } =
    props;
  const { onSnooze, onOpenReminder, viewing, onPeek, reveal } = props;
  const [query, setQuery] = useState(() => sessionStorage.getItem(SEARCH) ?? "");
  const [filter, setFilter] = useState<Filter>(savedFilter);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // Which chat's menu is open. A null id is the menu for the selection. A right-click also gives the pointer.
  // With `message`, the menu is for that snoozed message of the chat, and `snooze` says the times to snooze
  // until have taken its place.
  const [menu, setMenu] = useState<{
    id: string | null;
    anchor: HTMLElement;
    point?: { x: number; y: number };
    message?: string;
    snooze?: boolean;
  } | null>(null);
  // The button the menu of tucked-away filters hangs from, while it's open.
  const [more, setMore] = useState<HTMLElement | null>(null);
  const [status, setStatus] = useState("");
  const rangeStart = useRef<string | null>(null);
  const lastPicked = useRef<HTMLElement | null>(null);
  const [openHit, setOpenHit] = useState<string | null>(null);
  const [held, setHeld] = useState<{ ids: string[]; opened: string } | null>(null);
  // The search result the arrows are on: a message's ID, or a chat's.
  const [cursor, setCursor] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  // The chat a search led to, until the list has scrolled to it.
  const sought = useRef<string | null>(null);

  // The icons-only strip has no search box or tabs, so it always shows the main list.
  const { text: term, scope, unknown } = useScoped(chats, compact ? "" : query);
  const q = term.toLowerCase();
  const tab = compact ? "all" : filter;
  // Messages are searched as you type, here. One letter would match nearly all of them.
  const searching = !!onOpenMessage && term.length >= 2;
  const inScope = (id: string) => !scope || scope.some((c) => c.id === id);
  const visible = chats.filter((c) => {
    // The chats an `in:` names are listed until there is something to find in them.
    if (scope) return !searching && inScope(c.id);
    // Searching covers everything, archived chats included.
    if (q) return matches(c, q);
    // Snoozed lists messages, not chats.
    if (tab === "blocked" || tab === "snoozed") return false;
    if (tab === "archived") return c.archived;
    // A message come back shows in the main list, even from an archived chat.
    const back = !!c.snoozes?.back.length;
    if (c.archived) return back && (tab === "all" || tab === "unread");
    if (tab.startsWith(NET)) return c.network === tab.slice(NET.length);
    return tab !== "unread" || c.loud || back || c.id === selected || c.id === beside;
  });
  const away = chats
    .flatMap((chat) => (chat.snoozes?.away ?? []).map((message) => ({ chat, message })))
    .sort((a, b) => a.message.until - b.message.until);
  const listingAway = tab === "snoozed" && !q && !scope;
  const open = [selected, beside].filter((id): id is string => chats.some((c) => c.id === id && !c.failed));
  // Opening a result mustn't rearrange the list under the pointer, so it goes on listing the same chats apart.
  const kept = held && open.includes(held.opened) && open.every((id) => id === held.opened || held.ids.includes(id));
  const local = searching
    ? (kept ? held.ids : open).filter(inScope).flatMap((id) => chats.find((c) => c.id === id) ?? [])
    : [];
  const localIds = local.map((c) => c.id);
  // The chats on screen get a list each, and are read first. The rest share one.
  const history = useHistorySearch(client, scope ?? chats, searching ? term : "", localIds, localIds, !!scope);
  const openResult = (chatId: string, eventId: string) => {
    sought.current = chatId;
    setCursor(null);
    setOpenHit(eventId);
    setHeld({ ids: localIds, opened: chatId });
    clearPicked();
    onOpenMessage!(chatId, eventId);
  };
  // Only what is listed, so an action never reaches a chat you can't see.
  const chosen = visible.filter((c) => picked.has(c.id));
  const picking = chosen.length > 0;
  const busy = status.startsWith("Updating");
  const target = menu?.id ? chats.find((c) => c.id === menu.id) : undefined;
  const menuChat = menu?.message ? undefined : target;
  // The snoozed message a menu is for, and whether it has come back.
  const returned = target?.snoozes?.back.find((m) => m.id === menu?.message);
  const menuMessage = returned ?? target?.snoozes?.away.find((m) => m.id === menu?.message);

  const clearPicked = () => setPicked(new Set());

  const changeQuery = (value: string) => {
    setQuery(value);
    setHeld(null);
    setCursor(null);
    // The search is over and nothing was picked from it.
    if (!value) onPeek?.(null);
  };

  const inChats = useInDropdown(client, box, query, changeQuery, chats);

  /** ↑ and ↓ move through what was found, showing each. Enter picks one, and Escape gives up. */
  const searchKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    // Chat names offered after `in:` take the keys first.
    inChats.boxProps.onKeyDown(e);
    if (e.defaultPrevented || !query.trim() || e.nativeEvent.isComposing || e.keyCode === 229) return;
    // With Shift or ⌘, the arrows are the text box's own.
    if (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step && e.key !== "Enter" && e.key !== "Escape") return;
    e.preventDefault();
    if (e.key === "Escape") {
      clearPicked();
      return changeQuery("");
    }
    // As they're listed, across every section.
    const rows = [...list.current!.querySelectorAll<HTMLElement>("[data-room]")];
    const at = rows.findIndex((row) => (row.dataset.hit ?? row.dataset.room) === cursor);
    if (step) {
      if (!rows.length) return;
      const from = at < 0 && step < 0 ? 0 : at;
      const row = rows[(from + step + rows.length) % rows.length]!;
      const { room, hit } = row.dataset;
      setCursor(hit ?? room!);
      setOpenHit(hit ?? null);
      setHeld({ ids: localIds, opened: room! });
      clearPicked();
      row.scrollIntoView?.({ block: "nearest" });
      onPeek?.({ chatId: room!, eventId: hit });
    } else if (!e.repeat) {
      // Before the arrows have been used, Enter takes the first.
      const row = rows[Math.max(at, 0)];
      if (!row) return;
      const { room, hit } = row.dataset;
      sought.current = room!;
      changeQuery("");
      clearPicked();
      if (hit) onOpenMessage!(room!, hit);
      else onSelect(room!);
    }
  };

  useLayoutEffect(() => {
    if (reveal) sought.current = reveal.id;
  }, [reveal]);

  // Waits for a search to be cleared, since the chat's place is in the whole list.
  useLayoutEffect(() => {
    if (!sought.current || q || scope) return;
    const view = list.current!.getBoundingClientRect();
    // A narrow window hides the list behind the chat. It scrolls once it's back.
    if (!view.height) return;
    const row = [...list.current!.querySelectorAll<HTMLElement>("[data-room]:not([data-hit])")].find(
      (button) => button.dataset.room === sought.current,
    )?.parentElement;
    sought.current = null;
    if (!row) return;
    const at = row.getBoundingClientRect();
    if (at.top < view.top || at.bottom > view.bottom) row.scrollIntoView?.({ block: "center" });
  });

  useEffect(() => sessionStorage.setItem(SEARCH, query), [query]);
  useEffect(() => localStorage.setItem(FILTER, filter), [filter]);

  useEffect(() => {
    if (!picking) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) clearPicked();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [picking]);

  // The action bar takes its room from the bottom of the list, maybe from under the row just picked.
  useLayoutEffect(() => {
    if (picking) lastPicked.current?.scrollIntoView?.({ block: "nearest" });
  }, [picking]);

  /** Click opens, Alt/⌥-click opens beside. Ctrl/⌘-click picks one chat, and Shift-click a whole range. */
  const click = (id: string, e: MouseEvent) => {
    const toggle = e.ctrlKey || e.metaKey;
    if (!toggle && !e.shiftKey) {
      setCursor(null);
      rangeStart.current = id;
      clearPicked();
      if (q || scope) sought.current = id;
      return e.altKey && onBeside ? onBeside(id) : onSelect(id);
    }
    lastPicked.current = e.currentTarget as HTMLElement;
    const ids = visible.map((c) => c.id);
    // The open chat is already highlighted, so a new selection builds on it, as in a file list.
    const open = selected && ids.includes(selected) ? selected : null;
    if (e.shiftKey) {
      const start = rangeStart.current && ids.includes(rangeStart.current) ? rangeStart.current : (open ?? id);
      const [first, last] = [ids.indexOf(start), ids.indexOf(id)].sort((a, b) => a - b);
      const range = ids.slice(first, last + 1);
      rangeStart.current = start;
      return setPicked(new Set(toggle ? [...picked, ...range] : range));
    }
    rangeStart.current = id;
    if (!picked.size) return setPicked(new Set(open ? [open, id] : [id]));
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
  };

  /** Returns false if it was called off. */
  const act = async (targets: Chat[], action: Action) => {
    // Trusting a new device switches its warning off, so it's shown first.
    if (action === "trust") {
      const question = trustQuestion(client, targets);
      if (question && !confirm(question)) return false;
    }
    if (action === "leave") {
      const what = targets.length === 1 ? `“${targets[0].name}”` : `${targets.length} chats`;
      if (!confirm(`Leave ${what}? You may not be able to rejoin, and the history will be removed for you.`)) return false;
      onClose(targets.map((c) => c.id));
    }
    let failed = 0;
    for (const [i, chat] of targets.entries()) {
      if (targets.length > 1) setStatus(`Updating ${i + 1} of ${targets.length}…`);
      try {
        await applyAction(client, chat, action);
      } catch (e) {
        console.error(e);
        failed++;
      }
    }
    setStatus(failed ? `${failed} update(s) failed. Try again in a moment.` : "");
    return true;
  };

  const actOnChosen = async (action: Action) => {
    if (await act(chosen, action)) clearPicked();
  };

  const attempt = async (work: () => Promise<unknown>) => {
    setStatus("");
    try {
      await work();
    } catch (e: any) {
      setStatus(e?.data?.error ?? e?.message ?? "That didn’t work. Try again in a moment.");
    }
  };

  const blockChat = (chat: Chat) =>
    attempt(async () => {
      const target = await blockTarget(client, chat.room);
      if (!target) return setStatus("To block someone in this group, use the block button on one of their messages.");
      const done = await confirmAndBlock(client, chat.room, target.userId, target.leave);
      if (done === "left") onClose([chat.id]);
    });

  const blocked = tab === "blocked" && !q && !scope ? client.getIgnoredUsers() : null;

  const rename = (chat: Chat) => {
    const name = prompt(`Your name for this chat (blank restores “${chat.originalName}”)`, chat.name);
    if (name === null) return;
    setNickname(client, chat.id, name === chat.originalName ? "" : name);
    onRenamed();
  };

  // What's unread in the archive, and how many messages are waiting to come back.
  const counts: Partial<Record<Filter, number>> = {
    archived: chats.filter((c) => c.archived && c.loud).length,
    snoozed: away.length,
  };
  const tabs: Filter[] = away.length ? [...TABS, "snoozed"] : [...TABS];
  const filterLabel = (f: Filter) => {
    if (f.startsWith(NET)) return f.slice(NET.length);
    return f[0].toUpperCase() + f.slice(1) + (counts[f] ? ` (${counts[f]})` : "");
  };
  // Whatever networks the listed chats name, so a new bridge gets a filter by itself.
  const bridges = [...new Set(chats.flatMap((c) => (c.network && !c.archived ? [c.network] : [])))]
    .sort((a, b) => a.localeCompare(b))
    .map((name): Filter => `${NET}${name}`);
  const filterItem = (f: Filter) => (
    <button key={f} role="menuitem" className="filter-item" onClick={() => setFilter(f)}>
      {filterLabel(f)}
    </button>
  );

  const bulkButtons = (role?: "menuitem") =>
    BULK.map((a) => (
      <button
        key={a}
        role={role}
        className={a === "leave" ? "danger" : undefined}
        disabled={busy || (a === "trust" && !chosen.some(canTrust))}
        onClick={() => void actOnChosen(a)}
      >
        {bulkLabel(a)}
      </button>
    ));

  /** Right-click for a row's menu, at the pointer. */
  const rowMenu = (e: MouseEvent<HTMLLIElement>, id: string, message?: string) => {
    e.preventDefault();
    const anchor = e.currentTarget.querySelector<HTMLElement>("button")!;
    setMenu({ id, message, anchor, point: { x: e.clientX, y: e.clientY } });
  };

  /** The ⋯ on a row, which opens its menu and closes it again. */
  const moreButton = (id: string, label: string, message?: string) => {
    const on = menu?.id === id && menu.message === message;
    return (
      <button
        className="more"
        title="Options"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={on}
        onClick={(e) => setMenu(on ? null : { id, message, anchor: e.currentTarget })}
      >
        <DotsThreeIcon size={20} weight="bold" aria-hidden="true" />
      </button>
    );
  };

  return (
    <>
      {!compact && (
        <div className="list-head">
          <div className="search-box">
            <input
              ref={box}
              type="search"
              placeholder={`Search (${searchHint()})`}
              aria-label="Search"
              value={query}
              onChange={(e) => {
                changeQuery(e.target.value);
                inChats.follow(e.target);
              }}
              {...inChats.boxProps}
              onKeyDown={searchKey}
            />
            {/* The browser's own X is tiny, and hides when the box isn't in use. */}
            {query && (
              <button
                className="search-clear"
                aria-label="Clear search"
                title="Clear search"
                onClick={() => {
                  changeQuery("");
                  box.current!.focus();
                }}
              >
                <XIcon size={16} aria-hidden="true" />
              </button>
            )}
            {inChats.list}
          </div>
          <div className="tabs">
            {[...tabs, ...(tabs.includes(filter) ? [] : [filter])].map((f) => (
              <button
                key={f}
                className={(filter === f ? "on" : "") + (tabs.includes(f) ? "" : " tucked")}
                title={tabs.includes(f) ? undefined : filterLabel(f)}
                onClick={() => setFilter(f)}
              >
                {filterLabel(f)}
              </button>
            ))}
            <button
              className="more-filters"
              title="More filters"
              aria-label="More filters"
              aria-haspopup="menu"
              aria-expanded={!!more}
              onClick={(e) => setMore(more ? null : e.currentTarget)}
            >
              <DotsThreeIcon size={20} weight="bold" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {blocked && (
        <ul className="chats blocked">
          {blocked.map((userId) => (
            <li key={userId}>
              <span className="name">{userId}</span>
              <button onClick={() => void attempt(() => unblock(client, userId))}>Unblock</button>
            </li>
          ))}
          {!blocked.length && <li className="empty muted">Nobody is blocked</li>}
        </ul>
      )}

      <ul ref={list} className="chats" hidden={!!blocked}>
        {searching && visible.length > 0 && <li className="section">Chats</li>}
        {visible.map((c) => (
          <Fragment key={c.id}>
          <li
            className={`${c.id === selected ? "on" : ""} ${c.id === beside ? "beside" : ""} ${tone(c)} ${picked.has(c.id) ? "picked" : ""} ${menu?.id === c.id && !menu.message ? "menu-open" : ""} ${cursor === c.id ? "cursor" : ""}`}
            onContextMenu={(e) => {
              // A Mac turns Control-click into a context menu instead of a click.
              if (e.ctrlKey) {
                e.preventDefault();
                return click(c.id, e);
              }
              rowMenu(e, c.id);
            }}
          >
            <button
              className="chat"
              data-room={c.id}
              title={compact ? fullName(c) : undefined}
              aria-current={c.id === selected || undefined}
              aria-pressed={picking ? picked.has(c.id) : undefined}
              onClick={(e) => click(c.id, e)}
              draggable={!!onDrag}
              onDragStart={(e) => {
                // The id stays here, so nothing dragged in from another page can name a chat.
                e.dataTransfer.setData(CHAT_DRAG, "");
                e.dataTransfer.effectAllowed = "move";
                onDrag?.(c.id);
              }}
              onDragEnd={() => onDrag?.(null)}
            >
              <span className="face">
                <Avatar client={client} mxc={roomAvatar(c.room)} name={c.name} />
                {picked.has(c.id) && (
                  <span className="check">
                    <CheckIcon size={10} weight="bold" aria-hidden="true" />
                  </span>
                )}
                {compact && c.unread && (
                  <span className={`badge ${badgeTone(c)}`} aria-hidden="true">
                    {c.loud && (c.count > 99 ? "99+" : c.count || "")}
                  </span>
                )}
              </span>
              <ChatText chat={c} className={compact ? "sr-only" : "chat-text"} />
            </button>
            {!compact && moreButton(c.id, `Options for ${c.name}`)}
          </li>
          {!q &&
            !scope &&
            c.snoozes?.back.map((m) => (
              <li
                key={m.id}
                className={`reminder ${viewing === m.id ? "on" : ""} ${menu?.message === m.id ? "menu-open" : ""}`}
                onContextMenu={(e) => rowMenu(e, c.id, m.id)}
              >
                <button
                  className="reminder-open"
                  title={compact ? `${c.name} · ${m.sender}: ${m.text}` : "Back from snooze"}
                  aria-current={viewing === m.id || undefined}
                  onClick={() => {
                    clearPicked();
                    onOpenReminder?.(c.id, m.id);
                  }}
                >
                  <ClockIcon size={14} weight="bold" aria-hidden="true" />
                  <span className={compact ? "sr-only" : "preview"}>
                    <span className="sr-only">Back from snooze. </span>
                    {m.sender && `${m.sender}: `}
                    {m.text}
                  </span>
                </button>
                {!compact && moreButton(c.id, `Options for the message from ${m.sender || c.name}`, m.id)}
              </li>
            ))}
          </Fragment>
        ))}
        {listingAway &&
          !compact &&
          away.map(({ chat: c, message: m }) => (
            <li
              key={m.id}
              className={`away ${menu?.message === m.id ? "menu-open" : ""}`}
              onContextMenu={(e) => rowMenu(e, c.id, m.id)}
            >
              <button className="chat" onClick={() => onOpenMessage?.(c.id, m.id)}>
                <span className="face">
                  <Avatar client={client} mxc={roomAvatar(c.room)} name={c.name} />
                </span>
                <span className="chat-text">
                  <span className="row">
                    <span className="name">
                      <ChatName chat={c} />
                    </span>
                    <span className="time snoozed-until" title={`Snoozed until ${snoozeWhen(m.until)}`}>
                      <ClockIcon className="inline" size={12} aria-hidden="true" />
                      <span className="sr-only">Snoozed until </span> {snoozeWhen(m.until)}
                    </span>
                  </span>
                  <span className="row">
                    <span className="preview">
                      {m.sender && `${m.sender}: `}
                      {m.text}
                    </span>
                  </span>
                </span>
              </button>
              {moreButton(c.id, `Options for the message from ${m.sender || c.name}`, m.id)}
            </li>
          ))}
        {!visible.length && !(listingAway && away.length) && !compact && !searching && !scope && (
          <li className="empty muted">{q ? "No chats match" : listingAway ? "No snoozed messages" : "Nothing here"}</li>
        )}
        {unknown.map((note) => (
          <li key={note} className="empty muted">
            {note}
          </li>
        ))}
        {!!scope?.length && !searching && <li className="search-state muted small">{typeToSearch(scope)}</li>}
        {local.map((c) => (
          <ChatMatches
            key={c.id}
            client={client}
            chat={c}
            term={term}
            first={local.length > 1 ? 4 : 8}
            error={history.errors.get(c.id)}
            open={openHit}
            cursor={cursor}
            onOpen={(line) => openResult(c.id, line.eventId)}
            onRetry={history.retry}
          />
        ))}
        {history.count > 0 && (
          <MessageResults
            client={client}
            search={history}
            title={local.length ? "Messages in other chats" : "Messages"}
            open={openHit}
            cursor={cursor}
            onOpen={openResult}
          />
        )}
      </ul>

      {/* Below the list, so selecting a chat never shifts the rows under the pointer. */}
      {(status || picking) && (
        <div className="list-foot">
          {status &&
            (compact ? (
              <span role="status" title={status}>
                {busy ? (
                  <CircleNotchIcon className="spin" size={18} aria-hidden="true" />
                ) : (
                  <WarningIcon className="shield" size={18} weight="fill" aria-hidden="true" />
                )}
                <span className="sr-only">{status}</span>
              </span>
            ) : (
              <div className="muted small" role="status">
                {status}
              </div>
            ))}
          {picking &&
            (compact ? (
              <button
                title={`Actions for ${chosen.length} selected`}
                aria-label={`Actions for ${chosen.length} selected`}
                aria-haspopup="menu"
                aria-expanded={menu?.id === null}
                onClick={(e) => setMenu(menu ? null : { id: null, anchor: e.currentTarget })}
              >
                {chosen.length} <DotsThreeIcon className="inline" size={16} weight="bold" aria-hidden="true" />
              </button>
            ) : (
              <>
                <div className="bulk-head">
                  <strong>{chosen.length} selected</strong>
                  <button className="link push" onClick={() => setPicked(new Set(visible.map((c) => c.id)))}>
                    Select all ({visible.length})
                  </button>
                  <button className="link" onClick={clearPicked}>
                    Clear
                  </button>
                </div>
                <div className="bulk" role="group" aria-label="Actions for selected chats">
                  {bulkButtons()}
                </div>
              </>
            ))}
        </div>
      )}

      {more && !compact && (
        <Dropdown anchor={more} label="More filters" onClose={() => setMore(null)}>
          {bridges.map(filterItem)}
          {bridges.length > 0 && <hr />}
          {TUCKED.filter((f) => !tabs.includes(f)).map(filterItem)}
        </Dropdown>
      )}

      {menu?.snooze && onSnooze && target && menuMessage && (
        <SnoozeMenu
          anchor={menu.anchor}
          point={menu.point}
          onPick={(until) => onSnooze(target, menuMessage.id, until)}
          onClose={() => setMenu(null)}
        />
      )}

      {menu && !menu.snooze && target && menuMessage && (
        <Dropdown
          key={menuMessage.id}
          anchor={menu.anchor}
          point={menu.point}
          label="Options for the snoozed message"
          onClose={() => setMenu(null)}
        >
          {onSnooze && (
            <button role="menuitem" data-stay onClick={() => setMenu({ ...menu, snooze: true })}>
              {returned ? "Snooze again…" : "Change snooze time…"}
            </button>
          )}
          {returned ? (
            <button role="menuitem" onClick={() => void attempt(() => dismissSnooze(client, target.room, returned.id))}>
              Remove reminder
            </button>
          ) : (
            onSnooze && (
              <button role="menuitem" onClick={() => onSnooze(target, menuMessage.id, null)}>
                Unsnooze
              </button>
            )
          )}
        </Dropdown>
      )}

      {menu && menuChat && (
        <Dropdown
          key={menuChat.id}
          anchor={menu.anchor}
          point={menu.point}
          label={`Options for ${menuChat.name}`}
          onClose={() => setMenu(null)}
        >
          {(menuChat.id === selected || menuChat.id === beside) && (
            <button role="menuitem" onClick={() => onClose([menuChat.id])}>
              Close
            </button>
          )}
          {onBeside && selected && menuChat.id !== selected && menuChat.id !== beside && (
            <button role="menuitem" onClick={() => onBeside(menuChat.id)}>
              Open beside <span className="key">{BESIDE_KEY}</span>
            </button>
          )}
          <button role="menuitem" onClick={() => void act([menuChat], menuChat.pinned ? "unpin" : "pin")}>
            {menuChat.pinned ? "Unpin" : "Pin to top"}
          </button>
          <button role="menuitem" onClick={() => void act([menuChat], menuChat.unread ? "read" : "unread")}>
            {menuChat.unread ? "Mark read" : "Mark unread"}
          </button>
          <button role="menuitem" onClick={() => void act([menuChat], menuChat.muted ? "unmute" : "mute")}>
            {menuChat.muted ? "Unmute" : "Mute"}
          </button>
          <button role="menuitem" onClick={() => void act([menuChat], menuChat.archived ? "unarchive" : "archive")}>
            {menuChat.archived ? "Unarchive" : "Archive"}
          </button>
          <button role="menuitem" onClick={() => rename(menuChat)}>
            Rename
          </button>
          {canTrust(menuChat) && (
            <button role="menuitem" onClick={() => void attempt(() => acceptChat(client, menuChat))}>
              Mark trusted
            </button>
          )}
          <hr />
          <button role="menuitem" className="danger" onClick={() => void blockChat(menuChat)}>
            Block…
          </button>
          <button role="menuitem" className="danger" onClick={() => void act([menuChat], "leave")}>
            Leave
          </button>
        </Dropdown>
      )}

      {menu && menu.id === null && picking && (
        <Dropdown key="selection" anchor={menu.anchor} label="Actions for selected chats" onClose={() => setMenu(null)}>
          {bulkButtons("menuitem")}
          <hr />
          <button role="menuitem" onClick={clearPicked}>
            Clear selection
          </button>
        </Dropdown>
      )}
    </>
  );
}
