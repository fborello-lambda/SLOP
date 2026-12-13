// A line diff for the Apply card: what a proposed file changes on disk. Plain LCS, with the common
// start and end cut off first. It shows a change. It decides nothing.

const MAX_CELLS = 4_000_000;

const linesOf = (text) => {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
};

/** The lines of `after` against `before`: [{ op: ' ' | '-' | '+', text }]. `before` is null for a new file. */
export function lineDiff(before, after) {
  const a = linesOf(before ?? '');
  const b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const am = a.slice(start, a.length - end);
  const bm = b.slice(start, b.length - end);
  const same = (list) => list.map((text) => ({ op: ' ', text }));
  return [...same(a.slice(0, start)), ...middle(am, bm), ...same(a.slice(a.length - end))];
}

function middle(a, b) {
  const all = () => [...a.map((text) => ({ op: '-', text })), ...b.map((text) => ({ op: '+', text }))];
  if (a.length === 0 || b.length === 0 || a.length * b.length > MAX_CELLS) return all();
  // lcs[i][j]: the length of the longest common subsequence of a[i..] and b[j..].
  const w = b.length + 1;
  const lcs = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i * w + j] = a[i] === b[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ op: ' ', text: a[i] });
      i++;
      j++;
    } else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) out.push({ op: '-', text: a[i++] });
    else out.push({ op: '+', text: b[j++] });
  }
  while (i < a.length) out.push({ op: '-', text: a[i++] });
  while (j < b.length) out.push({ op: '+', text: b[j++] });
  return out;
}

/** How many lines the diff adds and removes. */
export function diffCounts(diff) {
  let added = 0;
  let removed = 0;
  for (const d of diff) {
    if (d.op === '+') added++;
    else if (d.op === '-') removed++;
  }
  return { added, removed };
}

/**
 * The changed parts with `context` lines around each: [{ gap, lines }]. `gap` is the number of
 * unchanged lines left out before the part. A diff without a change gives no part.
 */
export function hunks(diff, context = 3) {
  const keep = new Uint8Array(diff.length);
  diff.forEach((d, i) => {
    if (d.op === ' ') return;
    for (let k = Math.max(0, i - context); k <= Math.min(diff.length - 1, i + context); k++) keep[k] = 1;
  });
  const out = [];
  let gap = 0;
  let cur = null;
  diff.forEach((d, i) => {
    if (!keep[i]) {
      gap++;
      cur = null;
      return;
    }
    if (!cur) {
      cur = { gap, lines: [] };
      out.push(cur);
      gap = 0;
    }
    cur.lines.push(d);
  });
  return out;
}
