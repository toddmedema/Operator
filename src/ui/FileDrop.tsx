import { useEffect, useState, type DragEvent } from "react";
import { PaperclipIcon } from "@phosphor-icons/react/Paperclip";
import { PencilSimpleIcon } from "@phosphor-icons/react/PencilSimple";

const carriesFiles = (data: DataTransfer | null) => !!data?.types.includes("Files");

export interface Dropped {
  files: File[];
  /** How many folders came too. They can't be attached. */
  folders: number;
}

/** What a drop holds. A folder comes along looking like a file that can't be read, so those are counted apart. */
export function droppedFiles(data: DataTransfer): Dropped {
  const isFolder = [...(data.items ?? [])]
    .filter((item) => item.kind === "file")
    .map((item) => !!item.webkitGetAsEntry?.()?.isDirectory);
  const files = [...data.files].filter((_, i) => !isFolder[i]);
  return { files, folders: data.files.length - files.length };
}

/** Whether files from outside the page are being dragged over the window. */
function useFileDrag(): boolean {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    // A picture dragged out of a chat claims to be a file too, so drags begun here don't count.
    let ours = false;
    const started = () => {
      ours = true;
    };
    const moved = (e: globalThis.DragEvent) => {
      if (!ours && carriesFiles(e.dataTransfer)) setDragging(true);
    };
    // Only on the way out of the window is nothing being entered instead.
    const left = (e: globalThis.DragEvent) => {
      if (!e.relatedTarget) setDragging(false);
    };
    // The mouse doesn't move during a drag, so a move also means it's over, however it ended.
    const ended = () => {
      ours = false;
      setDragging(false);
    };
    window.addEventListener("dragstart", started, true);
    window.addEventListener("dragenter", moved);
    window.addEventListener("dragover", moved);
    window.addEventListener("dragleave", left);
    window.addEventListener("drop", ended);
    window.addEventListener("dragend", ended);
    window.addEventListener("mousemove", ended);
    return () => {
      window.removeEventListener("dragstart", started, true);
      window.removeEventListener("dragenter", moved);
      window.removeEventListener("dragover", moved);
      window.removeEventListener("dragleave", left);
      window.removeEventListener("drop", ended);
      window.removeEventListener("dragend", ended);
      window.removeEventListener("mousemove", ended);
    };
  }, []);
  return dragging;
}

/** A file dropped anywhere but on a chat would otherwise open in place of the app. */
export function useStrayDropGuard(): void {
  useEffect(() => {
    const refuse = (e: globalThis.DragEvent) => {
      if (e.defaultPrevented || !carriesFiles(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = "none";
    };
    window.addEventListener("dragover", refuse);
    window.addEventListener("drop", refuse);
    return () => {
      window.removeEventListener("dragover", refuse);
      window.removeEventListener("drop", refuse);
    };
  }, []);
}

interface Props {
  /** The chat the files would go to. */
  name: string;
  /** Why it can't take them just now. */
  refusal?: string;
  onDrop: (dropped: Dropped) => void;
}

/**
 * While files are dragged over the window, covers its chat, so that they can be dropped anywhere on it.
 * The one under the pointer lights up.
 */
export function FileDrop(props: Props) {
  // Held here so that a drag redraws only this, not the chat under it.
  return useFileDrag() ? <Target {...props} /> : null;
}

function Target({ name, refusal, onDrop }: Props) {
  const [over, setOver] = useState(false);
  const hover = (e: DragEvent) => {
    if (!carriesFiles(e.dataTransfer)) return;
    e.preventDefault(); // Accepts the drop.
    e.dataTransfer.dropEffect = "copy";
    setOver(true);
  };
  const Icon = refusal ? PencilSimpleIcon : PaperclipIcon;
  return (
    <div
      className={`file-drop ${over ? "over" : ""} ${refusal ? "refused" : ""}`}
      onDragEnter={hover}
      onDragOver={hover}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        onDrop(droppedFiles(e.dataTransfer));
      }}
    >
      <div className="drop-card">
        <span className="drop-icon">
          <Icon size={22} aria-hidden="true" />
        </span>
        <strong>{refusal ?? "Drop to attach"}</strong>
        <span className="drop-name">{name}</span>
      </div>
    </div>
  );
}
