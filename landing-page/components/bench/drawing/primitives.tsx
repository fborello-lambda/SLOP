// The small marks every part of the drawing is built from.
// One ink, three line weights, no shading. Filled means "on".

import type { ReactNode } from "react";

interface At { x: number; y: number }

export const Pad = ({ x, y }: At) => <rect className="pad" x={x - 3} y={y - 3} width={6} height={6} />;
export const Dot = ({ x, y, r = 2.3 }: At & { r?: number }) => <circle className="solid" cx={x} cy={y} r={r} />;
export const Ref = ({ x, y, children }: At & { children: ReactNode }) => <text className="t-ref" x={x} y={y}>{children}</text>;
export const Small = ({ x, y, anchor = "start", className, children }: At & { anchor?: "start" | "middle" | "end"; className?: string; children: ReactNode }) => (
  <text className={className ? `t-small ${className}` : "t-small"} x={x} y={y} textAnchor={anchor}>{children}</text>
);

// Power is drawn the way a schematic draws it: a short stub to a supply bar or a ground symbol.
export const Supply = ({ x, y, dir, name }: At & { dir: 1 | -1; name: string }) => (
  <>
    <path className="d" d={`M${x} ${y}h${9 * dir}m0 -4.5v9`} />
    <Small x={x + 13 * dir} y={y + 3.8} anchor={dir > 0 ? "start" : "end"}>{name}</Small>
  </>
);
export const GroundSide = ({ x, y, dir }: At & { dir: 1 | -1 }) => (
  <path className="d" d={`M${x} ${y}h${9 * dir}m0 -5v10m${3 * dir} -8v6m${3 * dir} -4.5v3`} />
);
export const GroundDown = ({ x, y }: At) => <path className="d" d={`M${x} ${y}v6m-5 0h10m-8 3h6m-4.5 3h3`} />;

/** Revision triangle: the numbered mark that goes with a revision cloud. */
export const Delta = ({ x, y, n }: At & { n: number }) => (
  <>
    <path className="delta" d={`M${x} ${y - 11}l11 19h-22z`} />
    <text x={x} y={y + 5.5} textAnchor="middle" className="dn">{n}</text>
  </>
);

