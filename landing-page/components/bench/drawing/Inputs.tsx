// The left column of the wide drawing: light, temperature, key.

import type { DOMAttributes } from "react";
import { DARK, HOT } from "@/lib/sim";
import type { Layout } from "./layout";
import { Block, Name, Value } from "./primitives";

/** The light sensor. Rays are drawn while it is day. */
export function LightSensor({ m, light }: { m: Layout; light: number }) {
  const { x, w } = m.in;
  const cy = m.in.y.light;
  const cx = x + m.sym;
  const day = light >= DARK;
  return (
    <>
      <Block x={x} cy={cy} w={w} />
      <circle className="d" cx={cx} cy={cy} r={14} />
      <path className="d" d={`M${cx - 8} ${cy - 8}h16a2 2 0 0 1 0 4h-16a2 2 0 0 0 0 4h16a2 2 0 0 1 0 4h-16a2 2 0 0 0 0 4h16`} />
      {/* incident light, the photo-sensor convention: two arrows towards the part */}
      <g className={day ? "fade" : "fade is-off"} data-id="b-rays" style={day ? { opacity: 0.35 + 0.65 * Math.min(1, light / 2600) } : undefined}>
        <path className="d" d={`M${x - 24} ${cy - 30}l14 12m0 -6v6h-6M${x - 26} ${cy - 15}l14 12m0 -6v6h-6`} />
      </g>
      <Name x={x + m.tx} cy={cy}>LIGHT</Name>
      <Value x={x + m.tx} cy={cy} id="v-light">{light}</Value>
      <text className={light < DARK ? "t-tag" : "t-tag is-off"} x={x + w - 12} y={cy + 18} textAnchor="end">dark</text>
    </>
  );
}

/** The temperature sensor. Its bulb fills when it is hot. */
export function TempSensor({ m, temp }: { m: Layout; temp: number }) {
  const { x, w } = m.in;
  const cy = m.in.y.temp;
  const cx = x + m.sym;
  const hot = temp > HOT;
  return (
    <>
      <Block x={x} cy={cy} w={w} />
      <path className="d" d={`M${cx - 3.5} ${cy - 14}a3.5 3.5 0 0 1 7 0v15.5a7 7 0 1 1 -7 0z`} />
      <circle className={hot ? "solid fade" : "solid fade is-off"} cx={cx} cy={cy + 7.5} r={4} />
      <path className={hot ? "o fade" : "o fade is-off"} d={`M${cx} ${cy + 5}V${cy - 11}`} />
      <g className={hot ? "fade" : "fade is-off"} data-id="b-heat">
        <path className="d" d={`M${x - 18} ${cy + 12}q-4 -4 0 -8t0 -8t0 -8M${x - 10} ${cy + 12}q-4 -4 0 -8t0 -8t0 -8`} />
      </g>
      <Name x={x + m.tx} cy={cy}>TEMPERATURE</Name>
      <Value x={x + m.tx} cy={cy} id="v-temp">{`${temp} °C`}</Value>
      <text className={hot ? "t-tag" : "t-tag is-off"} x={x + w - 12} y={cy + 18} textAnchor="end">hot</text>
    </>
  );
}

/** The key. Hold it to press it. */
export function KeySwitch({ m, down, press }: { m: Layout; down: boolean; press: DOMAttributes<SVGGElement> }) {
  const { x, w } = m.in;
  const cy = m.in.y.key;
  const cx = x + m.sym;
  return (
    <>
      <Block x={x} cy={cy} w={w} />
      <g className={down ? "hit down" : "hit"} data-id="b-key" role="button" tabIndex={-1} aria-label="Key: hold to press" {...press}>
        <rect className="hitbox" x={x} y={cy - 31} width={w} height={62} />
        <rect className="d" x={cx - 15} y={cy - 15} width={30} height={30} rx={2} />
        <circle className="o keycap" cx={cx} cy={cy} r={9.5} />
      </g>
      <Name x={x + m.tx} cy={cy}>KEY</Name>
      <Value x={x + m.tx} cy={cy} id="v-key">{down ? "pressed" : "open"}</Value>
    </>
  );
}
