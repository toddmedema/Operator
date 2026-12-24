// What this page is sending along with files. Each message shows in its chat from the moment you press
// Send, not from when the uploads are done and the SDK makes its own copy.
import { EventStatus, MatrixEvent, type MatrixClient } from "matrix-js-sdk";

interface Waiting {
  event: MatrixEvent;
  file?: File;
}

const waiting = new Map<string, Waiting>(); // By transaction ID, in the order they're sent.
const listeners = new Set<() => void>();
let revision = 0;
const changed = () => {
  revision++;
  listeners.forEach((listener) => listener());
};

export const outgoingRevision = () => revision;
export function onOutgoingChange(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * Stands in for a message until the SDK has it. Send it with the transaction ID this returns: that's
 * how the SDK's copy takes over the same place on screen, without being drawn afresh.
 */
export function addOutgoing(client: MatrixClient, roomId: string, content: object, file?: File): string {
  const txnId = client.makeTxnId();
  const event = new MatrixEvent({
    type: "m.room.message",
    room_id: roomId,
    sender: client.getSafeUserId(),
    event_id: `~${roomId}:${txnId}`,
    origin_server_ts: Date.now(),
    content,
  });
  event.setTxnId(txnId);
  event.setStatus(EventStatus.SENDING);
  waiting.set(txnId, { event, file });
  changed();
  return txnId;
}

export function removeOutgoing(txnIds: string[]) {
  txnIds.forEach((id) => waiting.delete(id));
  changed();
}

/** A chat's messages, followed by those the SDK doesn't have yet. */
export function withOutgoing(roomId: string, events: MatrixEvent[]): MatrixEvent[] {
  if (!waiting.size) return events;
  const made = new Set(events.map((e) => e.getTxnId()));
  const still = [...waiting].filter(([id, w]) => !made.has(id) && w.event.getRoomId() === roomId);
  return [...events, ...still.map(([, w]) => w.event)];
}

export const outgoingFile = (txnId: string | undefined) => (txnId ? waiting.get(txnId)?.file : undefined);
