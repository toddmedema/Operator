import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ClientEvent,
  MatrixEventEvent,
  RoomEvent,
  RoomMemberEvent,
  RoomStateEvent,
  type MatrixClient,
} from "matrix-js-sdk";
import { CryptoEvent } from "matrix-js-sdk/lib/crypto-api";
import { isDisplayable } from "../chats";
import { isSearchKey } from "../keys";
import { latestFinder } from "../latest";
import { snoozedFinder } from "../reminders";
import { forgetChecks, knownDevices, knownRevision, newDevices, onKnownChange, type NewDevice } from "../senders";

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

/** The latest messages of chats that have none loaded. `revision` rises as more are fetched. */
export function useLatestMessages(client: MatrixClient, version: number) {
  const [revision, setRevision] = useState(0);
  const [finder] = useState(() => latestFinder(client, () => setRevision((n) => n + 1)));
  useEffect(() => finder.listen(), [finder]);
  useEffect(() => finder.look(), [finder, version]);
  return { messages: finder.messages, revision };
}

/** The snoozed messages that aren't loaded, by event ID. `revision` rises as more are fetched. */
export function useSnoozedMessages(client: MatrixClient, version: number) {
  const [revision, setRevision] = useState(0);
  const [finder] = useState(() => snoozedFinder(client, () => setRevision((n) => n + 1)));
  useEffect(() => finder.listen(), [finder]);
  useEffect(() => finder.look(), [finder, version]);
  return { found: finder.found, revision };
}

/** By room ID, the devices not yet known that send as someone else among each chat's loaded messages. */
export function useNewDevices(client: MatrixClient, version: number): Map<string, NewDevice[]> {
  const [found, setFound] = useState(() => new Map<string, NewDevice[]>());
  const [crypto, setCrypto] = useState(0);
  const revision = useSyncExternalStore(onKnownChange, knownRevision);
  // A slow look mustn't be thrown away for a newer one, or a busy sync would never show anything.
  const scans = useRef({ started: 0, shown: 0 });

  useEffect(() => {
    const again = () => {
      forgetChecks();
      setCrypto((n) => n + 1);
    };
    client.on(CryptoEvent.DevicesUpdated, again);
    client.on(CryptoEvent.UserTrustStatusChanged, again);
    return () => {
      client.off(CryptoEvent.DevicesUpdated, again);
      client.off(CryptoEvent.UserTrustStatusChanged, again);
    };
  }, [client]);

  useEffect(() => {
    const scan = ++scans.current.started;
    void (async () => {
      const next = new Map<string, NewDevice[]>();
      for (const room of client.getVisibleRooms()) {
        if (room.getMyMembership() !== "join") continue;
        const devices = await newDevices(client, room, room.getLiveTimeline().getEvents().filter(isDisplayable));
        if (devices.length) next.set(room.roomId, devices);
      }
      if (scan < scans.current.shown) return;
      scans.current.shown = scan;
      setFound((now) => (JSON.stringify([...now]) === JSON.stringify([...next]) ? now : next));
    })().catch(console.warn);
  }, [client, version, crypto]);

  // Marking one known takes it away at once, without waiting for another look.
  return useMemo(() => {
    const known = knownDevices(client);
    return new Map(
      [...found].flatMap(([room, devices]) => {
        const left = devices.filter((d) => !known.has(d.id));
        return left.length ? [[room, left] as const] : [];
      }),
    );
  }, [client, found, revision]);
}

/**
 * Calls `ring` with `at` once that time comes. Nothing from the server marks the end of a snooze, so the
 * list has to look again by itself.
 */
export function useAlarm(at: number, ring: (at: number) => void) {
  useEffect(() => {
    if (!Number.isFinite(at)) return;
    const check = () => {
      if (Date.now() >= at) ring(at);
    };
    const timer = window.setTimeout(check, Math.min(at - Date.now() + 50, 2 ** 31 - 1));
    // Looked at again now and then too: a timer set for days ahead stands still while the computer sleeps.
    const again = window.setInterval(check, 15_000);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(again);
      document.removeEventListener("visibilitychange", check);
    };
  }, [at, ring]);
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
