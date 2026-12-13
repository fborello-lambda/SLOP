import type { Trace } from "@/content/traces";

// drawn marks, not font glyphs: a cross where Rev A goes wrong, a tick where Rev B does what the spec says
const Cross = () => <svg className="gl" viewBox="0 0 14 14" role="img" aria-label="wrong"><path d="M2.5 2.5l9 9m0 -9l-9 9" /></svg>;
const Tick = () => <svg className="gl" viewBox="0 0 14 14" role="img" aria-label="as the spec says"><path d="M1.5 7.5l4 4.5l7 -10" /></svg>;

/** The rows of one run. Picking a row moves the hatched box in both diagrams. */
export function TraceTable({ trace, row, onPick }: { trace: Trace; row: number; onPick: (row: number) => void }) {
  return (
    <table>
      <caption className="sr-only">The same inputs fed to Rev A and Rev B</caption>
      <thead>
        <tr><th scope="col">Time</th><th scope="col">Light</th><th scope="col">Temp</th><th scope="col">Key</th><th scope="col">Rev A</th><th scope="col">Rev B</th></tr>
      </thead>
      <tbody id="trace-rows">
        {trace.rows.map((x, i) => (
          <tr key={x.t} className="row" data-row={i} aria-current={i === row ? "true" : undefined} onClick={() => onPick(i)}>
            <td><button type="button">{x.t}</button></td>
            <td data-l="light"><span>{x.light}</span></td>
            <td data-l="temp"><span>{`${x.temp} °C`}</span></td>
            <td data-l="key"><span>{x.key ? "pressed" : "no"}</span></td>
            <td data-l="Rev A"><span className={x.bad ? "x" : undefined}>{`${x.a[0]}, ${x.a[1]}`}{x.bad && <Cross />}</span></td>
            <td data-l="Rev B"><span className={x.bad ? "v" : undefined}>{`${x.b[0]}, ${x.b[1]}`}{x.bad && <Tick />}</span></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
