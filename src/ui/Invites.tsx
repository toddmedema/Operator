import { useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { EnvelopeSimpleIcon } from "@phosphor-icons/react/EnvelopeSimple";
import { confirmAndBlock } from "../contacts";
import { joinInvite, type Invite } from "../invites";
import { Avatar } from "./Avatar";
import { Modal } from "./Modal";

interface Props {
  client: MatrixClient;
  invites: Invite[];
  /** Only an icon and a count, for a sidebar dragged to its narrowest. */
  compact?: boolean;
}

/** A bar at the foot of the chat list while invites wait, and the list of them that it opens. */
export function Invites({ client, invites, compact }: Props) {
  const [open, setOpen] = useState(false);
  // By room ID: the ones being answered, and why an answer failed.
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Nothing left to show closes it, and the next invite must not reopen it.
  if (open && !invites.length) setOpen(false);
  if (!invites.length) return null;
  const count = `${invites.length} ${invites.length === 1 ? "invite" : "invites"}`;

  const answer = async (id: string, work: () => Promise<unknown>) => {
    setBusy((now) => new Set(now).add(id));
    setErrors(({ [id]: _, ...rest }) => rest);
    try {
      await work();
    } catch (e: any) {
      setErrors((now) => ({ ...now, [id]: e?.data?.error ?? e?.message ?? "That didn’t work. Try again in a moment." }));
    } finally {
      setBusy((now) => new Set([...now].filter((other) => other !== id)));
    }
  };

  return (
    <>
      <button
        className="invites-bar"
        title={compact ? count : undefined}
        aria-label={compact ? count : undefined}
        onClick={() => setOpen(true)}
      >
        <EnvelopeSimpleIcon size={16} weight="bold" aria-hidden="true" />
        {compact ? (
          invites.length
        ) : (
          <>
            {count} <span className="push">Review</span>
          </>
        )}
      </button>
      {open && (
        <Modal title="Invites" onClose={() => setOpen(false)}>
          <p className="muted small">
            Nothing is joined until you accept. Check the address before you trust a name.
          </p>
          <ul className="invites">
            {invites.map(({ id, room, name, inviter }) => (
              <li key={id}>
                {/* No picture: it would be a stranger's choice of image, shown unasked. */}
                <Avatar client={client} name={name} />
                <div>
                  <strong>{name}</strong>
                  <div className="muted small">{inviter ? `Invited by ${inviter}` : "Inviter unknown"}</div>
                  {errors[id] && (
                    <div className="error small" role="alert">
                      {errors[id]}
                    </div>
                  )}
                </div>
                <div className="answers">
                  <button
                    disabled={busy.has(id)}
                    aria-label={`Accept ${name}`}
                    onClick={() => void answer(id, () => joinInvite(client, id, inviter ?? undefined))}
                  >
                    Accept
                  </button>
                  <button
                    disabled={busy.has(id)}
                    aria-label={`Decline ${name}`}
                    onClick={() => void answer(id, () => client.leave(id))}
                  >
                    Decline
                  </button>
                  {inviter && (
                    <button
                      className="danger"
                      disabled={busy.has(id)}
                      aria-label={`Block ${inviter}`}
                      onClick={() => void answer(id, () => confirmAndBlock(client, room, inviter, true))}
                    >
                      Block…
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </>
  );
}
