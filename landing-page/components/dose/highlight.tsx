// One pass of a small tokenizer: enough colour for C and Quint snippets, no library.
const TOKEN = /(\/\/.*$)|("[^"]*")|\b(module|type|pure|val|def|var|action|all|if|else|match|enum|static|void|switch|case|break|return|and|or|implies)\b|\b(int|bool|true|false)\b|\b(\d+)\b|\b([a-z_]\w*)(?=\()|\b([A-Z][A-Z_0-9]+)\b|(')/g;
const KIND = ["", "c", "s", "kw", "ty", "n", "fn", "k", "pr"];

export function Highlight({ line }: { line: string }) {
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const m of line.matchAll(TOKEN)) {
    if (m.index > last) out.push(line.slice(last, m.index));
    const kind = KIND[m.slice(1).findIndex((g) => g !== undefined) + 1];
    out.push(<span key={m.index} className={kind}>{m[0]}</span>);
    last = m.index + m[0].length;
  }
  out.push(line.slice(last) || (line ? "" : " "));
  return <span>{out}</span>;
}
