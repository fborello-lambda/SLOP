import { Section } from "@/components/site/Section";

const CASES: { device: string; risk: string; rule: string }[] = [
  { device: "Pill dispenser", risk: "One bouncing press gives two pills.", rule: "One press gives at most one pill." },
  { device: "Medicine fridge", risk: "The sensor goes quiet. The screen still says 4 °C.", rule: "No fresh reading in 60 s raises the alarm." },
  { device: "Bed-exit alarm", risk: "A nurse mutes it. It never turns back on.", rule: "A muted alarm re-arms within 5 minutes." },
  { device: "Infusion pump", risk: "A retry after a fault doubles the flow.", rule: "Never more than the prescribed volume per hour." },
];

/** The pitch: hardware goes custom, and healthcare is where a bug hurts a person. */
export function Why() {
  return (
    <Section id="why" className="why" labelledBy="h-why">
      <div className="band-head">
        <h2 id="h-why">Hardware is the future. Don&apos;t ship slop.<br />Build it with SLOP.</h2>
        <p>Soon every clinic, ward and patient will want a device made for them. Cheap boards and AI make that easy to build. They also make it easy to ship a bug, and in healthcare a bug hurts a person. SLOP proves the rule holds before the device ships.</p>
      </div>
      <ul className="cases">
        {CASES.map((c) => (
          <li key={c.device}>
            <h3>{c.device}</h3>
            <p className="risk">{c.risk}</p>
            <p className="rule"><span>Rule</span>{c.rule}</p>
          </li>
        ))}
      </ul>
    </Section>
  );
}
