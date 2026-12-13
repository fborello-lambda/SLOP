// The state machine, Rev A and Rev B, on a blueprint.
// Both revisions share one layout, so the bar only reveals what differs.

import type { ReactNode } from "react";
import { cloud } from "@/lib/cloud";
import type { Mode } from "@/lib/sim";

/** "built" is Rev A, what main.c does. "spec" is Rev B, what the spec says. */
export type Side = "built" | "spec";

const SUB: Record<Mode, string> = { Night: "led night", Idle: "led idle", Alarm: "led alarm, buzzer on" };
const CAP: Record<Side, string> = { built: "REV A · main.c", spec: "REV B · the spec" };
const STATES: Mode[] = ["Night", "Idle", "Alarm"];
/** One step of a run: where the machine was, where it is, and a stamp that changes with every step. */
export interface Move {
  from?: Mode;
  /** The machine stayed where it was, and the spec says it should have moved: 1 heat at night, 2 the key. */
  stuck?: 1 | 2;
  stamp: string;
}

/**
 * The trace: one pulse along the arrow the machine just took. It plays once.
 * The stamp is its key, so each step draws a new one.
 */
const Trace = ({ d, stamp }: { d: string | undefined; stamp: string }) =>
  d ? <path key={stamp} className="m-flow" d={d} pathLength={1} /> : null;

/** A revision cloud. It is drawn again when the run gets stuck at it. */
const Cloud = ({ d, redraw, stamp }: { d: string; redraw: boolean; stamp: string }) => (
  <path key={redraw ? stamp : "still"} className={redraw ? "m-cloud draw" : "m-cloud"} d={d} pathLength={1} />
);

const HEADS = { r: "l-10 -4.5v9z", l: "l10 -4.5v9z", u: "l-4.5 10h9z", d: "l-4.5 -10h9z" };

const Head = ({ x, y, dir }: { x: number; y: number; dir: keyof typeof HEADS }) => <path className="m-head" d={`M${x} ${y}${HEADS[dir]}`} />;

const Hatch = ({ id }: { id: string }) => (
  <defs>
    <pattern id={id} width={8} height={8} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <path className="m-hatch" d="M0 0v8" />
    </pattern>
  </defs>
);

/** A state. The one the machine is in is hatched and drawn heavy. */
function State({ name, x, y, w, live, hatch }: { name: Mode; x: number; y: number; w: number; live: boolean; hatch: string }) {
  return (
    <>
      <rect className="m-state" x={x} y={y} width={w} height={84} rx={10} />
      {live && (
        <>
          <rect x={x} y={y} width={w} height={84} rx={10} fill={`url(#${hatch})`} />
          <rect className="m-state live" x={x} y={y} width={w} height={84} rx={10} />
        </>
      )}
      <path className="m-thin" d={`M${x} ${y + 50}h${w}`} />
      <text className="m-name m-halo" x={x + w / 2} y={y + 35} textAnchor="middle">{name.toUpperCase()}</text>
      <text className="m-sub m-halo" x={x + w / 2} y={y + 72} textAnchor="middle">{SUB[name]}</text>
    </>
  );
}

/** Revision triangle. Red with a number: a move the code lacks. With a B: a move added in Rev B. */
const Delta = ({ x, y, n, red = false }: { x: number; y: number; n: ReactNode; red?: boolean }) => (
  <>
    <path className={red ? "m-delta red" : "m-delta"} d={`M${x} ${y - 12}l12 21h-24z`} />
    <text className={red ? "m-red" : undefined} x={x} y={y + 6} textAnchor="middle">{n}</text>
  </>
);

type LabelProps = { x: number; y: number; anchor?: "start" | "middle" | "end"; red?: boolean; children: ReactNode };
const Label = ({ x, y, anchor, red, children }: LabelProps) => (
  <text className={red ? "m-label m-red" : "m-label"} x={x} y={y} textAnchor={anchor}>{children}</text>
);

