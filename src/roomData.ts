import type { Room } from "matrix-js-sdk";

/**
 * What this app saved to a room's account data. Where there's nothing under `type`, it's what was saved
 * while the app was called The Matrix, so no snooze or "New" mark is lost. It's only ever read from there.
 */
export function roomData(room: Room, type: string): any {
  const old = type.replace("com.operator.", "com.thematrix.");
  return (room.getAccountData(type as any) ?? room.getAccountData(old as any))?.getContent();
}
