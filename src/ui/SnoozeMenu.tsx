import { useState } from "react";
import { snoozeChoices, snoozeWhen } from "../snooze";
import { Dropdown } from "./Dropdown";

/** A time as a date-and-time box writes it, by this computer's clock. */
function boxTime(ts: number): string {
  const d = new Date(ts);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** When to bring a message back: the usual times, or one of your own. */
export function SnoozeMenu({ anchor, point, onPick, onUnsnooze, onClose }: {
  anchor: HTMLElement;
  point?: { x: number; y: number };
  onPick: (until: number) => void;
  /** Set for a message that's already snoozed, to call that off. */
  onUnsnooze?: () => void;
  onClose: () => void;
}) {
  // Fixed while the menu is up, so a time can't change under the pointer.
  const [choices] = useState(() => snoozeChoices());
  // The text of the box for your own time, once that's what you asked for.
  const [own, setOwn] = useState<string | null>(null);
  const time = own ? new Date(own).getTime() : NaN;
  const later = time > Date.now();

  return (
    <Dropdown
      anchor={anchor}
      point={point}
      role={own === null ? "menu" : "dialog"}
      label="Snooze until"
      onClose={onClose}
    >
      {own === null ? (
        <>
          <div className="dropdown-head">Snooze until</div>
          {choices.map((choice) => (
            <button key={choice.label} role="menuitem" className="snooze-choice" onClick={() => onPick(choice.until)}>
              {choice.label}
              <span>{snoozeWhen(choice.until)}</span>
            </button>
          ))}
          <hr />
          {/* Starts at the next morning offered, ready to be changed. */}
          <button role="menuitem" data-stay onClick={() => setOwn(boxTime(choices.find((c) => c.label === "Tomorrow")!.until))}>
            Pick date &amp; time…
          </button>
          {onUnsnooze && (
            <button role="menuitem" onClick={onUnsnooze}>
              Unsnooze
            </button>
          )}
        </>
      ) : (
        <div className="snooze-own">
          <label>
            Snooze until
            <input
              type="datetime-local"
              autoFocus
              min={boxTime(Date.now())}
              value={own}
              onChange={(e) => setOwn(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || !later) return;
                e.preventDefault();
                onPick(time);
                onClose();
                anchor.focus();
              }}
            />
          </label>
          <button disabled={!later} onClick={() => onPick(time)}>
            Snooze
          </button>
        </div>
      )}
    </Dropdown>
  );
}
