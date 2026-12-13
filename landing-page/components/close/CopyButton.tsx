"use client";

import { useEffect, useRef, useState } from "react";

type Said = "Copy" | "Copied" | "Selected";

/**
 * Copies a command. If the browser refuses the clipboard, it selects the text of `target`
 * so the visitor can copy it with the keyboard. It appears once the page runs, so it is never a dead button.
 */
export function CopyButton({ text, target }: { text: string; target: string }) {
  const [ready, setReady] = useState(false);
  const [said, setSaid] = useState<Said>("Copy");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    setReady(true);
    return () => clearTimeout(timer.current);
  }, []);
  if (!ready) return null;

  const copy = async () => {
    let result: Said = "Copied";
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const node = document.getElementById(target);
      if (!node) return;
      getSelection()?.selectAllChildren(node);
      result = "Selected";
    }
    setSaid(result);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setSaid("Copy"), 2000);
  };

  return (
    <button className="copy" type="button" onClick={copy} aria-label={said === "Copy" ? "Copy the commands" : undefined}>
      <span aria-live="polite">{said}</span>
    </button>
  );
}
