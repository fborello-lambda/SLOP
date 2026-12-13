import type { ReactNode } from "react";

/** A band of the page: a full-width section with the page's side margins. */
export function Section({ id, labelledBy, className, children }: { id?: string; labelledBy: string; className?: string; children: ReactNode }) {
  return (
    <section className={className ? `band ${className}` : "band"} id={id} aria-labelledby={labelledBy}>
      <div className="wrap">{children}</div>
    </section>
  );
}
