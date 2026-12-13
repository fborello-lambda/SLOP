const FIELDS: [string, string][] = [
  ["Board", "controller"],
  ["Chip ID", "7c:df:a1:··:··:··"],
  ["Spec hash", "42e0b0··"],
  ["Firmware hash", "9c41d7··"],
  ["Invariant", "safe"],
  ["Traces replayed", "3 of 3"],
];

/** A sketch of the signed report. The values are examples and the stamp says so. */
export function Report() {
  return (
    <figure className="report" aria-labelledby="rep-t">
      <header><b id="rep-t">Test report</b><span>Sketch. Example values, format not final.</span></header>
      <dl>
        {FIELDS.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
        <div className="wide"><dt>Signature</dt><dd>Ed25519, by the server</dd></div>
      </dl>
      <span className="stamp">Example</span>
    </figure>
  );
}
