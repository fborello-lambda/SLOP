// The bench, drawn as a wiring drawing. Boards are drawn as boards and loose parts as parts.

import type { DOMAttributes } from "react";
import type { BenchView } from "@/lib/bench-state";
import { Esp32 } from "./Esp32";
import { Button, Scope } from "./Inputs";
import { BOARD_W, layout } from "./layout";
import { Marks } from "./Marks";
import { Oled } from "./Outputs";
import { Wires } from "./Wires";

const WIDE = layout(false);
const NARROW = layout(true);

const Head = ({ x, w, children }: { x: number; w: number; children: string }) => (
  <>
    <text className="t-head" x={x} y={20}>{children}</text>
    <path className="hl" d={`M${x} 27h${w}`} />
  </>
);

interface Props {
  /** The narrow drawing: controller and outputs only. */
  compact?: boolean;
  v: BenchView;
  onReset: () => void;
  /** Press and hold handlers for the drawn key. */
  press: DOMAttributes<SVGGElement>;
}

export function BenchDrawing({ compact = false, v, onReset, press }: Props) {
  const m = compact ? NARROW : WIDE;
  return (
    <svg
      id={compact ? "bench-svg-compact" : "bench-svg"}
      className={compact ? "narrow" : "wide"}
      viewBox={compact ? "8 32 464 384" : "4 4 840 412"}
      role="group"
      aria-label={
        compact
          ? "Wiring drawing of the button counter: an ESP32 on the left, the display on the right."
          : "Wiring drawing of the button counter: a push button and a scope probe on the left, an ESP32 in the middle, the display on the right."
      }
    >
      {!compact && (
        <>
          <Head x={m.lx} w={236}>INPUT</Head>
          <Head x={m.esp.x} w={m.esp.w}>CONTROLLER</Head>
          <Head x={m.rx} w={BOARD_W}>OUTPUT</Head>
        </>
      )}
      <Wires m={m} v={v} />
      <Esp32 m={m} onReset={onReset} booting={v.off} />
      {!compact && (
        <>
          <Scope m={m} rev={v.rev} shot={v.presses} />
          <Button m={m} down={v.key} press={press} />
        </>
      )}
      <Oled m={m} count={v.count} booting={v.off} bad={v.bug} />
      <Marks m={m} v={v} />
    </svg>
  );
}
