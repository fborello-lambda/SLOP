import { Section } from "@/components/site/Section";
import { Compare } from "./Compare";

/** The one blueprint sheet: main.c drawn as a state machine, next to the machine the spec describes. */
export function MachineSection() {
  return (
    <Section id="machine" className="blue" labelledBy="h-machine">
      <div className="band-head">
        <h2 id="h-machine">Draw main.c as a state machine. Two arrows are missing.</h2>
        <p>Nobody drew Rev A, so nobody saw what it leaves out. SLOP draws each board from its spec. <span className="wide-only">Drag the bar to compare the two.</span></p>
      </div>
      <Compare />
    </Section>
  );
}
