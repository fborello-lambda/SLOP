import type { ReactNode } from "react";

/** A status label. Filled means the command runs today. Outlined means it is planned. */
export function Chip({ on = false, children }: { on?: boolean; children: ReactNode }) {
  return <i className={on ? "chip on" : "chip"}>{children}</i>;
}
