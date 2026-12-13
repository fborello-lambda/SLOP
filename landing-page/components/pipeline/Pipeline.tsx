import { Section } from "@/components/site/Section";
import { COMMANDS, chip } from "@/content/commands";
import { Chip } from "./Chip";
import { Limits } from "./Limits";
import { Report } from "./Report";
import { Steps } from "./Steps";

const CHECK = COMMANDS.find((c) => c.cmd === "slop check")!;

/** The four stages, what runs today, the demo, and the limits. */
export function Pipeline() {
  return (
    <Section id="pipeline" className="pipe" labelledBy="h-pipe">
      <div className="band-head">
        <h2 id="h-pipe">From one rule to a signed report.</h2>
        <p>Each board gets logic generated from the spec, and a signed report of what was tested. An agent can write the spec and the glue code. It never writes the safety logic.</p>
      </div>

      <p className="chip-key"><span><Chip on>runs today</Chip> works on the repo&apos;s demo.</span> <span><Chip>planned</Chip> is not built yet.</span></p>
      <Steps />

      <div className="proof">
        <div className="demo">
          <h3>The demo is a tank and a pump. <Chip on={CHECK.runs}>{chip(CHECK)}</Chip></h3>
          <p>A tank, a cistern and a controller on a radio link. In the first spec the controller trusts the last tank reading forever: silence the tank while the pump runs, and it overflows. The second spec stops the pump when the tank or the cistern reading is older than 3 s, and the same check must find no breaking run.</p>
        </div>
        <Report />
      </div>

      <Limits />
    </Section>
  );
}
