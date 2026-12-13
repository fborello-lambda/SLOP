"use client";

import { useBench } from "./BenchProvider";

/** Which firmware is on the board. It is outlined when the page suggests trying the other one. */
export function RevSwitch() {
  const { v, setRev, revB } = useBench();
  return (
    <div className={v.offer ? "rev nudge" : "rev"} id="rev" role="radiogroup" aria-labelledby="rev-label">
      <label>
        <input type="radio" name="rev" value="A" checked={v.rev === "A"} onChange={() => setRev("A")} />
        <span><b>Rev A</b>main.c, written by hand</span>
      </label>
      <label>
        <input ref={revB} type="radio" name="rev" value="B" checked={v.rev === "B"} onChange={() => setRev("B")} />
        <span><b>Rev B</b>follows the spec</span>
      </label>
    </div>
  );
}
