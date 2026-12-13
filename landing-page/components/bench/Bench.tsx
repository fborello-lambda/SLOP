"use client";

import { useEffect, useRef, useState } from "react";
import { useBench } from "./BenchProvider";
import { Coach } from "./Coach";
import { BenchDrawing } from "./drawing/BenchDrawing";
import { RevSwitch } from "./RevSwitch";
import { Rig } from "./Rig";
import { usePressable } from "./usePressable";

const SIMULATED = "Simulated in your browser. No board is connected.";

/** The bench: a drawing sheet with the firmware switch, the diagram, the strip and the controls. */
export function Bench() {
  const { v, keyDown, keyUp } = useBench();
  const press = usePressable<SVGGElement>(keyDown, keyUp);

  // The pulses on the connections run only while the bench is on screen.
  const sheet = useRef<HTMLElement>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    if (!sheet.current) return;
    const io = new IntersectionObserver((entries) => setInView(entries.some((e) => e.isIntersecting)));
    io.observe(sheet.current);
    return () => io.disconnect();
  }, []);

  return (
    <figure ref={sheet} className={inView ? "sheet in-view" : "sheet"} id="bench" aria-labelledby="bench-title">
      <div className="sheet-bar">
        <div>
          <span className="tb-v" id="bench-title">Live bench</span>
          <span className="tb-note">{SIMULATED}</span>
        </div>
        <div className="rev-cell">
          <span className="sr-only" id="rev-label">Firmware under test</span>
          <RevSwitch />
        </div>
      </div>
      <div className="drawing">
        <BenchDrawing v={v} press={press} />
        <BenchDrawing compact v={v} press={press} />
      </div>
      <Coach />
      <Rig />
      <p className="sheet-foot">{SIMULATED}</p>
    </figure>
  );
}
