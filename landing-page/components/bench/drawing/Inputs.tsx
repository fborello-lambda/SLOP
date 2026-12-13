// The left column of the wide drawing: the push button and a probe on its wire.

import type { DOMAttributes } from "react";
import { PRESS, counts } from "@/lib/sim";
import type { Rev } from "@/lib/sim";
import { pinY } from "./layout";
import type { Layout } from "./layout";
import { Dot, Ref, Small } from "./primitives";

/** SW1, the push button. One leg to the pin, one to ground. Hold it to keep it pressed. */
export function Button({ m, down, press }: { m: Layout; down: boolean; press: DOMAttributes<SVGGElement> }) {
  const cx = m.lx + 40;
  const cy = pinY(m.k.btn);
  return (
    <>
      <Ref x={m.lx} y={cy - 30}>SW1 · BUTTON</Ref>
      <g className={down ? "hit down" : "hit"} data-id="b-key" role="button" tabIndex={-1} aria-label="Button: press it once" {...press}>
        <rect className="hitbox" x={cx - 34} y={cy - 26} width={68} height={52} />
        <path className="d" d={`M${cx - 24} ${cy - 10}h6m-6 20h6m36 -20h6m-6 20h6`} />
        <rect className="o pcb" x={cx - 18} y={cy - 18} width={36} height={36} rx={2} />
        {[[-13, -13], [13, -13], [-13, 13], [13, 13]].map(([dx, dy]) => (
          <circle key={`${dx},${dy}`} className="solid" cx={cx + dx} cy={cy + dy} r={1.5} />
        ))}
        <circle className="o keycap" cx={cx} cy={cy} r={10.5} />
      </g>
    </>
  );
}

const MS = 30;

/** A scope probe on the button wire. It shows the last press, and where each revision counted it. */
export function Scope({ m, rev, shot }: { m: Layout; rev: Rev; shot: number }) {
  const x0 = m.lx;
  const w = 236;
  const top = 92;
  const hi = top + 28;
  const lo = top + 66;
  // the bounce is zoomed: the first 6 ms take almost half the width
  const span = w - 28;
  const px = (ms: number) => x0 + 14 + span * (ms <= 6 ? (ms / 6) * 0.45 : 0.45 + ((ms - 6) / (MS - 6)) * 0.55);
  let d = `M${px(0)} ${hi}`;
  if (shot > 0) {
    for (const [ms, level] of PRESS.slice(1)) d += `H${px(ms)}V${level ? hi : lo}`;
    d += `H${px(MS)}`;
  } else d += `H${px(MS)}`;
  const at = counts(rev);
  const probeX = x0 + w - 30;
  return (
    <>
      <Ref x={x0} y={top - 9}>PROBE · LAST PRESS</Ref>
      <rect className="o pcb" x={x0} y={top} width={w} height={108} rx={2.5} />
      <path className="hl dash" d={`M${x0 + 8} ${hi}H${x0 + w - 8}M${x0 + 8} ${lo}H${x0 + w - 8}`} />
      <path key={shot} className="trace" d={d} />
      {shot > 0 && (
        <g key={`m${shot}${rev}`} className={rev === "A" ? "counts bad" : "counts good"}>
          {at.map((ms) => (
            <g key={ms}>
              <path className="tickmark" d={`M${px(ms)} ${lo + 4}v10`} />
              <text className="t-small" x={px(ms)} y={lo + 28} textAnchor="middle">+1</text>
            </g>
          ))}
          {rev === "B" && (
            <>
              <path className="hl" d={`M${px(4)} ${lo - 10}H${px(at[0])}`} />
              <Small x={(px(4) + px(at[0])) / 2} y={lo - 14} anchor="middle">20 ms</Small>
            </>
          )}
        </g>
      )}
      <Small x={x0 + w - 8} y={top + 16} anchor="end">{`${MS} ms`}</Small>
      {/* the probe tip on the button wire */}
      <path className="d" d={`M${probeX} ${top + 108}V${pinY(m.k.btn)}`} />
      <Dot x={probeX} y={pinY(m.k.btn)} />
    </>
  );
}
