import { Section } from "@/components/site/Section";
import { Highlight } from "./highlight";
import { DOSE_C, DOSE_C_MARKS, DOSE_QNT, DOSE_QNT_MARKS, DOSE_CASES } from "@/content/dose";

function Code({ name, tag, tone, src, marks }: { name: string; tag: string; tone: "bad" | "ok"; src: string; marks: Record<number, string> }) {
  return (
    <figure className={`snip ${tone}`}>
      <header><b>{name}</b><span>{tag}</span></header>
      <pre tabIndex={0}>
        {src.split("\n").map((line, i) => (
          <span key={i} className={marks[i + 1] ? `ln ${marks[i + 1]}` : "ln"}><i>{i + 1}</i><Highlight line={line} /></span>
        ))}
      </pre>
    </figure>
  );
}

/** The healthcare example: a pill dispenser with the same bouncing button. */
export function Dose() {
  return (
    <Section id="dose" className="dose" labelledBy="h-dose">
      <div className="band-head">
        <p className="eyebrow">Same bug, in healthcare</p>
        <h2 id="h-dose">Now the button gives pills.</h2>
        <p>Swap the counter for a pill gate. The same bounce now gives a patient two pills. In healthcare, a count off by one is a double dose. The checker tries the bounce, because the spec says a switch can bounce.</p>
      </div>

      <div className="pair">
        <Code name="Before: main.c" tag="Written by hand" tone="bad" src={DOSE_C} marks={DOSE_C_MARKS} />
        <Code name="After: dose.qnt" tag="The spec. SLOP generates the code." tone="ok" src={DOSE_QNT} marks={DOSE_QNT_MARKS} />
      </div>
      <p className="dose-fix"><b className="bad-t">Before:</b> every edge drops a pill. <b className="ok-t">After:</b> a press counts only once the line stays low 20 ms, and gives one pill at most.</p>

      <div className="cases-real">
        <h3>This happened. More than once.</h3>
        <ul>
          {DOSE_CASES.map((c) => (
            <li key={c.href}>
              <b>{c.when}</b>
              <p>{c.what}</p>
              <a href={c.href} target="_blank" rel="noopener noreferrer">{c.src} ↗</a>
            </li>
          ))}
        </ul>
      </div>
    </Section>
  );
}
