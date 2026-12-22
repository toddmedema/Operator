import { useEffect, useState } from "react";
import { FileIcon } from "@phosphor-icons/react/File";
import { XCircleIcon } from "@phosphor-icons/react/XCircle";
import { MAX_SAVED } from "../drafts";
import { canShow, objectUrl } from "../media";

const sizeLabel = (bytes: number) =>
  bytes < 1000 ? `${bytes} B` : bytes < 1e6 ? `${Math.round(bytes / 1e3)} KB` : `${(bytes / 1e6).toFixed(1)} MB`;

function Item({ file, onRemove }: { file: File; onRemove: () => void }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    setSrc(undefined);
    if (!canShow(file.type)) return;
    let url: ReturnType<typeof objectUrl>;
    try {
      url = objectUrl(file);
    } catch {
      return; // Too big to preview. Its name stands in.
    }
    setSrc(url.src);
    return url.release;
  }, [file]);

  return (
    <figure>
      {src ? (
        <img src={src} alt={file.name} />
      ) : (
        <div className="file">
          <FileIcon size={24} aria-hidden="true" />
          <span>
            <span title={file.name}>{file.name}</span>
            <span className="muted small">{sizeLabel(file.size)}</span>
          </span>
        </div>
      )}
      {file.size > MAX_SAVED && <figcaption className="muted small">Won’t be kept on reload</figcaption>}
      <button title="Remove" aria-label={`Remove ${file.name}`} onClick={onRemove}>
        <XCircleIcon size={18} weight="fill" aria-hidden="true" />
      </button>
    </figure>
  );
}

/** Attached and pasted files, waiting in the message box for Send. */
export function Staged({ files, onRemove }: { files: File[]; onRemove: (index: number) => void }) {
  return (
    <div className="staged">
      {files.map((file, i) => (
        <Item key={i} file={file} onRemove={() => onRemove(i)} />
      ))}
    </div>
  );
}
