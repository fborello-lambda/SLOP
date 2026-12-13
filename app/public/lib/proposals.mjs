// File changes that the agent proposes in the chat. The agent writes no file. It shows the whole text
// of a file in a fenced block whose first line names the path:
//
//   ```quint file=quint/tank_pump/system_v2.qnt
//   module system_v2 { ... }
//   ```
//
// The page shows the difference to the file on disk, and the backend writes the file only after the
// user presses Apply. The backend checks the path with the same function, so both sides have one rule.

const SPEC = /^quint\/([a-z][a-z0-9_]{0,63})\/[a-z][a-z0-9_]{0,63}\.qnt$/;
// quint/traces holds trace files that `slop trace` writes. No spec lives there.
const RESERVED_SYSTEMS = new Set(['traces']);

/** The paths that Apply can write: slop.toml and the spec files. Generated files are never among them. */
export const ALLOWED_PATHS = 'slop.toml and quint/<system>/<file>.qnt';

export function allowedPath(path) {
  if (typeof path !== 'string') return false;
  if (path === 'slop.toml') return true;
  const m = SPEC.exec(path);
  return m !== null && !RESERVED_SYSTEMS.has(m[1]);
}

const OPEN = /^(`{3,}|~{3,})[ \t]*([^`\n]*)$/;
const FILE = /(?:^|\s)file=(\S+)/;

// The line that closes the block opened at line `i`: only fence characters, at least as many as the opener.
function closeOf(lines, i, fence) {
  for (let j = i + 1; j < lines.length; j++) {
    const l = lines[j].trimEnd();
    if (l.length < fence.length || l[0] !== fence[0]) continue;
    let k = 1;
    while (k < l.length && l[k] === fence[0]) k++;
    if (k === l.length) return j;
  }
  return -1;
}

/**
 * Splits one text of the agent into parts: { kind: 'text', text } and { kind: 'file', path, text }.
 * - A block with no closing fence is text, with all that follows: a cut answer never becomes a file.
 * - A block inside another block is text: an example of the format is no proposal.
 */
export function parseProposals(text) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  const parts = [];
  let plain = [];
  const flush = () => {
    const t = plain.join('\n').trim();
    if (t) parts.push({ kind: 'text', text: t });
    plain = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const open = OPEN.exec(lines[i].trimEnd());
    if (!open) {
      plain.push(lines[i]);
      continue;
    }
    const end = closeOf(lines, i, open[1]);
    if (end === -1) {
      plain.push(...lines.slice(i));
      break;
    }
    const path = FILE.exec(open[2])?.[1];
    if (!path) {
      // A plain code block stays text, with every line in it.
      plain.push(...lines.slice(i, end + 1));
      i = end;
      continue;
    }
    flush();
    const body = lines.slice(i + 1, end);
    parts.push({ kind: 'file', path, text: body.length ? `${body.join('\n')}\n` : '' });
    i = end;
  }
  flush();
  return parts;
}
