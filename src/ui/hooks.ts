import { useCallback, useEffect, useRef, useState } from "react";
import {
  ClientEvent,
  MatrixEventEvent,
  RoomEvent,
  RoomMemberEvent,
  RoomStateEvent,
  type MatrixClient,
} from "matrix-js-sdk";
import { isSearchKey } from "../keys";

const EVENTS = [
  ClientEvent.Sync,
  ClientEvent.Room,
  ClientEvent.DeleteRoom,
  ClientEvent.AccountData,
  RoomEvent.Timeline,
  RoomEvent.TimelineReset,
  RoomEvent.LocalEchoUpdated,
  RoomEvent.Redaction,
  RoomEvent.Receipt,
  RoomEvent.Tags,
  RoomEvent.AccountData,
  RoomEvent.Name,
  RoomEvent.MyMembership,
  RoomStateEvent.Events,
  RoomMemberEvent.Name,
  MatrixEventEvent.Decrypted,
];

/** Returns a number that changes, at most every 150ms, when anything visible may have changed. */
export function useClientVersion(client: MatrixClient): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let timer: number | undefined;
    const bump = () => {
      timer ??= window.setTimeout(() => {
        timer = undefined;
        setVersion((v) => v + 1);
      }, 150);
    };
    EVENTS.forEach((e) => client.on(e as any, bump));
    bump();
    return () => {
      EVENTS.forEach((e) => client.off(e as any, bump));
      window.clearTimeout(timer);
    };
  }, [client]);
  return version;
}

const TYPING_IDLE = 10_000; // how long after the last keystroke you stop counting as typing
const TYPING_LEASE = 30_000; // how long the server keeps saying so unless renewed

/**
 * Returns a function to call with whether you are writing, so that others in the room see it.
 * It stops by itself after a pause, and when the chat is closed.
 */
export function useTypingNotice(client: MatrixClient, roomId: string): (writing: boolean) => void {
  const notice = useRef<{ sent: number; idle?: number }>({ sent: 0 });
  const update = useCallback(
    (writing: boolean) => {
      const state = notice.current;
      const say = (on: boolean) => void client.sendTyping(roomId, on, TYPING_LEASE).catch(() => {});
      window.clearTimeout(state.idle);
      if (!writing) {
        if (state.sent) say(false);
        state.sent = 0;
        return;
      }
      // Renewed early enough that it can't lapse between two keystrokes.
      if (Date.now() - state.sent > TYPING_LEASE - TYPING_IDLE) {
        state.sent = Date.now();
        say(true);
      }
      state.idle = window.setTimeout(() => update(false), TYPING_IDLE);
    },
    [client, roomId],
  );
  useEffect(() => () => update(false), [update]);
  return update;
}

/**
 * For whatever floats over the page. Search opens over it and would leave it behind, so it closes first,
 * handing the cursor back to where search should return it.
 */
export function useCloseForSearch(close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    const search = (e: KeyboardEvent) => isSearchKey(e) && latest.current();
    // Capturing, so this happens before search opens and notes where the cursor was.
    document.addEventListener("keydown", search, true);
    return () => document.removeEventListener("keydown", search, true);
  }, []);
}
