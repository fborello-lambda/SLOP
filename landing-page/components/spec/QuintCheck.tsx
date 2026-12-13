"use client";

// The recorded Quint output, printed line by line like a terminal. Two tabs: Rev A and the spec.

import { Fragment, useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { CHECKS } from "@/content/quint-output";

const IDS = ["tab-v1", "tab-v2"];

export function QuintCheck() {
  const [which, setWhich] = useState(0);
  // how many lines are printed so far
  const [shown, setShown] = useState(CHECKS[0].lines.length);
  const [spoken, setSpoken] = useState("");
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const out = useRef<HTMLPreElement>(null);
  // The print-out that is running. A new one moves this on, and the old one stops.
  const run = useRef(0);
  const touched = useRef(false);

  function play(to: number, animate: boolean) {
    const { lines, summary } = CHECKS[to];
    const id = ++run.current;
    const done = () => {
      if (touched.current) setSpoken(summary);
    };
    setWhich(to);
    if (!animate || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(lines.length);
      done();
      return;
    }
    let n = 1;
    setShown(n);
    const next = () => {
      if (id !== run.current) return;
      n += 1;
      setShown(n);
      if (n >= lines.length) return done();
      // the checker takes a moment before its verdict
      const verdict = /violation|\[ok\]/.test(lines[n][1]);
      setTimeout(next, verdict ? (to === 0 ? 500 : 1100) : 70);
    };
    setTimeout(next, 350);
  }

  // Print Rev A's check once, the first time the output is seen.
  useEffect(() => {
    const pre = out.current;
    if (!pre) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        if (!touched.current) play(0, true);
      },
      { threshold: 0.6 },
    );
    io.observe(pre);
    return () => {
      io.disconnect();
      run.current += 1;
    };
  }, []);

  const choose = (to: number) => {
    touched.current = true;
    play(to, true);
  };
  const onKeyDown = (e: KeyboardEvent, i: number) => {
    const to = { ArrowRight: 1 - i, ArrowLeft: 1 - i, Home: 0, End: 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    tabs.current[to]?.focus();
    choose(to);
  };

  return (
    <div className="printout">
      <div className="tabs" role="tablist" aria-label="Which model to check">
        {CHECKS.map((check, i) => (
          <button
            key={check.tab}
            ref={(node) => {
              tabs.current[i] = node;
            }}
            role="tab" id={IDS[i]} type="button" aria-controls="check-out"
            aria-selected={i === which} tabIndex={i === which ? 0 : -1}
            onClick={() => choose(i)} onKeyDown={(e) => onKeyDown(e, i)}
          >
            {check.tab}<small>{check.model}</small>
          </button>
        ))}
      </div>
      <pre ref={out} id="check-out" role="tabpanel" tabIndex={0} aria-labelledby={IDS[which]}>
        {CHECKS[which].lines.slice(0, shown).map(([ink, text], i) => (
          <Fragment key={i}>
            {i > 0 && "\n"}
            <span className={ink || undefined}>{text}</span>
          </Fragment>
        ))}
      </pre>
      <p className="sr-only" role="status" id="check-sr">{spoken}</p>
      <footer>Recorded output of Quint 0.35.0, trimmed, replayed here. Nothing runs in your browser.</footer>
    </div>
  );
}
