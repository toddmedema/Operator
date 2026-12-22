const LABEL = "New contact: you haven't replied yet";

export function NewMark() {
  return (
    <span className="new-mark" role="img" aria-label={LABEL} title={LABEL}>
      🆕
    </span>
  );
}
