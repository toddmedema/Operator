import type { MatrixClient } from "matrix-js-sdk";
import { useMedia } from "../media";

export function Avatar({ client, mxc, name }: { client: MatrixClient; mxc?: string | null; name: string }) {
  const { src } = useMedia(client, { url: mxc ?? undefined }, !!mxc, 72);
  if (src) return <img className="avatar" src={src} alt="" />;
  const initial = [...name.replace(/^[^\p{L}\p{N}]+/u, "")][0] ?? "#";
  return (
    <span className={`avatar hue${(name.charCodeAt(0) || 0) % 6}`} aria-hidden="true">
      {initial.toUpperCase()}
    </span>
  );
}

export const roomAvatar = (room: { getMxcAvatarUrl(): string | null; getAvatarFallbackMember(): any }) =>
  room.getMxcAvatarUrl() ?? room.getAvatarFallbackMember()?.getMxcAvatarUrl();
