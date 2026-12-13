import localFont from "next/font/local";

// Local files only, so nothing loads from the network. Licences: fonts/LICENSES.md.

/** osifont: ISO 3098 technical lettering, for titles and everything written on a sheet. */
export const osifont = localFont({
  src: "../fonts/osifont.woff",
  variable: "--font-osifont",
  display: "swap",
  adjustFontFallback: false,
});

/** Libre Franklin: body text. */
export const franklin = localFont({
  src: "../fonts/libre-franklin.woff2",
  weight: "100 900",
  variable: "--font-franklin",
  display: "swap",
});

/** Commit Mono: code and command output. */
export const commitMono = localFont({
  src: [
    { path: "../fonts/commit-mono-400.woff2", weight: "400" },
    { path: "../fonts/commit-mono-700.woff2", weight: "700" },
  ],
  variable: "--font-commit-mono",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
});
