import { Section } from "@/components/site/Section";
import { CONTROLLER_QNT, CONTROLLER_QNT_MARKS, MAIN_C, MAIN_C_MARKS } from "@/content/listings";
import { Listing, Note } from "./Listing";
import { QuintCheck } from "./QuintCheck";

/** Why a spec: the rule, the check that searches for a run that breaks it, and the two versions side by side. */
export function SpecSection() {
  return (
    <Section id="spec" className="spec" labelledBy="h-spec">
      <div className="band-head split">
        <div>
          <h2 id="h-spec">The code says what the board does. A spec says what it must do.</h2>
          <p>Rev A has a branch for each case its author thought of. Heat at night was not one. A spec states the rule first, so a missing line shows up as a broken rule.</p>
        </div>
        <dl className="versus">
          <div><dt>Unit tests</dt><dd>check the cases you wrote.</dd></div>
          <div><dt>Bench tests</dt><dd>run the scenarios you scripted.</dd></div>
          <div><dt>A spec and a checker</dt><dd>search for a run that breaks your rule. You keep the other two.</dd></div>
        </dl>
      </div>

      <div className="check">
        <div className="check-copy">
          <h3>The rule. SLOP calls it an invariant.</h3>
          <pre className="inv">
            <span className="c">{"// hot always sounds the buzzer"}</span>
            {"\nval safe = temp_now > 60 implies out.buzzer"}
          </pre>
          <p>Quint, a spec language with a checker, runs the model 10,000 times with random light, heat and key presses. For Rev A it finds a run that breaks the rule. For the spec it finds none.</p>
          <p className="muted">Finding none is a search result, not a proof. Rev A&apos;s model here is main.c retyped in Quint by hand.</p>
        </div>
        <QuintCheck />
      </div>

      <div className="sub">
        <h3>The two versions, side by side.</h3>
        <p>A spec is the logic plus the rule it must keep. Rev A has only the logic.</p>
      </div>
      <div className="pair">
        <Listing name="main.c" id="l-c" codeId="code-c" about="Rev A. Written by hand, tested by hand." source={MAIN_C} marks={MAIN_C_MARKS}>
          <Note tone="bad" n={1} lines="Lines 15 to 17.">In NIGHT the code checks the light and nothing else. A hot night changes no state.</Note>
          <Note tone="bad" n={2} lines="Lines 18 to 20.">ALARM has no exit. The key is never read.</Note>
        </Listing>
        <Listing name="controller.qnt" id="l-q" codeId="code-q" about="The spec. Rev B follows it." source={CONTROLLER_QNT} marks={CONTROLLER_QNT_MARKS}>
          <Note tone="ok" n={1} lines="Line 14.">Heat is checked first, before the mode is looked at.</Note>
          <Note tone="ok" n={2} lines="Lines 16 and 17.">The key clears the alarm, once it has cooled.</Note>
        </Listing>
      </div>
    </Section>
  );
}
