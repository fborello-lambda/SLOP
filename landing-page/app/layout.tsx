import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { commitMono, franklin, osifont } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: "SLOP: from a safety spec to tested firmware",
  description:
    "Tests check the cases you thought of. SLOP starts from one rule your system must never break, and searches for a run that breaks it. Early work: the page marks what runs today and what is planned.",
  // An empty icon: the page has none, and the browser should not ask for one.
  icons: { icon: "data:," },
};

export const viewport: Viewport = { themeColor: "#eff4f9" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${osifont.variable} ${franklin.variable} ${commitMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
