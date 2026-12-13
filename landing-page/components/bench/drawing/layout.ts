// Where things sit on the wiring drawing. One pitch for every header, so wires run straight.

const PIN0 = 86;
export const PITCH = 21;
export const pinY = (k: number) => PIN0 + PITCH * k;
export const BOARD_W = 150;

// The two headers of a 30-pin ESP32 DevKit, antenna up, top to bottom.
export const HEADER_L = ["EN", "VP", "VN", "34", "35", "32", "33", "25", "26", "27", "14", "12", "13", "GND", "VIN"];
export const HEADER_R = ["23", "22", "TX", "RX", "21", "19", "18", "5", "17", "16", "4", "2", "15", "GND", "3V3"];
const at = (side: "L" | "R", name: string) => (side === "L" ? HEADER_L : HEADER_R).indexOf(name);

export type Signal = "btn" | "scl" | "sda";

export interface Layout {
  compact: boolean;
  /** x of the left column */
  lx: number;
  esp: { x: number; y: number; w: number; h: number };
  /** x of the right column */
  rx: number;
  /** header position of each signal */
  k: Record<Signal, number>;
}

/** The wide drawing has three columns. The narrow one drops the inputs: the controls under it stand in for them. */
export const layout = (compact: boolean): Layout => ({
  compact,
  lx: 42,
  esp: { x: compact ? 78 : 340, y: 54, w: 176, h: 344 },
  rx: compact ? 304 : 676,
  k: {
    btn: at("L", "27"),
    scl: at("R", "22"), sda: at("R", "21"),
  },
});
