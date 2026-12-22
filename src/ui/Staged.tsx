import { useEffect, useState } from "react";
import { XCircleIcon } from "@phosphor-icons/react/XCircle";
import { objectUrl } from "../media";

function Picture({ file, onRemove }: { file: File; onRemove: () => void }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    let url: ReturnType<typeof objectUrl>;
    try {
      url = objectUrl(file);
    } catch {
      return setSrc(undefined); // Too big to preview. Its name stands in.
    }
    setSrc(url.src);
    return url.release;
  }, [file]);

  return (
    <figure>
      {src ? <img src={src} alt={file.name} /> : <span className="muted small">{file.name}</span>}
      <button title="Remove image" aria-label="Remove image" onClick={onRemove}>
        <XCircleIcon size={18} weight="fill" aria-hidden="true" />
      </button>
    </figure>
  );
}

/** Pasted images, waiting in the message box for Send. */
export function Staged({ files, onRemove }: { files: File[]; onRemove: (index: number) => void }) {
  return (
    <div className="staged">
      {files.map((file, i) => (
        <Picture key={i} file={file} onRemove={() => onRemove(i)} />
      ))}
    </div>
  );
}
