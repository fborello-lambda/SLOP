"use client";

// The bench in the hero: one state for the drawing, the strip under it, the controls,
// and the "Replay the press" button in the copy next to it.

import { createContext, useContext, useEffect, useMemo, useReducer, useRef } from "react";
import type { ReactNode, RefObject } from "react";
import { START, reduce, view } from "@/lib/bench-state";
import type { BenchState, BenchView } from "@/lib/bench-state";
import type { Rev } from "@/lib/sim";

interface Bench {
  v: BenchView;
  /** The button: press and release. */
  keyDown(): void;
  keyUp(): void;
  /** The EN button: restart the board. The count goes back to 0. */
  reboot(): void;
  /** Flash the other revision and replay the press on it. */
  setRev(rev: Rev): void;
  /** Replay the recorded press. */
  replay(): void;
  /** The Rev B radio, so the strip can move focus to it. */
  revB: RefObject<HTMLInputElement | null>;
}

const BenchContext = createContext<Bench | null>(null);

export function useBench(): Bench {
  const bench = useContext(BenchContext);
  if (!bench) throw new Error("useBench needs a <BenchProvider> above it");
  return bench;
}

export function BenchProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reduce, START);
  const revB = useRef<HTMLInputElement>(null);
  const now = useRef(0);
  now.current = state.t;

  const actions = useMemo(() => {
    const fresh = (patch: Partial<BenchState>) =>
      dispatch({ type: "set", patch: { presses: 0, count: 0, key: false, bootLeft: 0, autoAt: now.current + 3, ...patch } });
    return {
      keyDown: () => dispatch({ type: "press" }),
      keyUp: () => dispatch({ type: "release" }),
      reboot: () => dispatch({ type: "reboot" }),
      setRev: (rev: Rev) => fresh({ rev }),
      replay: () => fresh({ rev: "A" }),
    };
  }, []);

  // The page opens on the recorded press.
  useEffect(() => actions.replay(), [actions]);

  // The board loop: one tick every 250 ms, paused while the tab is hidden.
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      timer = setInterval(() => dispatch({ type: "tick" }), 250);
    };
    const onVisibility = () => {
      clearInterval(timer);
      if (!document.hidden) start();
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const bench = useMemo(() => ({ v: view(state), ...actions, revB }), [state, actions]);
  return <BenchContext.Provider value={bench}>{children}</BenchContext.Provider>;
}
