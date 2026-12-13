import { Bench } from "@/components/bench/Bench";
import { BenchProvider } from "@/components/bench/BenchProvider";
import { ReplayButton } from "@/components/bench/ReplayButton";
import { SlopButton } from "@/components/site/SlopButton";

/** The first screen: the claim on the left, the bench the visitor can break on the right. */
export function Hero({ appUrl }: { appUrl: string }) {
  return (
    <section className="hero" aria-labelledby="h-hero">
      <div className="wrap">
        <BenchProvider>
          <div className="hero-copy">
            <h1 id="h-hero">This firmware passed all its tests.<br />It fails at 02:13.</h1>
            <p className="lede">Tests check the cases you thought of. SLOP starts from one rule your system must never break. It searches for a run that breaks the rule, then generates the firmware logic from your spec.</p>
            <div className="actions">
              <SlopButton href={appUrl} id="slop-launch" />
              <ReplayButton />
            </div>
          </div>
          <Bench />
        </BenchProvider>
      </div>
    </section>
  );
}
