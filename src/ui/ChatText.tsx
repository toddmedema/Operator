import { BellSlashIcon } from "@phosphor-icons/react/BellSlash";
import { PushPinIcon } from "@phosphor-icons/react/PushPin";
import { badgeTone, when, type Chat } from "../chats";
import { Mark } from "./Mark";

/** A chat's name, then in grey the server it's a channel of. */
export function ChatName({ chat }: { chat: Chat }) {
  return (
    <>
      {chat.name}
      {chat.server && <span className="server"> ({chat.server})</span>}
    </>
  );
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
          <ChatName chat={c} />
        </span>
        <span className="time">{when(c.ts)}</span>
      </span>
      <span className="row">
        {c.isNew && (
          <Mark className="new-chip" label="New contact: you haven't replied yet">
            New
          </Mark>
        )}
        {!c.isNew && c.newDevices.length > 0 && (
          <Mark className="new-chip" label="New device: another account's device encrypts messages here">
            New device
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
        {c.unread && <span className={`badge ${badgeTone(c)}`}>{c.loud && (c.count || "")}</span>}
      </span>
    </span>
  );
}
