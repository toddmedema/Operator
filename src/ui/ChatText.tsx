import { BellSlashIcon } from "@phosphor-icons/react/BellSlash";
import { PushPinIcon } from "@phosphor-icons/react/PushPin";
import type { Chat } from "../chats";
import { Mark } from "./Mark";

function when(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (d.toDateString() === new Date().toDateString()) {
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: sameYear ? undefined : "2-digit" });
}

/** A chat's name, time, latest message and marks, as the list and the search both show them. */
export function ChatText({ chat: c, className = "chat-text" }: { chat: Chat; className?: string }) {
  return (
    <span className={className}>
      <span className="row">
        <span className="name">
          {c.pinned && (
            <Mark className="pinned" label="Pinned">
              <PushPinIcon size={12} weight="fill" />
            </Mark>
          )}
          {c.name}
        </span>
        <span className="time">{when(c.ts)}</span>
      </span>
      <span className="row">
        {c.isNew && (
          <Mark className="new-chip" label="New contact: you haven't replied yet">
            New
          </Mark>
        )}
        <span className="preview">{c.preview}</span>
        {c.muted && (
          <Mark className="muted" label="Muted">
            <BellSlashIcon size={14} weight="fill" />
          </Mark>
        )}
        {c.network && (
          // A stranger's room can claim any network. The New chip flags those, and hovering says why.
          <span className="net" title={c.isNew ? "Unverified network label supplied by the room" : undefined}>
            {c.network}
          </span>
        )}
        {c.unread && <span className={`badge ${c.highlight ? "hl" : ""}`}>{c.count || ""}</span>}
      </span>
    </span>
  );
}
