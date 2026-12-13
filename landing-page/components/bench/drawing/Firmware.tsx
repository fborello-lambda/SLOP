import type { Mode, Rev } from "@/lib/sim";
import { FW_HEAD } from "./layout";
import type { Layout } from "./layout";

const MODES: Mode[] = ["Idle", "Night", "Alarm"];

/** The firmware under test, drawn as the three states it can be in. The one it is in is filled. */
export function Firmware({ m, rev, mode }: { m: Layout; rev: Rev; mode: Mode }) {
  const { x, y, w, h, row, gap } = m.fw;
  const top = y + FW_HEAD + (h - FW_HEAD - 3 * row - 2 * gap) / 2;
  return (
    <>
      <rect className="o2 pcb" x={x} y={y} width={w} height={h} rx={3} />
      <text className="t-head" x={x + 14} y={y + 23}>FIRMWARE</text>
      {/* on the narrow drawing the switch sits right above the box */}
      {!m.compact && <text className="t-head" data-id="b-rev" x={x + w - 14} y={y + 23} textAnchor="end">{`REV ${rev}`}</text>}
      <path className="hl" d={`M${x} ${y + FW_HEAD}h${w}`} />
      {MODES.map((name, i) => {
        const ry = top + i * (row + gap);
        return (
          <g key={name} className={name === mode ? "st live" : "st"} data-id={`b-st-${name}`}>
            <rect x={x + 16} y={ry} width={w - 32} height={row} rx={9} />
            <text x={x + w / 2} y={ry + row / 2 + 7} textAnchor="middle">{name.toUpperCase()}</text>
          </g>
        );
      })}
    </>
  );
}
