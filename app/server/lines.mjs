// Splits a byte stream into lines. A line longer than `maxLine` is dropped whole, up to its newline.
export function createLineSplitter(onLine, { maxLine = 64 * 1024 } = {}) {
  let buf = '';
  let skipping = false;
  const decoder = new TextDecoder();
  const emit = (line) => onLine(line.endsWith('\r') ? line.slice(0, -1) : line);
  function take(text) {
    let start = 0;
    for (let nl = text.indexOf('\n'); nl !== -1; nl = text.indexOf('\n', start)) {
      const part = text.slice(start, nl);
      if (!skipping && buf.length + part.length <= maxLine) emit(buf + part);
      buf = '';
      skipping = false;
      start = nl + 1;
    }
    if (skipping) return;
    buf += text.slice(start);
    if (buf.length > maxLine) {
      buf = '';
      skipping = true;
    }
  }
  return {
    push(chunk) {
      take(typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true }));
    },
    flush() {
      if (!skipping && buf) emit(buf);
      buf = '';
      skipping = false;
    },
  };
}
