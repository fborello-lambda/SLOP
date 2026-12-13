import type { BenchView } from "@/lib/bench-state";
import { pinY } from "./layout";
import type { Layout } from "./layout";
import { Dot } from "./primitives";

/** The wires between the columns. The button wire is drawn heavy while the button is down. */
export function Wires({ m, v }: { m: Layout; v: BenchView }) {
  const ex = m.esp.x + 6;
  const er = m.esp.x + m.esp.w - 6;
  const to = m.rx + 6;
  const y = pinY(m.k.btn);
  const scl = pinY(m.k.scl);
  const sda = pinY(m.k.sda);
  const sdaPad = scl + 16;
  const jog = m.rx - (m.compact ? 42 : 48);
  const btn = v.key ? "wire hot" : "wire";
  return (
    <>
      {m.compact ? (
        // off-sheet connector: on a narrow screen the button is the control under the drawing
        <g>
          <path className={btn} data-id="w-btn" d={`M${m.esp.x - 54} ${y}H${ex}`} />
          <path className="d" d={`M${m.esp.x - 54} ${y - 5}l-7 5l7 5z`} />
          <Dot x={ex} y={y} />
          <text className="t-net" x={m.esp.x - 51} y={y - 7}>BUTTON</text>
        </g>
      ) : (
        <g>
          <path className={btn} data-id="w-btn" d={`M${m.lx + 64} ${y}H${ex}`} />
          <Dot x={ex} y={y} />
          <text className="t-val" data-id="v-btn" x={m.esp.x - 12} y={y - 7} textAnchor="end">{v.key ? "LOW" : "HIGH"}</text>
        </g>
      )}
      <path className="wire" data-id="w-scl" d={`M${er} ${scl}H${to}`} />
      <Dot x={er} y={scl} />
      <Dot x={to} y={scl} />
      {/* SDA leaves the header three pins below SCL and steps up to its pad */}
      <path className="wire" d={`M${er} ${sda}H${jog}V${sdaPad}H${to}`} />
      <Dot x={er} y={sda} />
      <Dot x={to} y={sdaPad} />
    </>
  );
}
