"use client";

import { useBench } from "./BenchProvider";
import { Coach } from "./Coach";
import { BenchDrawing } from "./drawing/BenchDrawing";
import { RevSwitch } from "./RevSwitch";
import { Rig } from "./Rig";
import { usePressable } from "./usePressable";

const SIMULATED = "Simulated in your browser. No board is connected.";

/** The bench test rig: a drawing sheet with the firmware switch, the wiring drawing, the strip and the controls. */
export function Bench() {
  const { v, keyDown, keyUp, reboot } = useBench();
  const press = usePressable<SVGGElement>(keyDown, keyUp);
  return (
    <figure className="sheet" id="bench" aria-labelledby="bench-title">
      <div className="sheet-bar">
        <div>
          <span className="tb-v" id="bench-title">Bench test rig</span>
          <span className="tb-note">{SIMULATED}</span>
        </div>
        <div className="rev-cell">
          <span className="tb-k" id="rev-label">Firmware under test</span>
          <RevSwitch />
        </div>
      </div>
      <div className="drawing">
        <BenchDrawing v={v} onReset={reboot} press={press} />
        <BenchDrawing compact v={v} onReset={reboot} press={press} />
      </div>
      <Coach />
      <Rig />
      <p className="sheet-foot">{SIMULATED}</p>
    </figure>
  );
}
