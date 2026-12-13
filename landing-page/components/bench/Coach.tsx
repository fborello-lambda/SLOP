"use client";

import { useEffect, useRef, useState } from "react";
import { useBench } from "./BenchProvider";

/** The strip under the drawing: the mode, what just happened, and the one next step. */
export function Coach() {
  const { v, setRev, revB } = useBench();
  const { tone, lead, rest } = v.coach;

  // Announce a new lead sentence, but not the numbers that change while the recorded night replays.
  const [spoken, setSpoken] = useState("");
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (v.time) return;
    const gist = lead.replace(/\d+ °C/, "").trim();
    if (gist === last.current) return;
    last.current = gist;
    setSpoken(`${lead} ${rest}`);
  }, [lead, rest, v.time]);

  const tryRevB = () => {
    setRev("B");
    revB.current?.focus({ preventScroll: true });
  };

  return (
    <>
      <div className={tone ? `coach ${tone}` : "coach"} id="coach">
        <span className="mode" id="mode">{v.mode.toUpperCase()}</span>
        <p id="coach-text"><b>{lead}</b> {rest}</p>
        <div className="coach-acts">
          <span className="coach-hint" hidden={!v.playing}>Recorded run. Move a slider to take over.</span>
          <button className="act" id="coach-act" type="button" hidden={!v.offer} onClick={tryRevB}>Try the same inputs on Rev B</button>
          <a className="act" id="coach-next" href="#machine" hidden={!v.solved}>See why: the state machine</a>
        </div>
      </div>
      <p className="sr-only" role="status" id="coach-sr">{spoken}</p>
    </>
  );
}
