// The small marks the diagram is built from. One ink, three line weights, no shading. Filled means "on".

import type { ReactNode } from "react";
import { BLOCK_H } from "./layout";

interface At { x: number; y: number }

/** The frame of an input or output, centred on its wire. */
export const Block = ({ x, cy, w }: { x: number; cy: number; w: number }) => (
  <rect className="o pcb" x={x} y={cy - BLOCK_H / 2} width={w} height={BLOCK_H} rx={3} />
);

/** What a block is, and under it what it reads or does. */
export const Name = ({ x, cy, children }: { x: number; cy: number; children: ReactNode }) => (
  <text className="t-head" x={x} y={cy - 9}>{children}</text>
);
export const Value = ({ x, cy, id, children }: { x: number; cy: number; id?: string; children: ReactNode }) => (
  <text className="t-val" data-id={id} x={x} y={cy + 18}>{children}</text>
);

/** Revision triangle: the numbered mark that goes with a revision cloud. */
export const Delta = ({ x, y, n }: At & { n: number }) => (
  <>
    <path className="delta" d={`M${x} ${y - 11}l11 19h-22z`} />
    <text x={x} y={y + 5.5} textAnchor="middle" className="dn">{n}</text>
  </>
);
