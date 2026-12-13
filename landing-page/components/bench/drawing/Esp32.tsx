import { memo } from "react";
import { HEADER_L, HEADER_R, pinY } from "./layout";
import type { Layout, Signal } from "./layout";
import { Pad, Ref, Small } from "./primitives";

const USED_L: Signal[] = ["btn"];
const USED_R: Signal[] = ["scl", "sda"];

/** U1, a 30-pin ESP32 DevKit seen from above. Its EN button restarts the firmware. */
export const Esp32 = memo(function Esp32({ m, onReset, booting }: { m: Layout; onReset: () => void; booting: boolean }) {
  const { x, y, w, h } = m.esp;
  const usedL = new Set(USED_L.map((id) => m.k[id]));
  const usedR = new Set(USED_R.map((id) => m.k[id]));
  let antenna = `M${x + 38} ${y + 19}`;
  for (let i = 0; i < 6; i++) antenna += `V${y + 8}h8V${y + 19}h8`;
  return (
    <>
      <rect className="o2 pcb" x={x} y={y} width={w} height={h} rx={3} />
      {/* PCB antenna inside its keep-out */}
      <rect className="hl dash" x={x + 30} y={y + 4} width={w - 60} height={19} />
      <path className="d" d={`${antenna}V${y + 8}`} />
      {/* module can */}
      <rect className="o pcb" x={x + 40} y={y + 34} width={w - 80} height={122} rx={3} />
      <rect className="hl" x={x + 45} y={y + 39} width={w - 90} height={112} rx={2} />
      <text className="t-ref" x={x + w / 2} y={y + 93} textAnchor="middle">ESP32</text>
      {/* the two headers: only the pins in use are named */}
      {HEADER_L.map((name, k) => (
        <g key={`l${k}`}>
          <Pad x={x + 9} y={pinY(k)} />
          {usedL.has(k) && <Small x={x + 17} y={pinY(k) + 4} className="pin on">{name}</Small>}
        </g>
      ))}
      {HEADER_R.map((name, k) => (
        <g key={`r${k}`}>
          <Pad x={x + w - 9} y={pinY(k)} />
          {usedR.has(k) && <Small x={x + w - 17} y={pinY(k) + 4} anchor="end" className="pin on">{name}</Small>}
        </g>
      ))}
      {/* EN restarts the board */}
      <g className={booting ? "hit down" : "hit"} data-id="b-en" role="button" tabIndex={-1} aria-label="EN button: restart the board" onClick={onReset}>
        <rect className="hitbox" x={x + 26} y={y + 229} width={68} height={68} />
        <rect className="d keycap" x={x + 46} y={y + 252} width={28} height={19} rx={1.5} />
        <circle className="d" cx={x + 60} cy={y + 261.5} r={5.5} />
        <Small x={x + 60} y={y + 286} anchor="middle">EN</Small>
      </g>
      {/* micro USB */}
      <path className="o pcb" d={`M${x + w / 2 - 21} ${y + h - 30}h42v36h-4l-3 4h-28l-3 -4h-4z`} />
      <path className="hl" d={`M${x + w / 2 - 14} ${y + h + 1}h28`} />
      <Ref x={x} y={y - 9}>U1 · ESP32 DEVKIT</Ref>
    </>
  );
});