/** Wide: three states in a row. The bar rests in the gap between Idle and Alarm. */
function Wide({ side, live, move }: { side: Side; live: Mode; move: Move }) {
  const built = side === "built";
  const W = 1000, SW = 170, SY = 112;
  const S: Record<Mode, number> = { Night: 30, Idle: 310, Alarm: 790 };
  const yA = SY + 26, yB = SY + 60, loopY = 290;
  const nR = S.Night + SW, iL = S.Idle, iR = S.Idle + SW, aL = S.Alarm;
  const nx = S.Night + SW / 2, ax = S.Alarm + SW / 2, ix = S.Idle + SW / 2;
  const hatch = `hatch-${side}`;
  const loop = `M${nx} ${SY + 84}V${loopY - 16}a16 16 0 0 0 16 16H${ax - 16}a16 16 0 0 0 16 -16V${SY + 84 + (built ? 0 : 9)}`;
  const edges: Record<string, string | undefined> = {
    "Idle>Night": `M${iL} ${yA}H${nR + 9}`,
    "Night>Idle": `M${nR} ${yB}H${iL - 9}`,
    "Idle>Alarm": `M${iR} ${yA}H${aL - 9}`,
    "Alarm>Idle": built ? undefined : `M${aL} ${yB}H${iR + 9}`,
    "Night>Alarm": built ? undefined : loop,
  };
  return (
    <>
      <Hatch id={hatch} />
      {built
        ? <text className="m-cap" x={28} y={36}>{CAP.built}</text>
        : <text className="m-cap" x={W - 28} y={36} textAnchor="end">{CAP.spec}</text>}
      <circle className="m-head" cx={ix} cy={60} r={6.5} />
      <path className="m-edge" d={`M${ix} 66V${SY - 9}`} />
      <Head x={ix} y={SY} dir="d" />

      <path className="m-edge" d={`M${iL} ${yA}H${nR + 9}`} />
      <Head x={nR} y={yA} dir="l" />
      <Label x={(nR + iL) / 2} y={yA - 10} anchor="middle">light &lt; 300</Label>
      <path className="m-edge" d={`M${nR} ${yB}H${iL - 9}`} />
      <Head x={iL} y={yB} dir="r" />
      <Label x={(nR + iL) / 2} y={yB + 24} anchor="middle">light &gt; 350</Label>
      <path className="m-edge" d={`M${iR} ${yA}H${aL - 9}`} />
      <Head x={aL} y={yA} dir="r" />
      <Label x={722} y={yA - 10} anchor="middle">temp &gt; 60</Label>

      {built ? (
        <>
          <path className="m-miss" d={`M${aL} ${yB}H${iR + 4}`} />
          <Label x={560} y={yB + 24} anchor="middle" red>key ?</Label>
          <Cloud d={cloud(526, yB + 5, 68, 28)} redraw={move.stuck === 2} stamp={move.stamp} />
          <Delta x={503} y={yB + 20} n={2} red />
          <path className="m-miss" d={loop} />
          <Label x={300} y={loopY - 12} anchor="middle" red>temp &gt; 60 ?</Label>
          <Cloud d={cloud(240, loopY - 37, 120, 34)} redraw={move.stuck === 1} stamp={move.stamp} />
          <Delta x={214} y={loopY - 20} n={1} red />
          <Delta x={40} y={336} n={1} red />
          <Label x={62} y={342} red>Night ignores heat.</Label>
          <Delta x={40} y={366} n={2} red />
          <Label x={62} y={372} red>Alarm has no exit.</Label>
        </>
      ) : (
        <>
          <path className="m-edge" d={`M${aL} ${yB}H${iR + 9}`} />
          <Head x={iR} y={yB} dir="l" />
          <Label x={722} y={yB + 24} anchor="middle">key, temp ≤ 60</Label>
          <Delta x={644} y={yB + 18} n="B" />
          <path className="m-edge" d={loop} />
          <Head x={ax} y={SY + 84} dir="u" />
          <Label x={722} y={loopY - 12} anchor="middle">temp &gt; 60</Label>
          <Delta x={660} y={loopY - 18} n="B" />
          <Label x={W - 40} y={372} anchor="end">No breaking run in 10,000 runs.</Label>
        </>
      )}
      <Trace d={edges[`${move.from}>${live}`]} stamp={move.stamp} />
      {STATES.map((n) => <State key={n} name={n} x={S[n]} y={SY} w={SW} live={n === live} hatch={hatch} />)}
    </>
  );
}

