// The right column: the display that shows the count.

import { BOARD_W, pinY } from "./layout";
import type { Layout } from "./layout";
import { Pad, Ref } from "./primitives";

/** DS1, an I2C OLED module. It shows the count. */
export function Oled({ m, count, booting, bad }: { m: Layout; count: number; booting: boolean; bad: boolean }) {
  const x = m.rx;
  const scl = pinY(m.k.scl);
  const y = scl - 43;
  return (
    <>
      <rect className="o pcb" x={x} y={y} width={BOARD_W} height={72} rx={2.5} />
      <Ref x={x} y={y - 9}>DS1 · OLED</Ref>
      {[0, 1, 2, 3].map((k) => <Pad key={k} x={x + 9} y={scl - 32 + 16 * k} />)}
      <rect className="d" x={x + 46} y={y + 7} width={100} height={58} rx={1} />
      <rect className="screen" x={x + 49} y={y + 10} width={94} height={42} />
      <path className="hl" d={`M${x + 78} ${y + 52}v13m36 -13v13`} />
      <text key={count} className={bad ? "screen-t big blink" : "screen-t big"} data-id="b-oled" x={x + 96} y={y + 42} textAnchor="middle">
        {booting ? "BOOT…" : `COUNT ${count}`}
      </text>
    </>
  );
}
