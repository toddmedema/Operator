import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MatrixClient, MatrixEvent, Room } from "matrix-js-sdk";
import { isDisplayable } from "../chats";
import { loadAround, loadMore, type Past } from "../history";
import type { NewDevice } from "../senders";
import { isMine, myIds } from "../own";
import { usePictures } from "./Attachments";
import { Message } from "./Message";
import { Rows } from "./Rows";
import { useTapbacks } from "./useTapbacks";

interface Props {
  client: MatrixClient;
  room: Room;
  /** The message to show, among those around it. */
  eventId: string;
  onReply: (event: MatrixEvent) => void;
  onError: (message: string) => void;
  onBlock: (userId?: string) => void;
  onLatest: () => void;
  /** Devices the chat's bar already points out, as for the latest messages. */
  covered?: NewDevice[];
  /** By message ID, when each snoozed one comes back. */
  snoozed?: Map<string, number>;
  /** The messages that have come back from that. */
  returned?: Set<string>;
  /** How to snooze a message, if that's offered. */
  onSnooze?: (event: MatrixEvent) => (until: number | null) => void;
}

const reason = (e: any): string => e?.data?.error ?? e?.message ?? "Try again in a moment.";

/** An earlier part of a chat, in place of its latest messages. Nothing in it is marked as read. */
export function History(props: Props) {
  const { client, room, eventId, onReply, onError, onBlock, onLatest, covered, snoozed, returned, onSnooze } = props;
  const [past, setPast] = useState<Past>();
  const [failed, setFailed] = useState("");
  const [loading, setLoading] = useState<"b" | "f" | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const found = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const alive = useRef(true);
  const anchor = useRef<number | null>(null);
  // Until you touch it, the message you came for stays in the middle as pictures around it load.
  const touched = useRef(false);
  const touch = () => (touched.current = true);

  const open = () => {
    setFailed("");
    loadAround(client, room, eventId).then(
      (next) => alive.current && setPast(next),
      (e) => alive.current && setFailed(reason(e)),
    );
  };
  useEffect(() => {
    alive.current = true;
    open();
    return () => {
      alive.current = false;
    };
  }, []);

  const center = () => {
    const el = scroller.current;
    const message = found.current;
    if (!el || !message || touched.current) return;
    const offset = message.getBoundingClientRect().top - el.getBoundingClientRect().top;
    el.scrollTop += offset - (el.clientHeight - message.offsetHeight) / 2;
  };

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && anchor.current !== null && !loading) {
      el.scrollTop = el.scrollHeight - anchor.current;
      anchor.current = null;
    } else center();
  }, [past, loading]);

  const more = async (dir: "b" | "f") => {
    const el = scroller.current;
    if (!past || busy.current || !(dir === "b" ? past.older : past.newer)) return;
    busy.current = true;
    touch();
    setLoading(dir);
    // Older messages arrive above, so hold the distance to the bottom.
    if (dir === "b" && el) anchor.current = el.scrollHeight - el.scrollTop;
    try {
      const next = await loadMore(client, room, past, dir);
      if (alive.current) setPast(next);
    } catch (e) {
      onError(reason(e));
    } finally {
      busy.current = false;
      if (alive.current) setLoading(null);
    }
  };

  const events = past?.events.filter((e) => isDisplayable(e) && !client.isUserIgnored(e.getSender()!)) ?? [];
  const pictures = usePictures(client, events);
  // The message you came for stays one, even if it's a reaction sent as a text.
  const { shown, reactions: texted } = useTapbacks(
    client,
    room,
    events,
    covered,
    (e) => e.getId() === eventId || !!snoozed?.has(e.getId()!) || !!returned?.has(e.getId()!),
  );
  const find = (id: string) => past?.events.find((e) => e.getId() === id) ?? room.findEventById(id);
  const edge = (dir: "b" | "f", label: string) =>
    (dir === "b" ? past?.older : past?.newer) && (
      <button className="link older" onClick={() => void more(dir)} disabled={!!loading}>
        {loading === dir ? "Loading…" : label}
      </button>
    );

  return (
    <>
      <div
        className="timeline"
        ref={scroller}
        onWheel={touch}
        onTouchStart={touch}
        onPointerDown={touch}
        onKeyDown={touch}
        onLoadCapture={center}
        onScroll={(e) => {
          if (!touched.current) return;
          const el = e.currentTarget;
          if (el.scrollTop < 100) void more("b");
          else if (el.scrollHeight - el.scrollTop - el.clientHeight < 100) void more("f");
        }}
      >
        {!past &&
          (failed ? (
            <div className="center muted">
              Couldn’t load that message: {failed}
              <button onClick={open}>Try again</button>
            </div>
          ) : (
            <div className="center muted" role="status">
              Loading…
            </div>
          ))}
        {edge("b", "Load older messages")}
        <Rows events={shown} mine={(event) => isMine(room, event, myIds(client))} found={{ id: eventId, ref: found }}>
          {(event, grouped) => (
            <Message
              client={client}
              room={room}
              event={event}
              grouped={grouped}
              past
              texted={texted.get(event.getId()!)}
              covered={covered}
              find={find}
              onReply={() => onReply(event)}
              onEdit={() => {}}
              onError={onError}
              onBlock={() => onBlock(event.getSender())}
              onOpenPicture={pictures.opener(event)}
              snoozed={snoozed?.get(event.getId()!)}
              back={returned?.has(event.getId()!)}
              onSnooze={onSnooze?.(event)}
            />
          )}
        </Rows>
        {edge("f", "Load newer messages")}
      </div>
      <div className="past">
        <span>You’re viewing earlier messages</span>
        <button onClick={onLatest}>Jump to latest</button>
      </div>
      {pictures.viewer}
    </>
  );
}
