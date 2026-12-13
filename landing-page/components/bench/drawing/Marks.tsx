// Red pencil marks what is wrong. Green ink marks what holds.

import { useState } from "react";
import type { ReactNode } from "react";
import type { BenchView } from "@/lib/bench-state";
import { cloud } from "@/lib/cloud";
import { HOT } from "@/lib/sim";
import { BLOCK_H } from "./layout";
import type { Layout } from "./layout";
import { Delta } from "./primitives";

/** The last value seen while the mark was showing, so a mark that fades out keeps its number. */
function useHeld(value: number, showing: boolean, first: number) {
  const [held, setHeld] = useState(first);
  if (showing && held !== value) setHeld(value);
  return showing ? value : held;
}

const Note = ({ n, x, y, id, children }: { n: number; x: number; y: number; id?: string; children: ReactNode }) => (
  <>
    <Delta x={x + 11} y={y - 5} n={n} />
    <text x={x + 29} y={y} className="nt" data-id={id}>{children}</text>
  </>
);

export function Marks({ m, v }: { m: Layout; v: BenchView }) {
  const pad = 8;
  const half = BLOCK_H / 2 + pad;
  // the buzzer block, and the line under it
  const bx = m.out.x - pad;
  const by = m.out.y.buzz;
  const noteX = m.compact ? m.out.x - 26 : bx;
  const noteY = by + half + 23;
  // the key: its block on the wide drawing, its label on the narrow one
  const ky = m.in.y.key;
  const keyCloud = m.compact ? cloud(m.in.x - 2, ky - 31, m.in.w - 5, 40) : cloud(m.in.x - pad, ky - half, m.in.w + 2 * pad, 2 * half);
  const keyNoteY = m.compact ? ky + 34 : ky + half + 23;

  const holds = v.rev === "B" && v.out.buzzer && v.temp > HOT;
  const silentAt = useHeld(v.temp, v.bug1, 71);
  const onAt = useHeld(v.temp, holds, 71);
  return (
    <>
      {/* 1: the buzzer that should be sounding */}
      <g className={v.bug1 ? "redline show" : "redline"} data-id="r-1">
        <path className="cloud" d={cloud(bx, by - half, m.out.w + 2 * pad, 2 * half)} />
        <Note n={1} x={noteX} y={noteY} id="r-1a">{`SILENT AT ${silentAt} °C`}</Note>
      </g>
      {/* 2: the key nobody reads */}
      <g className={v.bug2 ? "redline show" : "redline"} data-id="r-2">
        <path className="cloud" d={keyCloud} />
        <Note n={2} x={m.in.x - (m.compact ? 4 : pad)} y={keyNoteY}>{m.compact ? "IGNORED" : "KEY IGNORED"}</Note>
      </g>
      {/* what holds, on Rev B */}
      <g className={holds ? "approve show" : "approve"} data-id="a-1">
        <path className="tick" d={`M${noteX + 2} ${noteY - 6}l6 7l11 -15`} />
        <text data-id="a-1a" x={noteX + 29} y={noteY} className="nt">{`ON AT ${onAt} °C`}</text>
      </g>
    </>
  );
}
