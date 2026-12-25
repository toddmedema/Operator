import type { MatrixClient } from "matrix-js-sdk";
import type { Room } from "matrix-js-sdk";
import { useAvatar } from "../avatars";
import { discordServer } from "../bridges";

export function Avatar({ client, mxc, name }: { client: MatrixClient; mxc?: string | null; name: string }) {
  const src = useAvatar(client, mxc);
  const initial = [...name.replace(/^[^\p{L}\p{N}]+/u, "")][0] ?? "#";
  // The same box before and after loading, so nothing moves when the image arrives.
  return (
    <span className={src ? "avatar" : `avatar hue${(name.charCodeAt(0) || 0) % 6}`} aria-hidden="true">
      {src ? <img src={src} alt="" /> : initial.toUpperCase()}
    </span>
  );
}

/** A chat's own picture, else its Discord server's, else that of the other person in it. */
export const roomAvatar = (room: Room) =>
  room.getMxcAvatarUrl() ?? discordServer(room)?.icon ?? room.getAvatarFallbackMember()?.getMxcAvatarUrl();
