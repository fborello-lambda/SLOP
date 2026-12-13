/** What a pass does not mean. This is the Limits list of the repo README, word for word. A test compares them. */
export const LIMITS = [
  "The check and the Lean proof are about the model. They do not prove the firmware.",
  "The Lean proof uses Quint's Veil backend, which is new. We mark every proof result as beta.",
  "Replay covers only the traces we choose.",
  "The C and Rust generators are not verified.",
  "Spec integers are unbounded. Generated code uses 32-bit integers.",
  "The plant is a simulation. Analog behavior and fine timing are out of scope.",
  "The emulator boots each image, but it does not model the radio between boards. Only the real bench tests the network.",
  "KiCad rule checks find rule errors. They do not find a wrong circuit idea.",
  "A signed report is evidence. It is not a certification.",
];
