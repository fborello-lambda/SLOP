import { useRef } from "react";
import type { KeyboardEvent, PointerEvent } from "react";

/**
 * Press and hold, with pointer or keyboard.
 * A bare click (assistive tech, voice control) gives a short press.
 */
export function usePressable<E extends HTMLElement | SVGElement>(down: () => void, up: () => void) {
  const held = useRef(false);
  return {
    onPointerDown(e: PointerEvent<E>) {
      if (e.button !== 0 || !e.isPrimary) return;
      e.preventDefault();
      held.current = true;
      e.currentTarget.focus?.();
      down();
    },
    onPointerUp: up,
    onPointerLeave: up,
    onPointerCancel: up,
    onBlur: up,
    onKeyDown(e: KeyboardEvent<E>) {
      if ((e.key === " " || e.key === "Enter") && !e.repeat) {
        e.preventDefault();
        held.current = true;
        down();
      }
    },
    onKeyUp(e: KeyboardEvent<E>) {
      if (e.key === " " || e.key === "Enter") up();
    },
    onClick() {
      if (held.current) {
        held.current = false;
        return;
      }
      down();
      setTimeout(up, 600);
    },
  };
}
