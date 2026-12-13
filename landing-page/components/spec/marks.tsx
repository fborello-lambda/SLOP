// The two marks a reviewer leaves on a listing.

const NUMERAL = { fontFamily: "var(--draw)", fontSize: 11.5 } as const;

/** Red pencil: a numbered revision triangle. */
export const Tri = ({ n }: { n: number }) => (
  <svg className="mk" viewBox="0 0 24 22" aria-hidden="true">
    <path d="M12 2l10 18H2z" fill="none" stroke="var(--red)" strokeWidth={1.6} strokeLinejoin="round" />
    <text x={12} y={17.5} textAnchor="middle" style={NUMERAL} fill="var(--red)">{n}</text>
  </svg>
);

/** Green ink: a numbered tick. */
export const Ok = ({ n }: { n: number }) => (
  <svg className="mk" viewBox="0 0 24 22" aria-hidden="true">
    <path d="M2 12l5 6L17 4" fill="none" stroke="var(--green)" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
    <text x={20} y={19} textAnchor="middle" style={NUMERAL} fill="var(--green)">{n}</text>
  </svg>
);
