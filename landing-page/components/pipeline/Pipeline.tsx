import { Section } from "@/components/site/Section";
import { Chip } from "./Chip";
import { Limits } from "./Limits";
import { Registry } from "./Registry";
import { Report } from "./Report";
import { Steps } from "./Steps";

/** The four stages, what runs today, the report, and the limits. */
export function Pipeline() {
  return (
    <Section id="pipeline" className="pipe" labelledBy="h-pipe">
      <div className="band-head">
        <h2 id="h-pipe">From one rule to a signed report.</h2>
        <p>An agent helps write the spec and the glue code. It never writes the safety logic.</p>
      </div>

      <p className="chip-key"><span><Chip on>runs today</Chip> works on the repo&apos;s demo.</span> <span><Chip>planned</Chip> is not built yet.</span></p>
      <Steps />

      <div className="proof">
        <h3>Trace every board.</h3>
        <p>The bench proves each board, one by one. Each board gets its own signed report, tied to its chip ID.</p>
        <Report />
        <Registry />
      </div>

      <Limits />
    </Section>
  );
}
