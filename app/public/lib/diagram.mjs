// State diagrams from the DOT files of `slop gen`. Pure: no DOM.

// Which node a diagram belongs to: "controller.dot" is node controller. The system diagram has none.
export function diagramNode(name) {
  return name === 'system' ? null : name;
}

// Graphviz output holds no script, but labels and links come from a DOT file that the agent may write.
// Before the page parses the SVG, drop every on* event attribute, every link and every link target from
// the tags, whatever the value: a diagram needs none. Text between tags stays. After parsing, the page
// removes the same attributes from the tree with unsafeAttribute, and <script> and <foreignObject>. The
// CSP header blocks inline script.
const UNSAFE = String.raw`(?:on[a-z]+|(?:xlink:)?href|target)`;
const VALUE = String.raw`(?:"[^"]*"|'[^']*'|[^\s>]+)`;

export function sanitizeSvgText(svg) {
  return svg.replace(/<[^<>]*>/g, (tag) => tag.replace(new RegExp(String.raw`\s+${UNSAFE}\s*=\s*${VALUE}`, 'gi'), ''));
}

/** True for an attribute that a drawn diagram must not carry. */
export function unsafeAttribute(name) {
  return new RegExp(`^${UNSAFE}$`, 'i').test(name);
}
