// Where things sit on the bench diagram: inputs on the left, the firmware in the middle, outputs on the right.

export type InputId = "light" | "temp" | "key";
export type OutputId = "strip" | "buzz";

export interface Layout {
  compact: boolean;
  view: string;
  /** The input column. On the narrow drawing it is only a label on each wire. */
  in: { x: number; w: number; y: Record<InputId, number> };
  /** The firmware box and its three state rows. */
  fw: { x: number; y: number; w: number; h: number; row: number; gap: number };
  out: { x: number; w: number; y: Record<OutputId, number> };
  /** Inside a block: centre of the symbol, start of the text. */
  sym: number;
  tx: number;
}

/** Height of an input or output block. */
export const BLOCK_H = 62;
/** Height of the title strip of the firmware box. */
export const FW_HEAD = 34;

export const WIDE: Layout = {
  compact: false,
  view: "0 0 840 338",
  in: { x: 28, w: 186, y: { light: 66, temp: 165, key: 264 } },
  fw: { x: 330, y: 34, w: 180, h: 262, row: 50, gap: 14 },
  out: { x: 640, w: 172, y: { strip: 110, buzz: 220 } },
  sym: 32,
  tx: 64,
};

/** The narrow drawing drops the input blocks: the controls under it stand in for them. */
export const NARROW: Layout = {
  compact: true,
  view: "0 0 456 296",
  in: { x: 8, w: 104, y: { light: 76, temp: 150, key: 224 } },
  fw: { x: 112, y: 30, w: 160, h: 240, row: 46, gap: 12 },
  out: { x: 310, w: 128, y: { strip: 100, buzz: 200 } },
  sym: 23,
  tx: 49,
};
