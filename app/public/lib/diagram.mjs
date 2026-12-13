// State diagrams from the DOT files of `slop gen`. Pure: no DOM.

// Which node a diagram belongs to: "controller.dot" is node controller. The system diagram has none.
export function diagramNode(name) {
  return name === 'system' ? null : name;
}

// Graphviz output holds no script, but labels come from spec text. Before the page parses the SVG, drop
// every on* event attribute and every javascript: link from the tags. Text between tags stays. The page
// also removes <script> and <foreignObject> after parsing, and the CSP header blocks inline script.
export function sanitizeSvgText(svg) {
  return svg.replace(/<[^<>]*>/g, (tag) => tag
    .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+(?:xlink:)?href\s*=\s*("\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, ''));
}
