# Landing page design

The page is one idea: **an engineering drawing set under review**.
The bench is a block diagram. The state machine is a blueprint. Mistakes are marked the way a reviewer marks a drawing.

## Rules

- **One ink.** Diazo blue on whiteprint paper. No shading, no gradients, no coloured LEDs.
- **Filled means on.** The state the firmware is in, a strip cell or the buzzer cone fills with ink when it is on.
- **Plain words, no part numbers.** A block is named for what it is: Light, Temperature, Key, Firmware, Strip light, Buzzer. No reference designators, pin names, supply rails or part numbers. If a label needs a glossary, cut it.
- **Red pencil means wrong.** A revision cloud and a numbered triangle mark a fault. Red is used for nothing else.
- **Green ink means the rule holds.** Used only for a check that passed.
- **One blueprint.** Only the state machine section is white on blue. Do not add a second dark section.
- **Frames and rules.** A figure (drawing, listing, printout, report) has one 2 px frame. Everything inside it is divided by 1 px rules. Lists are ruled, not boxed. No cards, no shadows, no rounded corners except state boxes.
- **Say what is real.** Every illustration says that it is one. Every planned feature has a `planned` chip.

## Colour

Tokens are in `styles/tokens.css` under `:root`.

| Token | Use |
| --- | --- |
| `--paper`, `--sheet`, `--wash` | page, figure and pressed-control backgrounds |
| `--ink`, `--ink-2` | text and secondary text |
| `--line`, `--rule` | drawing lines, frames and hairlines |
| `--red`, `--green` | review marks only |
| `--bp`, `--bp-deep`, `--chalk*`, `--bp-red` | the blueprint section |

## Type

| Face | Use |
| --- | --- |
| osifont (ISO 3098 drawing lettering) | headings and everything written on a drawing: labels, buttons, table heads |
| Libre Franklin | body text |
| Commit Mono | code and command output only |

- Text sizes: `--t-xs`, `--t-sm`, `--t-md`, `--t-lg`. Lettering sizes: `--d-sm`, `--d-md`, `--d-lg`. Do not add sizes.
- osifont is a single-stroke face. Below 20 px it gets `-webkit-text-stroke: 0.3px` and `word-spacing: -0.08em`. The list of selectors is in `styles/base.css`.
- osifont has a wide space. `h1` and `h2` use `word-spacing: -0.2em`.
- `h1` is the largest text on the page. `h2` stays smaller.

## Drawings

- `components/bench/drawing/` builds the bench as SVG, one component per part: three inputs, the firmware with its three states, two outputs. Line weights: `.o2` the firmware box, `.o` a block, `.d` detail, `.hl` hairline, `.wire` connection.
- Keep it to these six blocks and five connections. A new fact goes in the strip under the diagram, not in a new label.
- A block has one small symbol, its name and its value. Use the schematic symbol when one exists (the meander for the light sensor).
- `components/machine/StateDiagram.tsx` builds the state diagram. Rev A and Rev B share one layout, so the bar shows only what differs.
- The hatched state is the current one. Dashed red is a missing transition.

## Layout

- Order: bench, state machine, spec, pipeline, limits, call to action.
- Two-column sections use 7:5, 5:7 or 1:1 with the gap `--g`.
- Up to 1200 px wide the hero is one column: headline and button, bench, then the copy.
- Up to 820 px wide the bench and the diagram use their compact drawings.
- Up to 380 px wide the page margin is 10 px and the compact bench drawing fills its sheet, so its lettering stays near 12 px. The compact state diagram sets its small text larger for the same reason.
- From 1640 px wide and 880 px tall the page is 1500 px wide and the root font size is 18 px, so the hero fills the first screen.
- The whole bench sheet must fit the first screen at every desktop size. Check it at 1280 by 720, 1440 by 900 and 1920 by 1080.

## Motion

- **Signal flow.** Pulses run along a bench connection while it carries a signal: the two sensors always, the key while it is held, an output while it is on. An output with no pulses is off. This is what tells a visitor the bench is live, so it starts with the page.
- **The recorded day.** On load the bench replays both failures once, in about nine seconds: an alarm the key cannot clear, then a hot night with no alarm. It starts moving within half a second. Any input from the visitor stops it.
- **The trace.** In the state diagram one pulse runs along the arrow the machine just took, once. Where Rev A stays put and should have moved, its revision cloud is drawn again. The run steps through by itself the first time the diagram is seen.
- The bar sweeps once when first seen.
- Nothing else loops except the buzzer arcs while the buzzer sounds. The pulses stop while the bench is off screen.
- `prefers-reduced-motion` removes all of it and shows the end state, with the pulses as still dots.

## The coach strip

- The strip under the drawing says what the bench just did and what to try next. The text is in `coach()` in `lib/bench-state.ts`.
- Every state has a sentence. When you add a state, add its sentence, and check that no sentence stays after the state it describes is gone.
- During the replay on load the strip does not give instructions: the visitor cannot act on them yet. It shows the clock and the `note` the replay sets.

## Copy

- A section opens with a heading and at most three sentences. Say a thing once, in the place where the visitor needs it.
- What works today and what is planned is said by the chips, not by a paragraph.
- No acronym without a use: name the thing in plain words, and keep tool names (Quint, `slop check`) for where the visitor will type or read them.

## Commands

- A command the visitor is meant to run gets a Copy button, lettered like the other small buttons. If the browser refuses the clipboard, the button selects the text instead.
- Code scrolls sideways on a phone and fades at the right edge. Keep the lines that carry the argument short enough to fit 390 px.

## High contrast and large text

- `forced-colors: active` remaps the colour tokens to system colours. Filled buttons need `ButtonFace` and `ButtonText` set together.
- The page must not scroll sideways at 320 px wide, or at 390 px wide with the root font size at 200 %.
