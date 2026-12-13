// Red pencil marks what is wrong. Green ink marks what holds.

import type { BenchView } from "@/lib/bench-state";
import { cloud } from "@/lib/cloud";
import { pinY } from "./layout";
import type { Layout } from "./layout";
import { Delta } from "./primitives";

export function Marks({ m, v }: { m: Layout; v: BenchView }) {
  const top = pinY(m.k.scl) - 66;
  const cx0 = m.rx - 8;
  const noteY = top + 104 + 24;
  return (
    <>
      <g className={v.bug ? "redline show" : "redline"} data-id="r-1">
        <path className="cloud" d={cloud(cx0, top, 166, 104)} />
        <Delta x={cx0 + 11} y={noteY - 5} n={1} />
        <text x={cx0 + 29} y={noteY} className="nt" data-id="r-1a">COUNTED TWICE</text>
      </g>
      <g className={v.solved ? "approve show" : "approve"} data-id="a-1">
        <path className="tick" d={`M${cx0 + 2} ${noteY - 6}l6 7l11 -15`} />
        <text data-id="a-1a" x={cx0 + 29} y={noteY} className="nt">COUNTED ONCE</text>
      </g>
    </>
  );
}
