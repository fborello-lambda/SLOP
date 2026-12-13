import { Chip } from "./Chip";

const BOARDS: { id: string; fw: string; level: string; state: "ok" | "bad"; note: string }[] = [
  { id: "7c:df:a1:3e", fw: "9c41d7", level: "Real hardware", state: "ok", note: "3 of 3 traces pass" },
  { id: "7c:df:a1:52", fw: "9c41d7", level: "Dev board", state: "ok", note: "3 of 3 traces pass" },
  { id: "7c:df:a1:9b", fw: "b03e11", level: "Real hardware", state: "bad", note: "Untested firmware. Pull it." },
];

/** Every board the bench proved, in one place. A sketch of the planned database. */
export function Registry() {
  return (
    <div className="registry">
      <h3>Every board, on record. <Chip>planned</Chip></h3>
      <p>
        Each test report goes into one database, keyed by the chip ID. You can look up any board: which spec, which firmware, which tests it passed on the bench, and at which level.
        When a bug shows up, you know which boards run the bad firmware, and you pull those.
      </p>
      <table>
        <caption className="sr-only">Example board records</caption>
        <thead><tr><th scope="col">Chip ID</th><th scope="col">Firmware</th><th scope="col">Tested on</th><th scope="col">Result</th></tr></thead>
        <tbody>
          {BOARDS.map((b) => (
            <tr key={b.id} className={b.state}><td>{b.id}</td><td>{b.fw}</td><td>{b.level}</td><td>{b.note}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
