import { useEffect, useState } from "react";
import {
  ClientEvent,
  MatrixEventEvent,
  RoomEvent,
  RoomMemberEvent,
  RoomStateEvent,
  type MatrixClient,
} from "matrix-js-sdk";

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
