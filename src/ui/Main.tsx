import { useEffect, useMemo, useState } from "react";
import { SyncState, type MatrixClient } from "matrix-js-sdk";
import { buildChats } from "../chats";
import { logout } from "../matrix";
import { useClientVersion } from "./hooks";
import { ChatList } from "./ChatList";
import { ErrorBoundary } from "./ErrorBoundary";
import { Logo } from "./Logo";
import { RoomView } from "./RoomView";
import { Panes } from "./sidebar";
import { Verification } from "./Verification";

export function Main({ client }: { client: MatrixClient }) {
  const version = useClientVersion(client);
  const [nickVersion, setNickVersion] = useState(0);
  const chats = useMemo(() => buildChats(client), [client, version, nickVersion]);
  // undefined until a chat is opened or closed, so the top one only opens by itself on landing.
  const [selected, setSelected] = useState<string | null>();
  const chat = chats.find((c) => c.id === selected);
  const live = client.getSyncState() === SyncState.Syncing;
  useEffect(() => {
    // The sync cache renders first and may be out of date, so wait for the server.
    if (selected === undefined && live) setSelected(chats.find((c) => !c.archived && !c.failed)?.id ?? null);
  }, [live, chats]);
  const unread = chats.filter((c) => c.unread && !c.muted && !c.archived).length;

  useEffect(() => {
    document.title = unread ? `(${unread}) The Matrix` : "The Matrix";
  }, [unread]);

  const offline = client.getSyncState() === SyncState.Error || client.getSyncState() === SyncState.Reconnecting;

  return (
    <div className={`app ${chat ? "has-chat" : ""}`}>
      <Verification client={client} />
      {offline && <div className="banner warn">Connection lost. Retrying…</div>}
      <Panes
        sidebar={(compact) => (
          <>
            <ChatList
              client={client}
              chats={chats}
              selected={selected ?? null}
              onSelect={setSelected}
              onRenamed={() => setNickVersion((v) => v + 1)}
              compact={compact}
            />
            {!compact && (
              <footer>
                <span title={client.getDeviceId() ?? ""}>{client.getUserId()}</span>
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
        {chat && !chat.failed ? (
          <ErrorBoundary key={chat.id} fallback={<div className="center muted">This chat couldn’t be displayed.</div>}>
            <RoomView client={client} chat={chat} version={version} onBack={() => setSelected(null)} />
          </ErrorBoundary>
        ) : (
          <div className="center muted">
            {!chat && <Logo />}
            {chat?.failed ?? "Select a chat"}
          </div>
        )}
      </Panes>
    </div>
  );
}
