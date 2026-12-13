import { COMMANDS, chip } from "@/content/commands";
import type { Stage } from "@/content/commands";
import { Chip } from "./Chip";

/** One stage of the pipeline: its letter, what happens in it, and the commands for it with their chips. */
function Step({ name, about }: { name: Stage; about: string }) {
  return (
    <li>
      <h3><b>{name[0]}</b>{name.slice(1)}</h3>
      <p>{about}</p>
      <ul className="cmds">
        {COMMANDS.filter((c) => c.stage === name).map((c) => (
          <li key={c.cmd}>
            <code>{c.cmd}{c.flag && <> <span className="nw">{c.flag}</span></>}</code>
            <Chip on={c.runs}>{chip(c)}</Chip>
          </li>
        ))}
      </ul>
    </li>
  );
}

export function Steps() {
  return (
    <ol className="steps">
      <Step name="Spec" about="You write what must never happen, in Quint by hand or in the app with an agent. The checker searches for a run that breaks it, and saves it. A Lean proof of one controller rule is in beta." />
      <Step name="Logic" about="A generator turns each board's part of the spec into C or Rust logic and a state diagram. The firmware is built around it and booted in an emulator. A custom board gets its pin map from its KiCad netlist." />
      <Step name="Observe" about="The run that broke the old logic is replayed on the new one: first on your laptop, then on the real boards, with a bench board that can drop a message or cut a board's power." />
      <Step name="Prove" about="Each board gets a signed report: spec hash, firmware hash, chip ID, trace results. It says what was tested. It does not prove the firmware is safe. An update over the serial cable that was not tested turns the report red." />
    </ol>
  );
}
