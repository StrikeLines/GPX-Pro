// Waypoint symbol icons. A GPX <sym> is free text and every program has its own names, so GPX Pro does
// not try to draw what a symbol means. Instead each distinct symbol name gets its own icon, a colour and
// a shape, so waypoints that share a symbol look alike on the map and in the list. The <sym> text itself
// is never changed. Pure code, no DOM or Leaflet, so it runs under Node for tests.
//
// The icon for a name comes from a hash of the name, so the same name gets the same icon every time and
// in every file. When two names in one document hash to the same icon, the later one (in alphabetical
// order) moves to the next free icon, so no two symbols in a document share an icon until all of them are
// in use. A waypoint without a symbol, or with the generic "Waypoint", keeps the plain red dot.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Symbols = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // No yellow: that is the selection colour.
  const COLORS = ['#ff4040', '#3d8bff', '#2ecc71', '#ff8c1a', '#b07cff', '#22d3ee', '#ff5fa2', '#f2f2f2'];
  const SHAPES = ['circle', 'square', 'triangle', 'diamond', 'star'];
  const COUNT = COLORS.length * SHAPES.length; // 40 icons; icon 0 (red circle) is the default
  const DEFAULT = 0;

  // Outlines as points around the centre, in units of the marker radius (y down). A circle has none.
  // Sizes are chosen so the shapes look about as heavy as a circle of the same radius.
  const ring = (n, r, start) => Array.from({ length: n }, (_, i) => {
    const a = start + (i * 2 * Math.PI) / n;
    return [r * Math.cos(a), r * Math.sin(a)];
  });
  const OUTLINES = {
    circle: null,
    square: [[-0.9, -0.9], [0.9, -0.9], [0.9, 0.9], [-0.9, 0.9]],
    triangle: ring(3, 1.35, -Math.PI / 2).map(([x, y]) => [x, y + 0.2]),
    diamond: ring(4, 1.3, -Math.PI / 2),
    star: ring(10, 1, -Math.PI / 2).map(([x, y], i) => (i % 2 ? [x * 0.62, y * 0.62] : [x * 1.55, y * 1.55])),
  };

  const norm = (name) => String(name == null ? '' : name).trim().replace(/\s+/g, ' ').toLowerCase();
  const isDefault = (name) => { const n = norm(name); return n === '' || n === 'waypoint'; };

  // FNV-1a, 32 bit
  function hash(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return h >>> 0;
  }

  // Icon numbers run so that neighbours differ in colour first, then shape: icon i is colour i % 8,
  // shape floor(i / 8). The hash picks one of icons 1 .. 39.
  const preferred = (n) => 1 + (hash(n) % (COUNT - 1));

  /**
   * Icons for the symbol names of one document.
   * Returns { iconOf(name) -> icon number } for any name (names not in the list get their hash icon).
   */
  function assign(names) {
    const uniq = [...new Set([].concat(names).filter((n) => !isDefault(n)).map(norm))].sort();
    const taken = new Set(), of = new Map();
    for (const n of uniq) {
      let i = preferred(n);
      if (taken.size < COUNT - 1) while (taken.has(i)) i = (i % (COUNT - 1)) + 1;
      taken.add(i);
      of.set(n, i);
    }
    return { iconOf: (name) => (isDefault(name) ? DEFAULT : of.has(norm(name)) ? of.get(norm(name)) : preferred(norm(name))) };
  }

  const style = (icon) => ({ color: COLORS[icon % COLORS.length], shape: SHAPES[Math.floor(icon / COLORS.length) % SHAPES.length] });
  const outline = (shape) => OUTLINES[shape] || null;
  /** How far a shape reaches from its centre, in marker radii (1 for a circle). */
  const reach = (shape) => (OUTLINES[shape] ? Math.max(...OUTLINES[shape].map(([x, y]) => Math.hypot(x, y))) : 1);

  /** Small SVG of an icon, for lists and panels. */
  function svg(icon, size) {
    const { color, shape } = style(icon);
    const r = size / 2 / 1.55, c = size / 2, f = (v) => +v.toFixed(2);
    const pts = outline(shape);
    const body = pts
      ? '<polygon points="' + pts.map(([x, y]) => f(c + x * r) + ',' + f(c + y * r)).join(' ') + '"'
      : '<circle cx="' + c + '" cy="' + c + '" r="' + f(r * 1.1) + '"';
    return '<svg class="symicon" width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + ' ' + size + '" aria-hidden="true">' +
      body + ' fill="' + color + '" stroke="#111" stroke-width="1.2" stroke-linejoin="round"/></svg>';
  }

  return { COLORS, SHAPES, COUNT, DEFAULT, norm, isDefault, hash, preferred, assign, style, outline, reach, svg };
});
