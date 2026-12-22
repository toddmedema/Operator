import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { CheckIcon } from "@phosphor-icons/react/Check";
import { CircleNotchIcon } from "@phosphor-icons/react/CircleNotch";
import { DotsThreeIcon } from "@phosphor-icons/react/DotsThree";
import { WarningIcon } from "@phosphor-icons/react/Warning";
import { XIcon } from "@phosphor-icons/react/X";
import { blockTarget, confirmAndBlock, markKnown, unblock } from "../contacts";
import { CHAT_DRAG } from "../split";
import { applyAction, matches, setNickname, type Action, type Chat } from "../chats";
import { isMac, searchHint } from "../keys";
import { Avatar, roomAvatar } from "./Avatar";
import { ChatMatches, useTranscripts } from "./ChatMatches";
import { ChatText } from "./ChatText";
import { Dropdown } from "./Dropdown";
import { MessageResults, useMessageSearch } from "./Search";

const FILTERS = ["all", "unread", "archived", "blocked"] as const;
type Filter = (typeof FILTERS)[number];

// The tab is a way of working, so it's remembered. A search is only for this tab of the browser.
const FILTER = "tm-list-filter";
const SEARCH = "tm-list-search";

const BULK = ["read", "pin", "unpin", "mute", "unmute", "archive", "unarchive", "leave"] as const;

const BESIDE_KEY = isMac() ? "⌥ click" : "Alt click";

const bulkLabel = (a: Action) => (a === "read" ? "Mark read" : a[0].toUpperCase() + a.slice(1));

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
  /** These chats are going away, so take them off the screen. */
  onClose: (ids: string[]) => void;
  /** A row is being dragged toward the chats, or no longer is. */
  onDrag?: (id: string | null) => void;
  onRenamed: () => void;
  /** Shows a message found by searching. Left out, only chats are searched. */
  onOpenMessage?: (chatId: string, eventId: string) => void;
  /** Only the avatars, for a sidebar dragged to its narrowest. */
  compact?: boolean;
}

