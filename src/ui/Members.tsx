import { useEffect, useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from "react";
import type { MatrixClient, Room, RoomMember } from "matrix-js-sdk";
import { UserCheckIcon } from "@phosphor-icons/react/UserCheck";
import { UserMinusIcon } from "@phosphor-icons/react/UserMinus";
import { botsIn } from "../contacts";
import { isBridged, myIds, network, setOwnAccount } from "../own";
import { Avatar } from "./Avatar";
import { Dropdown } from "./Dropdown";
import { useMembers } from "./Search";

interface Props {
  client: MatrixClient;
  room: Room;
  /** The count itself, so that a bar can open the list too. */
  button: RefObject<HTMLButtonElement | null>;
  onError: (message: string) => void;
}

/**
 * How many are in the chat, and on resting the pointer there or clicking, who. In a bridged chat this is where
 * you say which of them is you.
 */
export function Members({ client, room, button, onError }: Props) {
  // Opened by the pointer resting, it goes when the pointer does. Clicked, or clicked in, it stays.
  const [open, setOpen] = useState<{ point: { x: number; y: number; above: number }; pinned: boolean; focus: boolean }>();
  const timer = useRef<number>(undefined);
  /** Drops whatever was about to happen, and with `then` puts that in its place. */
  const wait = (then?: () => void, ms?: number) => {
    window.clearTimeout(timer.current);
    if (then) timer.current = window.setTimeout(then, ms);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useMembers(room);

  const close = () => {
    wait();
    setOpen(undefined);
  };
  const place = () => {
    const box = button.current!.getBoundingClientRect();
    return { x: box.left, y: box.bottom + 4, above: box.top - 4 };
  };
  const rest = (e: PointerEvent) => {
    // Not while something is being dragged past.
    if (e.pointerType !== "mouse" || e.buttons) return;
    wait(open ? undefined : () => setOpen({ point: place(), pinned: false, focus: false }), 250);
  };
  const leave = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    wait(open && !open.pinned ? close : undefined, 300);
  };
  const toggle = (e: MouseEvent) => {
    if (open?.pinned) return close();
    wait();
    // A click without a pointer came from the keyboard, or a button elsewhere, so the cursor goes in.
    setOpen({ point: open?.point ?? place(), pinned: true, focus: e.detail === 0 });
  };

  useEffect(() => {
    if (!open) return;
    const escape = (e: KeyboardEvent) => {
      // With the cursor in the list, the list sees to it and puts the cursor back.
      if (e.key !== "Escape" || (e.target as Element).closest?.(".dropdown")) return;
      e.preventDefault();
      close();
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, [open]);

  const me = client.getSafeUserId();
  const mine = myIds(client);
  const bridged = isBridged(room);
  const bots = bridged ? botsIn(room) : new Set<string>();
  const rank = (m: RoomMember) => (m.userId === me ? 0 : bots.has(m.userId) ? 2 : 1);
  // Saying who you are doesn't reorder these, so no row moves out from under the pointer.
  const listed = () =>
    room
      .getMembers()
      .filter((m) => m.membership === "join" || m.membership === "invite")
      .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));

  const claim = (member: RoomMember, yes: boolean) => {
    const id = member.userId;
    if (
      yes &&
      !confirm(
        `Is ${member.name} (${id}) you? Its messages${bots.has(id) ? ", other than notices," : ""} will show as yours, ` +
          "in every chat, in this browser.",
      )
    )
      return;
    try {
      setOwnAccount(client, id, yes, network(room));
    } catch {
      onError("That couldn’t be saved in this browser.");
    }
  };

  const row = (member: RoomMember) => {
    const id = member.userId;
    const yours = mine.has(id);
    const blocked = client.isUserIgnored(id);
    return (
      <div key={id} className={`member ${yours ? "is-me" : ""}`}>
        <Avatar client={client} mxc={member.getMxcAvatarUrl()} name={member.name} />
        <div className="who">
          <div>
            {member.name}
            {yours && <span className="you">You</span>}
          </div>
          <div className="muted small">
            {id}
            {bots.has(id) && " · bridge bot"}
            {member.membership === "invite" && " · invited"}
            {blocked && " · blocked"}
          </div>
        </div>
        {id !== me &&
          (yours ? (
            <button className="unclaim" data-stay aria-label={`Not me: ${id}`} onClick={() => claim(member, false)}>
              <UserMinusIcon size={14} aria-hidden="true" /> Not me
            </button>
          ) : (
            bridged &&
            !blocked && (
              <button className="claim" data-stay aria-label={`This is me: ${id}`} onClick={() => claim(member, true)}>
                <UserCheckIcon size={14} aria-hidden="true" /> This is me
              </button>
            )
          ))}
      </div>
    );
  };

  return (
    <>
      <button
        ref={button}
        className="members-open"
        aria-haspopup="dialog"
        aria-expanded={!!open}
        onClick={toggle}
        onPointerEnter={rest}
        onPointerLeave={leave}
      >
        {room.getJoinedMemberCount()} members
      </button>
      {open && (
        <Dropdown
          anchor={button.current!}
          point={open.point}
          autoFocus={open.focus}
          role="dialog"
          label="Members"
          onClose={close}
        >
          <div
            className="members"
            onPointerEnter={() => wait()}
            onPointerLeave={leave}
            onPointerDown={() => {
              wait();
              if (!open.pinned) setOpen({ ...open, pinned: true });
            }}
          >
            {bridged && <p className="muted small">Whatever an account you mark sends shows as yours, in every chat.</p>}
            {listed().map(row)}
          </div>
        </Dropdown>
      )}
    </>
  );
}