/** Narrow: the same machine stacked top to bottom, one revision at a time. */
function Narrow({ side, live, move }: { side: Side; live: Mode; move: Move }) {
  const built = side === "built";
  const X = 20, BW = 200;
  const Y: Record<Mode, number> = { Night: 70, Idle: 250, Alarm: 430 };
  const up = X + 30, down = X + BW - 30, loopX = 414;
  const nB = Y.Night + 84, iT = Y.Idle, iB = Y.Idle + 84, aT = Y.Alarm;
  const hatch = `hatch-c-${side}`;
  const loop = `M${X + BW} ${Y.Night + 26}H${loopX - 16}a16 16 0 0 1 16 16V${Y.Alarm + 10}a16 16 0 0 1 -16 16H${X + BW + (built ? 0 : 9)}`;
  const edges: Record<string, string | undefined> = {
    "Idle>Night": `M${up} ${iT}V${nB + 9}`,
    "Night>Idle": `M${down} ${nB}V${iT - 9}`,
    "Idle>Alarm": `M${down} ${iB}V${aT - 9}`,
    "Alarm>Idle": built ? undefined : `M${up} ${aT}V${iB + 9}`,
    "Night>Alarm": built ? undefined : loop,
  };
  return (
    <>
      <Hatch id={hatch} />
      <text className="m-cap" x={X} y={38}>{CAP[side]}</text>
      <circle className="m-head" cx={X + BW + 56} cy={Y.Idle + 26} r={6.5} />
      <path className="m-edge" d={`M${X + BW + 50} ${Y.Idle + 26}H${X + BW + 9}`} />
      <Head x={X + BW} y={Y.Idle + 26} dir="l" />
      <path className="m-edge" d={`M${up} ${iT}V${nB + 9}`} />
      <Head x={up} y={nB} dir="u" />
      <Label x={up + 9} y={nB + 44}>light &lt; 300</Label>
      <path className="m-edge" d={`M${down} ${nB}V${iT - 9}`} />
      <Head x={down} y={iT} dir="d" />
      <Label x={down + 9} y={nB + 70}>light &gt; 350</Label>
      <path className="m-edge" d={`M${down} ${iB}V${aT - 9}`} />
      <Head x={down} y={aT} dir="d" />
      <Label x={down + 9} y={iB + 70}>temp &gt; 60</Label>
      {built ? (
        <>
          <path className="m-miss" d={`M${up} ${aT}V${iB + 4}`} />
          <Label x={up + 14} y={iB + 44} red>key ?</Label>
          <Cloud d={cloud(up + 6, iB + 24, 62, 28)} redraw={move.stuck === 2} stamp={move.stamp} />
          <Delta x={up + 92} y={iB + 39} n={2} red />
          <path className="m-miss" d={loop} />
          <Label x={loopX - 14} y={Y.Idle + 148} anchor="end" red>temp &gt; 60 ?</Label>
          <Cloud d={cloud(loopX - 122, Y.Idle + 128, 116, 30)} redraw={move.stuck === 1} stamp={move.stamp} />
          <Delta x={loopX - 64} y={Y.Idle + 108} n={1} red />
          <Delta x={X + 14} y={558} n={1} red />
          <Label x={X + 36} y={564} red>Night ignores heat.</Label>
          <Delta x={X + 14} y={590} n={2} red />
          <Label x={X + 36} y={596} red>Alarm has no exit.</Label>
        </>
      ) : (
        <>
          <path className="m-edge" d={`M${up} ${aT}V${iB + 9}`} />
          <Head x={up} y={iB} dir="u" />
          <Label x={up + 9} y={iB + 44}>key, temp ≤ 60</Label>
          <Delta x={up + 132} y={iB + 38} n="B" />
          <path className="m-edge" d={loop} />
          <Head x={X + BW} y={Y.Alarm + 26} dir="l" />
          <Label x={loopX - 12} y={Y.Idle + 148} anchor="end">temp &gt; 60</Label>
          <Delta x={loopX - 50} y={Y.Idle + 112} n="B" />
          <Label x={X} y={564}>No breaking run in 10,000 runs.</Label>
        </>
      )}
      <Trace d={edges[`${move.from}>${live}`]} stamp={move.stamp} />
      {STATES.map((n) => <State key={n} name={n} x={X} y={Y[n]} w={BW} live={n === live} hatch={hatch} />)}
    </>
  );
}

const ABOUT: Record<Side, string> = {
  built: "Rev A: Idle goes to Night when dark and to Alarm when hot. Night only goes back to Idle. Night never reaches Alarm, and Alarm has no exit.",
  spec: "Rev B: every state goes to Alarm when hot, and Alarm returns to Idle when the key is pressed and it has cooled.",
};

/** One revision's diagram. `compact` is the stacked drawing for narrow screens. */
export function StateDiagram({ side, live, move, compact = false, id }: { side: Side; live: Mode; move: Move; compact?: boolean; id: string }) {
  return (
    <svg id={id} className={compact ? "narrow" : "wide"} viewBox={compact ? "0 0 440 616" : "0 0 1000 392"} role="img" aria-label={ABOUT[side]}>
      {compact ? <Narrow side={side} live={live} move={move} /> : <Wide side={side} live={live} move={move} />}
    </svg>
  );
}
