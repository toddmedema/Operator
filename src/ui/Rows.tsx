import type { ReactNode, RefObject } from "react";
import type { MatrixEvent } from "matrix-js-sdk";
import { ErrorBoundary } from "./ErrorBoundary";

interface Props {
  events: MatrixEvent[];
  /** A message to outline, such as the search result being shown. */
  found?: { id: string; ref: RefObject<HTMLDivElement | null> };
  /** Whether a message is yours. All of yours count as one person's. */
  mine: (event: MatrixEvent) => boolean;
  /** Draws one message. `grouped` means it follows closely on another from the same person. */
  children: (event: MatrixEvent, grouped: boolean) => ReactNode;
}

/** Messages in order, with a heading for each day. */
export function Rows({ events, found, mine, children }: Props) {
  let day = "";
  const who = (event: MatrixEvent) => (mine(event) ? "" : event.getSender());
  return events.map((event, i) => {
    const date = new Date(event.getTs()).toDateString();
    const newDay = date !== day;
    day = date;
    const prev = events[i - 1];
    const grouped = !newDay && !!prev && who(prev) === who(event) && event.getTs() - prev.getTs() < 5 * 60_000;
    const here = !!found && event.getId() === found.id;
    return (
      <div key={event.getTxnId() ?? event.getId()} ref={here ? found.ref : undefined} className={here ? "found" : undefined}>
        {newDay && <div className="day">{date}</div>}
        <ErrorBoundary fallback={<div className="muted message">This message couldn’t be displayed.</div>}>
          {children(event, grouped)}
        </ErrorBoundary>
      </div>
    );
  });
}
