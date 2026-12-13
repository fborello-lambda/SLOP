// The right column: the strip light and the buzzer.

import type { Layout } from "./layout";
import { Block, Name, Value } from "./primitives";

/** The strip light: eight cells, filled when it is on. */
export function Strip({ m, on }: { m: Layout; on: boolean }) {
  const { x, w } = m.out;
  const cy = m.out.y.strip;
  const left = x + m.sym - 17.5;
  return (
    <>
      <Block x={x} cy={cy} w={w} />
      <g className={on ? "px on" : "px"} data-id="b-strip">
        {Array.from({ length: 8 }, (_, i) => (
          <rect key={i} className="d pcb cell" x={left + (i % 4) * 9.5} y={cy - 8.5 + Math.floor(i / 4) * 9.5} width={7} height={7} />
        ))}
      </g>
      <Name x={x + m.tx} cy={cy}>{m.compact ? "STRIP" : "STRIP LIGHT"}</Name>
      <Value x={x + m.tx} cy={cy} id="v-strip">{on ? "on" : "off"}</Value>
    </>
  );
}

/** The buzzer. It rings while it is on. */
export function Buzzer({ m, on }: { m: Layout; on: boolean }) {
  const { x, w } = m.out;
  const cy = m.out.y.buzz;
  const cx = x + m.sym - 5;
  const a = 0.6;
  return (
    <>
      <Block x={x} cy={cy} w={w} />
      <g className={on ? "buzz on" : "buzz"} data-id="b-buzz">
        <circle className="d" cx={cx} cy={cy} r={11} />
        <circle className="d pcb cone" cx={cx} cy={cy} r={4} />
        <g>
          {[16, 21].map((r) => (
            <path
              key={r}
              className="d arc"
              d={`M${(cx + Math.cos(-a) * r).toFixed(1)} ${(cy + Math.sin(-a) * r).toFixed(1)}A${r} ${r} 0 0 1 ${(cx + Math.cos(a) * r).toFixed(1)} ${(cy + Math.sin(a) * r).toFixed(1)}`}
            />
          ))}
        </g>
      </g>
      <Name x={x + m.tx} cy={cy}>BUZZER</Name>
      <Value x={x + m.tx} cy={cy} id="v-buzz">{on ? "on" : "off"}</Value>
    </>
  );
}
