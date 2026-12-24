import { useEffect, useRef } from "react";

const SHOWN_FOR = 8000;

export interface Notice {
  text: string;
  undo?: () => void;
}

/** A word on what just happened, gone by itself after a few seconds. */
export function Toast({ notice, onDone }: { notice: Notice; onDone: () => void }) {
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const timer = window.setTimeout(() => done.current(), SHOWN_FOR);
    return () => window.clearTimeout(timer);
  }, [notice]);
  return (
    <div className="toast" role="status">
      <span>{notice.text}</span>
      {notice.undo && (
        <button className="link" onClick={notice.undo}>
          Undo
        </button>
      )}
    </div>
  );
}
