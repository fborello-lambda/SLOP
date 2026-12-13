"use client";

import { useBench } from "./BenchProvider";

/** Starts the recorded day again and brings the bench into view. */
export function ReplayButton() {
  const { replay } = useBench();
  const onClick = () => {
    replay();
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById("bench")?.scrollIntoView({ block: "nearest", behavior: calm ? "auto" : "smooth" });
  };
  return <button className="textbtn" id="replay" type="button" onClick={onClick}>Replay both failures</button>;
}
