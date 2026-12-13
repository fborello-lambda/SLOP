import type { BenchView } from "@/lib/bench-state";
import type { InputId, Layout, OutputId } from "./layout";

/**
 * The connections, each with an arrowhead where it ends.
 * A connection that carries a signal has pulses running along it: the two sensors always, the key while it is held,
 * an output while it is on.
 */
export function Wires({ m, v }: { m: Layout; v: BenchView }) {
  const inputs: [InputId, string, boolean][] = [
    ["light", `LIGHT ${v.light}`, true],
    ["temp", `TEMP ${v.temp} °C`, true],
    ["key", v.key ? "KEY PRESSED" : "KEY OPEN", v.key],
  ];
  const outputs: [OutputId, boolean][] = [
    ["strip", v.out.strip],
    ["buzz", v.out.buzzer],
  ];
  const from = m.compact ? m.in.x : m.in.x + m.in.w;
  const right = m.fw.x + m.fw.w;
  const wire = (id: string, x0: number, x1: number, y: number, live: boolean) => (
    <>
      <path className="wire" d={`M${x0} ${y}H${x1 - 8}`} />
      <path className={live ? "flow on" : "flow"} data-id={`w-${id}`} d={`M${x0} ${y}H${x1 - 9}`} />
      <path className="solid" d={`M${x1} ${y}l-9 -4.5v9z`} />
    </>
  );
  return (
    <>
      {inputs.map(([id, label, live]) => {
        const y = m.in.y[id];
        return (
          <g key={id}>
            {wire(id, from, m.fw.x, y, live)}
            {m.compact && <text className="t-net" data-id={`n-${id}`} x={from} y={y - 9}>{label}</text>}
          </g>
        );
      })}
      {outputs.map(([id, live]) => <g key={id}>{wire(id, right, m.out.x, m.out.y[id], live)}</g>)}
    </>
  );
}
