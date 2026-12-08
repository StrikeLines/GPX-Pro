// Label decluttering: places name labels in screen space so that they do not overlap each other, the
// waypoint dots or the edge of the map. Pure geometry, no DOM or Leaflet, so it runs under Node for tests.
//
// Labels are placed greedily in priority order. Each label tries a set of positions around its point
// (right first, then the diagonals, left, above and below) and takes the first free one; if none is free
// the label is left out. Zoomed out, points crowd together and few labels fit; zooming in spreads them and
// more appear. A label that was on screen before is tried first at its previous position, so labels do
// not jump around or flicker while the map is panned or zoomed.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Labels = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Positions around the point in order of preference (cartographic convention: right, upper right,
  // lower right, left, ...). Each gives the box's top-left corner for a box w x h and a gap d.
  const D = Math.SQRT1_2;
  const POSITIONS = {
    E: (w, h, d) => [d, -h / 2],
    NE: (w, h, d) => [d * D, -d * D - h],
    SE: (w, h, d) => [d * D, d * D],
    W: (w, h, d) => [-d - w, -h / 2],
    NW: (w, h, d) => [-d * D - w, -d * D - h],
    SW: (w, h, d) => [-d * D - w, d * D],
    N: (w, h, d) => [-w / 2, -d - h],
    S: (w, h, d) => [-w / 2, d],
  };
  const ORDER = Object.keys(POSITIONS);

  /** Uniform grid over the screen for quick overlap lookups. */
  function makeIndex(cell) {
    const cells = new Map();
    const range = (a, b) => { const r = []; for (let i = Math.floor(a / cell); i <= Math.floor(b / cell); i++) r.push(i); return r; };
    const each = (x0, y0, x1, y1, fn) => {
      for (const i of range(x0, x1)) for (const j of range(y0, y1)) if (fn(i + ',' + j) === false) return false;
      return true;
    };
    return {
      add(item, x0, y0, x1, y1) { each(x0, y0, x1, y1, (k) => { (cells.get(k) || cells.set(k, []).get(k)).push(item); }); },
      any(x0, y0, x1, y1, test) {
        return !each(x0, y0, x1, y1, (k) => { const l = cells.get(k); return !(l && l.some(test)); });
      },
    };
  }

  /**
   * Choose which labels to show and where.
   * @param {Array} labels  [{ key, x, y, w, h, gap? }] in priority order: anchor point and label box size (px)
   * @param {Object} opts
   *   width, height  size of the view (px); labels must fit inside it
   *   obstacles      [{ x, y, r }] dots that labels must not cover (a label may touch its own point)
   *   first          how many of the leading labels go ahead of everything else (default 0)
 *   previous       Map key -> position name from the last call; those labels go next, in that position
   *   pad            spacing kept between labels (px, default 2)
   *   margin         spacing kept from the view edge (px, default 2)
   * @returns {Array} [{ key, pos, x, y }] placed labels, x / y the box's top-left corner
   */
  function place(labels, opts) {
    const W = opts.width, H = opts.height;
    const pad = opts.pad == null ? 2 : opts.pad, margin = opts.margin == null ? 2 : opts.margin;
    const previous = opts.previous || new Map();
    const boxes = makeIndex(64), dots = makeIndex(64);
    for (const o of opts.obstacles || []) dots.add(o, o.x - o.r, o.y - o.r, o.x + o.r, o.y + o.r);

    // The first `first` labels (e.g. selected features) always go first. After them, labels shown last time
    // keep their place ahead of new ones; otherwise the given priority holds.
    const nFirst = opts.first || 0, rest = labels.slice(nFirst);
    const queue = labels.slice(0, nFirst)
      .concat(rest.filter((l) => previous.has(l.key)), rest.filter((l) => !previous.has(l.key)));
    const placed = [];
    for (const l of queue) {
      const gap = l.gap == null ? 7 : l.gap;
      const prev = previous.get(l.key);
      const order = prev && POSITIONS[prev] ? [prev].concat(ORDER.filter((p) => p !== prev)) : ORDER;
      for (const pos of order) {
        const [dx, dy] = POSITIONS[pos](l.w, l.h, gap);
        const x0 = l.x + dx, y0 = l.y + dy, x1 = x0 + l.w, y1 = y0 + l.h;
        if (x0 < margin || y0 < margin || x1 > W - margin || y1 > H - margin) continue;
        const bx0 = x0 - pad, by0 = y0 - pad, bx1 = x1 + pad, by1 = y1 + pad;
        if (boxes.any(bx0, by0, bx1, by1, (b) => b.x0 < bx1 && b.x1 > bx0 && b.y0 < by1 && b.y1 > by0)) continue;
        if (dots.any(x0, y0, x1, y1, (o) => !(o.x === l.x && o.y === l.y) && circleHitsBox(o, x0, y0, x1, y1))) continue;
        const box = { x0, y0, x1, y1 };
        boxes.add(box, x0, y0, x1, y1);
        placed.push({ key: l.key, pos, x: x0, y: y0 });
        break;
      }
    }
    return placed;
  }

  function circleHitsBox(c, x0, y0, x1, y1) {
    const nx = Math.max(x0, Math.min(c.x, x1)), ny = Math.max(y0, Math.min(c.y, y1));
    return (c.x - nx) ** 2 + (c.y - ny) ** 2 < c.r * c.r;
  }

  return { place, POSITIONS: ORDER };
});
