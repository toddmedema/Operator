import type { MatrixClient, Room } from "matrix-js-sdk";
import { list } from "../chats";
import type { NewDevice } from "../senders";

interface Props {
  client: MatrixClient;
  room: Room;
  device: NewDevice;
}

/** What a chat's bar says about a device that sends as someone else. */
export function DeviceNote({ client, room, device }: Props) {
  const me = client.getSafeUserId();
  const names = list(device.senders.map((id) => (id === me ? "you" : (room.getMember(id)?.name ?? id))));
  return (
    <span className="device-note">
      New device: {device.owner ? <strong>{device.owner}</strong> : "another account’s device"} encrypts messages sent as{" "}
      <strong>{names}</strong>, as a bridge does. Check that you expect this.
      {device.fingerprint && (
        <span className="fingerprint muted small">Fingerprint {device.fingerprint.replace(/.{4}(?=.)/g, "$& ")}</span>
      )}
    </span>
  );
}