export function ChatList(props: Props) {
  const { client, chats, selected, beside, onSelect, onBeside, onClose, onDrag, onRenamed, onOpenMessage, compact = false } =
    props;
  const [query, setQuery] = useState(() => sessionStorage.getItem(SEARCH) ?? "");
  const [filter, setFilter] = useState<Filter>(() => FILTERS.find((f) => f === localStorage.getItem(FILTER)) ?? "all");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // Which chat's menu is open. A null id is the menu for the selection. A right-click also gives the pointer.
  const [menu, setMenu] = useState<{ id: string | null; anchor: HTMLElement; point?: { x: number; y: number } } | null>(null);
  const [status, setStatus] = useState("");
  const rangeStart = useRef<string | null>(null);
  const lastPicked = useRef<HTMLElement | null>(null);
  const messages = useMessageSearch(client, chats);
  const [openHit, setOpenHit] = useState<string | null>(null);
  const [held, setHeld] = useState<{ ids: string[]; opened: string } | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const box = useRef<HTMLInputElement>(null);

  // The icons-only strip has no search box or tabs, so it always shows the main list.
  const q = compact ? "" : query.trim().toLowerCase();
  const tab = compact ? "all" : filter;
  const visible = chats.filter((c) => {
    // Searching covers everything, archived chats included.
    if (q) return matches(c, q);
    if (tab === "blocked") return false;
    if (tab === "archived") return c.archived;
    if (c.archived) return false;
    return tab !== "unread" || c.unread || c.id === selected || c.id === beside;
  });
  const term = compact ? "" : query.trim();
  const searchable = !!onOpenMessage && !!term;
  // The messages of the chats on screen are searched here, as you type. One letter would match nearly all of them.
  const open = [selected, beside].filter((id): id is string => chats.some((c) => c.id === id && !c.failed));
  // Opening a result mustn't rearrange the list under the pointer, so it goes on searching the same chats.
  const kept = held && open.includes(held.opened) && open.every((id) => id === held.opened || held.ids.includes(id));
  const local =
    searchable && term.length >= 2
      ? (kept ? held.ids : open).flatMap((id) => chats.find((c) => c.id === id) ?? [])
      : [];
  const localIds = local.map((c) => c.id);
  const transcripts = useTranscripts(client, local.map((c) => c.room), local.length > 0);
  // Other chats are searched on the homeserver, so only when asked: until then nothing typed leaves here.
  const results =
    searchable && messages.search?.term === term && messages.search.skipped.every((id) => localIds.includes(id))
      ? messages.search
      : null;
  const elsewhere = chats.some((c) => !c.failed && !localIds.includes(c.id));
  const searchMessages = () => {
    messages.run(term, localIds);
    if (list.current && !local.length) list.current.scrollTop = 0;
  };
  const openResult = (chatId: string, eventId: string) => {
    setOpenHit(eventId);
    setHeld({ ids: localIds, opened: chatId });
    clearPicked();
    onOpenMessage!(chatId, eventId);
  };
  // Only what is listed, so an action never reaches a chat you can't see.
  const chosen = visible.filter((c) => picked.has(c.id));
  const picking = chosen.length > 0;
  const busy = status.startsWith("Updating");
  const menuChat = menu?.id ? chats.find((c) => c.id === menu.id) : undefined;

  const clearPicked = () => setPicked(new Set());

  const changeQuery = (value: string) => {
    setQuery(value);
    setHeld(null);
    if (value.trim() !== messages.search?.term) messages.clear();
  };

  useEffect(() => sessionStorage.setItem(SEARCH, query), [query]);
  useEffect(() => localStorage.setItem(FILTER, filter), [filter]);

  // The server's results come in under this chat's own, so bring them into view.
  useLayoutEffect(() => {
    if (local.length && results) list.current?.querySelector(".elsewhere")?.scrollIntoView?.({ block: "start" });
  }, [!!results, !!results?.hits.length]);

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
      rangeStart.current = id;
      clearPicked();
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

  const blocked = tab === "blocked" && !q ? client.getIgnoredUsers() : null;

  const rename = (chat: Chat) => {
    const name = prompt(`Your name for this chat (blank restores “${chat.originalName}”)`, chat.name);
    if (name === null) return;
    setNickname(client, chat.id, name === chat.originalName ? "" : name);
    onRenamed();
  };

  const archivedUnread = chats.filter((c) => c.archived && c.unread).length;

  const bulkButtons = (role?: "menuitem") =>
    BULK.map((a) => (
      <button
        key={a}
        role={role}
        className={a === "leave" ? "danger" : undefined}
        disabled={busy}
        onClick={() => void actOnChosen(a)}
      >
        {bulkLabel(a)}
      </button>
    ));

  /** Matches from the chats the homeserver searches, or the button that asks it to. */
  const server = (
    <>
      {searchable && !results && elsewhere && (
        <li className="search-ask">
          <button onClick={searchMessages}>
            {local.length ? "Search other chats" : "Search messages"} for “{term}”
            <span className="muted small">
              Or press Enter. Your homeserver {local.length ? "searches, and can’t read encrypted messages" : "does the search"}.
            </span>
          </button>
        </li>
      )}
      {results && (
        <MessageResults
          client={client}
          chats={chats}
          search={results}
          hide={localIds}
          open={openHit}
          onMore={messages.more}
          onOpen={(hit) => openResult(hit.roomId, hit.eventId)}
        />
      )}
    </>
  );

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
              onChange={(e) => changeQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing && searchable && elsewhere) searchMessages();
              }}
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
          </div>
          <div className="tabs">
            {FILTERS.map((f) => (
              <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
                {f[0].toUpperCase() + f.slice(1)}
                {f === "archived" && archivedUnread > 0 && ` (${archivedUnread})`}
              </button>
            ))}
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

      <ul className="chats" hidden={!!blocked} ref={list}>
        {!local.length && server}
        {(results || local.length > 0) && visible.length > 0 && <li className="section">Chats</li>}
        {visible.map((c) => (
          <li
            key={c.id}
            className={`${c.id === selected ? "on" : ""} ${c.id === beside ? "beside" : ""} ${c.unread ? "unread" : ""} ${picked.has(c.id) ? "picked" : ""} ${menu?.id === c.id ? "menu-open" : ""}`}
            onContextMenu={(e) => {
              e.preventDefault();
              // A Mac turns Control-click into a context menu instead of a click.
              if (e.ctrlKey) return click(c.id, e);
              const row = e.currentTarget.querySelector<HTMLElement>(".chat")!;
              setMenu({ id: c.id, anchor: row, point: { x: e.clientX, y: e.clientY } });
            }}
          >
            <button
              className="chat"
              title={compact ? c.name : undefined}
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
                  <span className={`badge ${c.highlight ? "hl" : ""}`} aria-hidden="true">
                    {c.count > 99 ? "99+" : c.count || ""}
                  </span>
                )}
              </span>
              <ChatText chat={c} className={compact ? "sr-only" : "chat-text"} />
            </button>
            {!compact && (
              <button
                className="more"
                title="Options"
                aria-label={`Options for ${c.name}`}
                aria-haspopup="menu"
                aria-expanded={menu?.id === c.id}
                onClick={(e) => setMenu(menu?.id === c.id ? null : { id: c.id, anchor: e.currentTarget })}
              >
                <DotsThreeIcon size={20} weight="bold" aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
        {!visible.length && !compact && !results && !local.length && (
          <li className="empty muted">{searchable ? "No chats match" : "Nothing here"}</li>
        )}
        {local.map((c) => (
          <ChatMatches
            key={c.id}
            client={client}
            chat={c}
            term={term}
            first={local.length > 1 ? 4 : 8}
            error={transcripts.errors[c.id]}
            open={openHit}
            onOpen={(line) => openResult(c.id, line.eventId)}
            onRetry={transcripts.retry}
          />
        ))}
        {local.length > 0 && server}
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

      {menu && menuChat && (
        <Dropdown
          key={menuChat.id}
          anchor={menu.anchor}
          point={menu.point}
          label={`Options for ${menuChat.name}`}
          onClose={() => setMenu(null)}
        >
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
          {menuChat.isNew && !menuChat.failed && (
            <button role="menuitem" onClick={() => void attempt(() => markKnown(client, menuChat.room))}>
              Mark as known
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
