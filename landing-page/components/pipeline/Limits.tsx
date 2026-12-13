import { LIMITS } from "@/content/limits";

/** Where the checking stops. */
export function Limits() {
  return (
    <div className="limits">
      <div className="band-head">
        <h2>What a pass does not mean.</h2>
        <p>A tool that checks safety has to say where its checking stops.</p>
      </div>
      <ul>
        {LIMITS.map((limit) => <li key={limit}>{limit}</li>)}
      </ul>
    </div>
  );
}
