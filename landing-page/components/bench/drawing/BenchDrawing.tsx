// The bench, drawn as a block diagram: what goes in, the firmware, what comes out.

import type { DOMAttributes } from "react";
import type { BenchView } from "@/lib/bench-state";
import { Firmware } from "./Firmware";
import { KeySwitch, LightSensor, TempSensor } from "./Inputs";
import { NARROW, WIDE } from "./layout";
import { Marks } from "./Marks";
import { Buzzer, Strip } from "./Outputs";
import { Wires } from "./Wires";

interface Props {
  /** The narrow drawing: the inputs are labels on their wires. */
  compact?: boolean;
  v: BenchView;
  /** Press and hold handlers for the drawn key. */
  press: DOMAttributes<SVGGElement>;
}

export function BenchDrawing({ compact = false, v, press }: Props) {
  const m = compact ? NARROW : WIDE;
  return (
    <svg
      id={compact ? "bench-svg-compact" : "bench-svg"}
      className={compact ? "narrow" : "wide"}
      viewBox={m.view}
      role="group"
      aria-label="Diagram of the bench: light, temperature and a key go into the firmware, which drives a strip light and a buzzer."
    >
      <Wires m={m} v={v} />
      <Firmware m={m} rev={v.rev} mode={v.mode} />
      {!compact && (
        <>
          <LightSensor m={m} light={v.light} />
          <TempSensor m={m} temp={v.temp} />
          <KeySwitch m={m} down={v.key} press={press} />
        </>
      )}
      <Strip m={m} on={v.out.strip} />
      <Buzzer m={m} on={v.out.buzzer} />
      <Marks m={m} v={v} />
    </svg>
  );
}
