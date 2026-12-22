import type { ReactNode } from "react";

/** An icon that carries meaning by itself: named for screen readers, with a tooltip. */
export function Mark({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <span className={`mark ${className ?? ""}`} role="img" aria-label={label} title={label}>
      {children}
    </span>
  );
}
