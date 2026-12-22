import { useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { BellSlashIcon } from "@phosphor-icons/react/BellSlash";
import { DotsThreeIcon } from "@phosphor-icons/react/DotsThree";
import { PushPinIcon } from "@phosphor-icons/react/PushPin";
import { blockTarget, confirmAndBlock, markKnown, unblock } from "../contacts";
import { applyAction, setNickname, type Action, type Chat } from "../chats";
import { Avatar, roomAvatar } from "./Avatar";
import { Mark } from "./Mark";
import { NewMark } from "./NewMark";

type Filter = "all" | "unread" | "archived" | "blocked";

function when(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (d.toDateString() === new Date().toDateString()) {
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: sameYear ? undefined : "2-digit" });
}

interface Props {
  client: MatrixClient;
  chats: Chat[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  onRenamed: () => void;
}

export function ChatList({ client, chats, selected, onSelect, onRenamed }: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<string | null>(null);
  const [status, setStatus] = useState("");

  const q = query.trim().toLowerCase();
  const visible = chats.filter((c) => {
    if (q) {
      // Searching covers everything, archived chats included.
      return [c.name, c.originalName, c.network ?? "", c.preview].some((s) => s.toLowerCase().includes(q));
    }
    if (filter === "blocked") return false;
    if (filter === "archived") return c.archived;
    if (c.archived) return false;
    return filter !== "unread" || c.unread || c.id === selected;
  });
  const chosen = chats.filter((c) => picked.has(c.id));

  const act = async (targets: Chat[], action: Action) => {
    setMenu(null);
    if (action === "leave") {
      const what = targets.length === 1 ? `“${targets[0].name}”` : `${targets.length} chats`;
      if (!confirm(`Leave ${what}? You may not be able to rejoin, and the history will be removed for you.`)) return;
      if (targets.some((c) => c.id === selected)) onSelect(null);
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
    setPicked(new Set());
  };

  const attempt = async (work: () => Promise<unknown>) => {
    setMenu(null);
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
      if (done === "left" && chat.id === selected) onSelect(null);
    });

  const blocked = filter === "blocked" && !q ? client.getIgnoredUsers() : null;

  const rename = (chat: Chat) => {
    setMenu(null);
    const name = prompt(`Your name for this chat (blank restores “${chat.originalName}”)`, chat.name);
    if (name === null) return;
    setNickname(client, chat.id, name === chat.originalName ? "" : name);
    onRenamed();
  };

  const toggle = (id: string) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
  };

  const archivedUnread = chats.filter((c) => c.archived && c.unread).length;

  return (
    <>
      <div className="list-head">
        <input
          type="search"
          placeholder="Search people and chats"
          aria-label="Search people and chats"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="tabs">
          {(["all", "unread", "archived", "blocked"] as const).map((f) => (
            <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
              {f[0].toUpperCase() + f.slice(1)}
              {f === "archived" && archivedUnread > 0 && ` (${archivedUnread})`}
            </button>
          ))}
          <button
            className={`push ${picking ? "on" : ""}`}
            onClick={() => {
              setPicking(!picking);
              setPicked(new Set());
            }}
          >
            {picking ? "Done" : "Select"}
          </button>
        </div>
        {picking && (
          <div className="bulk">
            <button onClick={() => setPicked(new Set(visible.map((c) => c.id)))}>All ({visible.length})</button>
            {(["read", "pin", "unpin", "mute", "unmute", "archive", "unarchive", "leave"] as const).map((a) => (
              <button key={a} disabled={!chosen.length || !!status.startsWith("Updating")} onClick={() => act(chosen, a)}>
                {a === "read" ? "Mark read" : a[0].toUpperCase() + a.slice(1)}
              </button>
            ))}
          </div>
        )}
        {status && <div className="muted small">{status}</div>}
      </div>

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

      <ul className="chats" hidden={!!blocked}>
        {visible.map((c) => (
          <li key={c.id} className={`${c.id === selected ? "on" : ""} ${c.unread ? "unread" : ""}`}>
            {picking && (
              <input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c.id)} aria-label={c.name} />
            )}
            <button className="chat" onClick={() => (picking ? toggle(c.id) : onSelect(c.id))}>
              <Avatar client={client} mxc={roomAvatar(c.room)} name={c.name} />
              <span className="chat-text">
                <span className="row">
                  <span className="name">
                    {c.pinned && (
                      <Mark className="pinned" label="Pinned">
                        <PushPinIcon size={12} weight="fill" />
                      </Mark>
                    )}
                    {c.name}
                  </span>
                  {c.isNew && <NewMark />}
                  <span className="time">{when(c.ts)}</span>
                </span>
                <span className="row">
                  <span className="preview">{c.preview}</span>
                  {c.muted && (
                    <Mark className="muted" label="Muted">
                      <BellSlashIcon size={14} weight="fill" />
                    </Mark>
                  )}
                  {c.network && <span className="net">{c.network}</span>}
                  {c.unread && <span className={`badge ${c.highlight ? "hl" : ""}`}>{c.count || ""}</span>}
                </span>
              </span>
            </button>
            <button
              className="more"
              title="Options"
              aria-label={`Options for ${c.name}`}
              aria-expanded={menu === c.id}
              onClick={() => setMenu(menu === c.id ? null : c.id)}
            >
              <DotsThreeIcon size={20} weight="bold" aria-hidden="true" />
            </button>
            {menu === c.id && (
              <div className="menu">
                <button onClick={() => act([c], c.pinned ? "unpin" : "pin")}>{c.pinned ? "Unpin" : "Pin to top"}</button>
                <button onClick={() => act([c], c.unread ? "read" : "unread")}>
                  {c.unread ? "Mark read" : "Mark unread"}
                </button>
                <button onClick={() => act([c], c.muted ? "unmute" : "mute")}>{c.muted ? "Unmute" : "Mute"}</button>
                <button onClick={() => act([c], c.archived ? "unarchive" : "archive")}>
                  {c.archived ? "Unarchive" : "Archive"}
                </button>
                <button onClick={() => rename(c)}>Rename</button>
                {c.isNew && !c.failed && (
                  <button onClick={() => void attempt(() => markKnown(client, c.room))}>Mark as known</button>
                )}
                <button className="danger" onClick={() => void blockChat(c)}>
                  Block…
                </button>
                <button className="danger" onClick={() => act([c], "leave")}>
                  Leave
                </button>
              </div>
            )}
          </li>
        ))}
        {!visible.length && <li className="empty muted">Nothing here</li>}
      </ul>
    </>
  );
}
