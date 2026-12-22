import type { MatrixClient } from "matrix-js-sdk";
import { useAvatar } from "../avatars";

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

export const roomAvatar = (room: { getMxcAvatarUrl(): string | null; getAvatarFallbackMember(): any }) =>
  room.getMxcAvatarUrl() ?? room.getAvatarFallbackMember()?.getMxcAvatarUrl();
