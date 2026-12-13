"use client";

// The bench in the hero: one state for the drawing, the strip under it, the controls,
// and the "Replay both failures" button in the copy next to it.

import { createContext, useContext, useEffect, useMemo, useReducer, useRef } from "react";
import type { ReactNode, RefObject } from "react";
import { NIGHT_LIGHT, START, reduce, view } from "@/lib/bench-state";
import type { BenchState, BenchView } from "@/lib/bench-state";
import type { Rev } from "@/lib/sim";

interface Bench {
  v: BenchView;
  setLight(light: number): void;
  setTemp(temp: number): void;
  keyDown(): void;
  keyUp(): void;
  /** Restart the firmware: it begins again in Idle. */
  reboot(): void;
  /** Flash the other revision. New firmware starts from its initial state. */
  setRev(rev: Rev): void;
  /** Replay the recorded day: an alarm the key cannot clear, then a hot night with no alarm. */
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FRESH = { mode: "Idle", keyTried: false, cleared: false, missed: false } as const;

export function BenchProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reduce, START);
  // The replay that is running. Any input from the visitor moves this on, and the replay stops.
  const script = useRef(0);
  const revB = useRef<HTMLInputElement>(null);

  const actions = useMemo(() => {
    const set = (patch: Partial<BenchState>) => dispatch({ type: "set", patch });
    const user = (patch: Partial<BenchState>) => {
      script.current += 1;
      set({ ...patch, time: "", note: "", playing: false });
    };

    const ramp = (id: number, key: "light" | "temp", from: number, to: number, ms: number, snap = 1) =>
      new Promise<void>((done) => {
        const t0 = performance.now();
        const frame = () => {
          if (id !== script.current) return done();
          const p = Math.min(1, (performance.now() - t0) / ms);
          const eased = 1 - Math.pow(1 - p, 3);
          set({ [key]: p >= 1 ? to : Math.round((from + (to - from) * eased) / snap) * snap });
          if (p >= 1) return done();
          requestAnimationFrame(frame);
        };
        frame();
      });

    /**
     * The recorded day, in two parts. Afternoon: it gets hot, the alarm sounds, it cools, the key is pressed
     * and nothing happens. Then a reboot, dusk, and heat at 02:13 with the buzzer silent.
     */
    async function day() {
      const id = ++script.current;
      const stopped = async (ms: number) => {
        await sleep(ms);
        return id !== script.current;
      };
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
        set({ ...START, light: NIGHT_LIGHT, mode: "Night", temp: 71, time: "02:13" });
        return;
      }
      set({ ...START, time: "14:05", note: "A warm afternoon.", playing: true });
      if (await stopped(350)) return;
      await ramp(id, "temp", START.temp, 64, 700);
      set({ note: "As designed." });
      if (await stopped(800)) return;
      set({ time: "14:09", note: "The key should clear the alarm." });
      await ramp(id, "temp", 64, 31, 600);
      if (await stopped(500)) return;
      set({ time: "14:10", key: true });
      if (await stopped(1700)) return;
      set({ key: false });
      if (await stopped(400)) return;
      set({ ...FRESH, time: "18:10", note: "Rebooted." });
      if (await stopped(700)) return;
      set({ time: "21:30", note: "As designed, so far." });
      await ramp(id, "light", START.light, NIGHT_LIGHT, 800, 25);
      if (await stopped(700)) return;
      set({ time: "02:13" });
      await ramp(id, "temp", 31, 71, 900);
      if (id === script.current) set({ playing: false });
    }

    return {
      setLight: (light: number) => user({ light, cleared: false }),
      setTemp: (temp: number) => user({ temp, cleared: false }),
      keyDown: () => user({ key: true }),
      keyUp: () => dispatch({ type: "keyUp" }),
      reboot: () => user(FRESH),
      setRev: (rev: Rev) => user({ rev, ...FRESH }),
      replay: () => void day(),
    };
  }, []);

  // The page opens on the recorded day.
  useEffect(() => {
    const running = script;
    actions.replay();
    return () => {
      running.current += 1;
    };
  }, [actions]);

  // The firmware loop: one step every 250 ms, paused while the tab is hidden.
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
