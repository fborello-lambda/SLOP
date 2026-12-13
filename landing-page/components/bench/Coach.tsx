"use client";

import { useEffect, useRef, useState } from "react";
import { useBench } from "./BenchProvider";

/** The strip under the drawing: the mode, what just happened, and the one next step. */
export function Coach() {
  const { v, setRev, revB } = useBench();
  const { tone, lead, rest } = v.coach;

  // Announce a new lead sentence once.
  const [spoken, setSpoken] = useState("");
  const last = useRef<string | null>(null);
  useEffect(() => {
    const gist = lead.trim();
    if (gist === last.current) return;
    last.current = gist;
    setSpoken(`${lead} ${rest}`);
  }, [lead, rest]);

  const tryRevB = () => {
    setRev("B");
    revB.current?.focus({ preventScroll: true });
  };

  return (
    <>
      <div className={tone ? `coach ${tone}` : "coach"} id="coach">
        <span className="mode" id="mode">{v.off ? "BOOT" : `COUNT ${v.count}`}</span>
        <p id="coach-text"><b>{lead}</b> {rest}</p>
        <div className="coach-acts">
          <button className="act" id="coach-act" type="button" hidden={!v.offer} onClick={tryRevB}>Try the same press on Rev B</button>
          <a className="act" id="coach-next" href="#dose" hidden={!v.solved}>See the spec that fixed it</a>
        </div>
      </div>
      <p className="sr-only" role="status" id="coach-sr">{spoken}</p>
    </>
  );
}
