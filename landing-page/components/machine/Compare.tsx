"use client";

// The two state machines under one bar, and the run that moves the hatched box in both.

import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { TRACES } from "@/content/traces";
import { StateDiagram } from "./StateDiagram";
import { TraceTable } from "./TraceTable";

/** Where the bar rests, in percent: in the gap between Idle and Alarm. */
const REST = 62;
const LAST = 2;

const said = (n: number) => (n >= 99 ? "Rev A only" : n <= 1 ? "Rev B only" : `Rev A on the left ${n} percent, Rev B on the right`);

export function Compare() {
  const [trace, setTrace] = useState(0);
  const [row, setRow] = useState(LAST);
  // null until the page runs in a browser: the stylesheet places the bar until then.
  const [cut, setCut] = useState<number | null>(null);
  const [touched, setTouched] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  // The sweep that is running. Touching the bar moves this on, and the sweep stops.
  const sweep = useRef(0);
  const before = useRef(REST);
  // The run that is playing by itself. Picking a row or a run moves this on, and it stops.
  const play = useRef(0);

  const touch = () => {
    sweep.current += 1;
    setTouched(true);
  };

  useEffect(() => {
    const narrow = matchMedia("(max-width: 820px)");
    const fit = () => setCut(narrow.matches ? 100 : REST);
    const onResize = () => {
      touch();
      fit();
    };
    narrow.addEventListener("change", onResize);

    // First time the drawing is seen: show all of Rev A, pull the bar back to its rest position,
    // then step through the run so the hatched box moves.
    let io: IntersectionObserver | undefined;
    const timers: ReturnType<typeof setTimeout>[] = [];
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || !stage.current) {
      fit();
    } else {
      const wide = !narrow.matches;
      if (wide) setCut(100);
      else fit();
      const id = sweep.current;
      const run = play.current;
      io = new IntersectionObserver(
        (entries) => {
          if (!entries.some((e) => e.isIntersecting)) return;
          io?.disconnect();
          const t0 = performance.now() + 500;
          const frame = (now: number) => {
            if (id !== sweep.current) return; // the visitor already moved the bar
            const p = Math.min(1, Math.max(0, (now - t0) / 1300));
            setCut(Math.round(100 - (100 - REST) * (1 - Math.pow(1 - p, 3))));
            if (p < 1) requestAnimationFrame(frame);
          };
          if (wide) requestAnimationFrame(frame);
          for (let i = 0; i <= LAST; i++) {
            timers.push(setTimeout(() => {
              if (run === play.current) setRow(i);
            }, (wide ? 1900 : 500) + 1250 * i));
          }
        },
        { threshold: wide ? 0.6 : 0.35 },
      );
      io.observe(stage.current);
    }
    return () => {
      narrow.removeEventListener("change", onResize);
      io?.disconnect();
      timers.forEach(clearTimeout);
      sweep.current += 1;
      play.current += 1;
    };
  }, []);

  const n = cut ?? REST;
  const now = TRACES[trace].rows[row];
  const was = row > 0 ? TRACES[trace].rows[row - 1] : undefined;
  const stamp = `${trace}-${row}`;
  // Rev A is stuck where the two revisions part: it stays put and the spec says it should have moved.
  const built = { from: was?.a[0], stuck: now.bad ? ((trace + 1) as 1 | 2) : undefined, stamp };
  const spec = { from: was?.b[0], stamp };
  const pickRow = (to: number) => {
    play.current += 1;
    setRow(to);
  };
  const pick = (to: number) => {
    touch();
    setCut(to);
  };

  return (
    <figure
      className={touched ? "compare touched" : "compare"}
      id="compare"
      aria-label="State diagram comparison: Rev A, what main.c does, and Rev B, what the spec says"
      style={cut === null ? undefined : ({ "--cut": `${cut}%` } as CSSProperties)}
    >
      <figcaption className="legend">
        <span>
          <svg viewBox="0 0 30 16" aria-hidden="true">
            <defs>
              <pattern id="lg-h" width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path className="m-hatch" d="M0 0v6" /></pattern>
            </defs>
            <rect x={1.5} y={1.5} width={27} height={13} rx={3} fill="url(#lg-h)" stroke="currentColor" strokeWidth={2.4} />
          </svg>
          Where the machine is now
        </span>
        <span>
          <svg viewBox="0 0 30 16" aria-hidden="true"><path d="M1 8h28" fill="none" stroke="var(--bp-red)" strokeWidth={1.8} strokeDasharray="6 5" /></svg>
          A move the code lacks
        </span>
        <span>
          <svg viewBox="0 0 30 16" aria-hidden="true"><path d="M15 1l9 14H6z" fill="none" stroke="currentColor" strokeWidth={1.3} strokeLinejoin="round" /></svg>
          A move added in Rev B
        </span>
      </figcaption>
      <div className="pick" role="group" aria-label="Which machine to show">
        <button type="button" data-cut="100" aria-pressed={n >= 50} onClick={() => pick(100)}>Rev A</button>
        <button type="button" data-cut="0" aria-pressed={n < 50} onClick={() => pick(0)}>Rev B</button>
      </div>
      <div className="stage" ref={stage}>
        <StateDiagram id="m-before" side="built" live={now.a[0]} move={built} />
        <StateDiagram id="m-before-compact" side="built" live={now.a[0]} move={built} compact />
        <div className="after">
          <StateDiagram id="m-after" side="spec" live={now.b[0]} move={spec} />
          <StateDiagram id="m-after-compact" side="spec" live={now.b[0]} move={spec} compact />
        </div>
        <div className="handle" aria-hidden="true">
          <i><svg viewBox="0 0 20 20"><path d="M8 5.5v9L1.5 10zM12 5.5v9l6.500 -4.500z" fill="currentColor" /></svg></i>
          <b>drag</b>
        </div>
        <input
          type="range" id="cut" min={0} max={100} step={1} value={n}
          aria-label="Reveal: Rev A on the left, Rev B on the right" aria-valuetext={said(n)}
          onChange={(e) => pick(Number(e.target.value))}
          onPointerDown={() => {
            before.current = n;
            touch();
          }}
          // a vertical swipe that started on the bar is a scroll
          onPointerCancel={() => setCut(before.current)}
        />
      </div>
      <div className="trace">
        <div className="trace-copy">
          <h3>Same inputs, two results.</h3>
          <p className="muted">Pick a row to move both machines to that moment.</p>
          <div className="seg" role="group" aria-label="Which run to show">
            {TRACES.map((t, i) => (
              <button
                key={t.name} type="button" data-trace={i} aria-pressed={i === trace}
                onClick={() => {
                  play.current += 1;
                  setTrace(i);
                  setRow(LAST);
                }}
              >
                {t.name}
              </button>
            ))}
          </div>
        </div>
        <TraceTable trace={TRACES[trace]} row={row} onPick={pickRow} />
      </div>
    </figure>
  );
}
