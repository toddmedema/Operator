import { useEffect, useRef } from "react";

const SHOWN_FOR = 8000;

export interface Notice {
  text: string;
  undo?: () => void;
}

/** A word on what just happened, gone by itself after a few seconds. */
export function Toast({ notice, onDone }: { notice: Notice | null; onDone: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (!notice) return;
    let timer: number;
    const wait = (ms: number) => {
      timer = window.setTimeout(() => {
        // Not from under a pointer, or a keyboard, that is on its way to Undo.
        if (box.current?.matches(":hover, :focus-within")) wait(2000);
        else done.current();
      }, ms);
    };
    wait(SHOWN_FOR);
    return () => window.clearTimeout(timer);
  }, [notice]);
  // Always on the page, so that a screen reader hears what appears in it.
  return (
    <div role="status">
      {notice && (
        <div ref={box} className="toast">
          <span>{notice.text}</span>
          {notice.undo && (
            <button className="link" onClick={notice.undo}>
              Undo
            </button>
          )}
        </div>
      )}
    </div>
  );
}
