import { Chip } from "@/components/pipeline/Chip";
import { SlopButton } from "@/components/site/SlopButton";
import { COMMANDS, chip } from "@/content/commands";
import { REPO_URL } from "@/content/site";
import { CopyButton } from "./CopyButton";

const COMMANDS_TEXT = `git clone ${REPO_URL}
cd SLOP && pnpm install
cargo run -p slop -- check \\
  --spec quint/tank_pump/system_v1.qnt`;

const CHECK = COMMANDS.find((c) => c.cmd === "slop check")!;

/** The last screen: the SLOP button again, or the first command to run by hand. */
export function Close({ appUrl }: { appUrl: string }) {
  return (
    <section className="close" aria-labelledby="h-close">
      <div className="wrap">
        <div className="close-main">
          <h2 id="h-close">Start with the one sentence your system must never break.</h2>
          <p>Describe your system, state the rule, and see if any run breaks it.</p>
          <SlopButton href={appUrl} big />
        </div>
        <div className="today">
          <div className="today-head">
            <h3>Or run the checker yourself. <Chip on={CHECK.runs}>{chip(CHECK)}</Chip></h3>
            <CopyButton text={COMMANDS_TEXT} target="today-commands" />
          </div>
          <pre id="today-commands" tabIndex={0} role="region" aria-label="Commands to run the checker on the demo">{COMMANDS_TEXT}</pre>
          <p className="muted">Needs Rust 1.94, Node 24 and pnpm. {CHECK.runs ? "It checks" : "Once the checker lands, it will check"} the tank demo&apos;s first spec and must report that <code>safe</code> is violated. <a href={REPO_URL}>Read the source on GitHub.</a></p>
        </div>
      </div>
    </section>
  );
}
