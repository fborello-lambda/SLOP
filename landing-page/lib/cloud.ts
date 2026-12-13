// Illustration only: a drawing helper for this page, not SLOP logic.
/** Revision cloud: a scalloped outline, the standard mark for "wrong here" on a drawing under review. */
export function cloud(x: number, y: number, w: number, h: number, r = 6): string {
  const side = (len: number, dx: number, dy: number) => {
    const n = Math.max(2, Math.round(len / (r * 1.9)));
    const s = len / n;
    return Array.from({ length: n }, () => `a${s / 2} ${s / 2} 0 0 1 ${dx * s} ${dy * s}`).join("");
  };
  return `M${x} ${y}${side(w, 1, 0)}${side(h, 0, 1)}${side(w, -1, 0)}${side(h, 0, -1)}Z`;
}
