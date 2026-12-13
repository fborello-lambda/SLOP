import type { ReactNode } from "react";
import type { LineMarks } from "@/content/listings";
import { Ok, Tri } from "./marks";

const KEYWORD = /\b(module|type|pure|val|def|if|else|match|enum|static|int|void|switch|case|break|bool)\b/;

/** One line of source: keywords in bold, the comment in the second ink. */
function Code({ line }: { line: string }) {
  const at = line.indexOf("//");
  const code = at < 0 ? line : line.slice(0, at);
  const comment = at < 0 ? "" : line.slice(at);
  // split() with a capture group puts the keywords at the odd positions
  const parts = code.split(KEYWORD).map((part, i) => (i % 2 ? <span key={i} className="kw">{part}</span> : part));
  return (
    <span>
      {parts}
      {comment && <span className="c">{comment}</span>}
      {!line && " "}
    </span>
  );
}

interface Props {
  /** The file name, shown as the title. */
  name: string;
  /** Element id of the title. */
  id: string;
  /** Element id of the source. */
  codeId: string;
  about: string;
  source: string;
  marks: LineMarks;
  /** The notes under the listing, one per numbered mark. */
  children: ReactNode;
}

/** A source listing with line numbers, marked lines and the reviewer's notes under it. */
export function Listing({ name, id, codeId, about, source, marks, children }: Props) {
  return (
    <figure className="listing" aria-labelledby={id}>
      <header><b id={id}>{name}</b><span>{about}</span></header>
      <pre id={codeId} tabIndex={0} role="region" aria-label={`${name} source`}>
        {source.split("\n").map((line, i) => {
          const mark = marks[i + 1];
          const Mark = mark?.tone === "bad" ? Tri : Ok;
          return (
            <span key={i} className={mark ? `ln ${mark.tone}` : "ln"}>
              <i>{i + 1}</i>
              <Code line={line} />
              {mark?.n !== undefined && <Mark n={mark.n} />}
            </span>
          );
        })}
      </pre>
      <ul className="notes">{children}</ul>
    </figure>
  );
}

/** A note under a listing. `lines` names the lines it is about. */
export function Note({ tone, n, lines, children }: { tone: "bad" | "ok"; n: number; lines: string; children: ReactNode }) {
  const Mark = tone === "bad" ? Tri : Ok;
  return (
    <li>
      <Mark n={n} />
      <span><b className={tone === "bad" ? "bad-t" : "ok-t"}>{lines}</b> {children}</span>
    </li>
  );
}
