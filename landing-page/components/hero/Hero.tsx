import { Bench } from "@/components/bench/Bench";
import { BenchProvider } from "@/components/bench/BenchProvider";
import { ReplayButton } from "@/components/bench/ReplayButton";
import { SlopButton } from "@/components/site/SlopButton";

/** The first screen: the claim on the left, the bench the visitor can break on the right. */
export function Hero({ appUrl }: { appUrl: string | null }) {
  return (
    <section className="hero" aria-labelledby="h-hero">
      <div className="wrap">
        <BenchProvider>
          <div className="hero-copy">
            <h1 id="h-hero">Press the button once.<br />It counts two.</h1>
            <p className="lede">A real switch bounces for a few milliseconds. The firmware sees two presses. Tests with a clean signal never catch it. SLOP checks the rule your device must never break, like one press, one count, then generates the firmware from it.</p>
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
