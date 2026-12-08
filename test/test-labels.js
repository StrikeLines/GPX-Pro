// Tests for label decluttering (src/labels.js). Usage: node test/test-labels.js
const assert = require('assert');
const path = require('path');
const Labels = require(path.join(__dirname, '..', 'src', 'labels.js'));

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  ok  ' + name);
}

const VIEW = { width: 800, height: 600 };
const lab = (key, x, y, w = 60, h = 15) => ({ key, x, y, w, h });
const dots = (ls) => ls.map((l) => ({ x: l.x, y: l.y, r: 6.5 }));
const boxOf = (p, ls) => { const l = ls.find((q) => q.key === p.key); return { x0: p.x, y0: p.y, x1: p.x + l.w, y1: p.y + l.h }; };
const overlap = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

function checkClean(placed, ls, obstacles) {
  const boxes = placed.map((p) => boxOf(p, ls));
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    assert.ok(b.x0 >= 0 && b.y0 >= 0 && b.x1 <= VIEW.width && b.y1 <= VIEW.height, 'label inside the view');
    for (let j = i + 1; j < boxes.length; j++) assert.ok(!overlap(b, boxes[j]), 'labels ' + placed[i].key + ' and ' + placed[j].key + ' overlap');
    const own = ls.find((l) => l.key === placed[i].key);
    for (const o of obstacles) {
      if (o.x === own.x && o.y === own.y) continue;
      const nx = Math.max(b.x0, Math.min(o.x, b.x1)), ny = Math.max(b.y0, Math.min(o.y, b.y1));
      assert.ok((o.x - nx) ** 2 + (o.y - ny) ** 2 >= o.r * o.r, 'label ' + placed[i].key + ' covers another point');
    }
  }
}

// A cluster of points on a jittered grid, scaled about the view centre (scale 2 = one zoom level in).
function cluster(scale) {
  const ls = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 15; i++) {
    for (let j = 0; j < 15; j++) {
      const x = 400 + (i - 7 + rnd() * 0.6) * 9 * scale, y = 300 + (j - 7 + rnd() * 0.6) * 9 * scale;
      ls.push(lab('w' + i + '-' + j, x, y, 40 + Math.round(rnd() * 40)));
    }
  }
  return ls;
}

test('isolated labels are all shown, to the right of their points', () => {
  const ls = [lab('a', 100, 100), lab('b', 400, 300), lab('c', 600, 500)];
  const placed = Labels.place(ls, Object.assign({ obstacles: dots(ls) }, VIEW));
  assert.deepStrictEqual(placed.map((p) => p.key), ['a', 'b', 'c']);
  assert.ok(placed.every((p) => p.pos === 'E'));
  assert.strictEqual(placed[0].x, 107); // 7 px gap
  assert.strictEqual(placed[0].y, 100 - 7.5); // vertically centred
});

test('a neighbour in the way moves the label to another side', () => {
  const ls = [lab('a', 100, 100), lab('b', 140, 100)]; // b sits where a's label would go to the right
  const placed = Labels.place(ls, Object.assign({ obstacles: dots(ls) }, VIEW));
  assert.strictEqual(placed.length, 2);
  assert.notStrictEqual(placed.find((p) => p.key === 'a').pos, 'E');
  checkClean(placed, ls, dots(ls));
});

test('labels near the view edge flip inwards', () => {
  const ls = [lab('right', 780, 300), lab('bottom-right', 780, 595), lab('top', 400, 3)];
  const placed = Labels.place(ls, Object.assign({ obstacles: dots(ls) }, VIEW));
  assert.strictEqual(placed.find((p) => p.key === 'right').pos, 'W');
  assert.strictEqual(placed.find((p) => p.key === 'bottom-right').pos, 'NW');
  assert.ok(['SE', 'SW', 'S'].includes(placed.find((p) => p.key === 'top').pos));
  checkClean(placed, ls, dots(ls));
});

test('a dense cluster shows only the labels that fit, without overlaps', () => {
  const ls = cluster(1);
  const placed = Labels.place(ls, Object.assign({ obstacles: dots(ls) }, VIEW));
  assert.ok(placed.length > 0 && placed.length < ls.length / 4, placed.length + ' of ' + ls.length + ' placed');
  checkClean(placed, ls, dots(ls));
});

test('more labels appear at each step as the map is zoomed in', () => {
  const counts = [0.5, 1, 2, 4].map((s) => { // the whole cluster stays in view up to scale 4
    const ls = cluster(s).filter((l) => l.x >= 0 && l.y >= 0 && l.x <= VIEW.width && l.y <= VIEW.height);
    const placed = Labels.place(ls, Object.assign({ obstacles: dots(ls) }, VIEW));
    checkClean(placed, ls, dots(ls));
    return placed.length;
  });
  for (let i = 1; i < counts.length; i++) assert.ok(counts[i] > counts[i - 1], 'counts ' + counts.join(' < '));
  assert.ok(counts[0] <= 15, 'zoomed out shows only a few: ' + counts[0]);
});

test('labels shown before keep their place and position', () => {
  const ls = [lab('a', 100, 100), lab('b', 140, 100)];
  const opts = Object.assign({ obstacles: dots(ls) }, VIEW);
  const first = Labels.place(ls, opts);
  // b is now listed first and would take a's side; with the previous positions both stay where they were
  const again = Labels.place([ls[1], ls[0]], Object.assign({ previous: new Map(first.map((p) => [p.key, p.pos])) }, opts));
  assert.strictEqual(again.length, 2);
  for (const p of again) assert.strictEqual(p.pos, first.find((q) => q.key === p.key).pos);

  // in a crowd, the label that was shown stays shown rather than a higher priority newcomer
  const crowd = [lab('old', 100, 100, 60), lab('new', 100, 108, 60)];
  const opts2 = Object.assign({ obstacles: [] }, VIEW);
  const sticky = Labels.place(crowd.slice().reverse(), Object.assign({ previous: new Map([['old', 'E']]) }, opts2));
  assert.strictEqual(sticky[0].key, 'old');
  assert.strictEqual(sticky[0].pos, 'E');
});

test('"first" labels (the selection) win over labels shown before', () => {
  const ls = [lab('sel', 100, 100, 200, 15), lab('old', 100, 100, 200, 15)];
  const placed = Labels.place(ls, Object.assign({ first: 1, previous: new Map([['old', 'E']]), obstacles: [] }, VIEW));
  assert.strictEqual(placed[0].key, 'sel');
  assert.strictEqual(placed[0].pos, 'E');
});

test('thousands of points are placed quickly', () => {
  const ls = [];
  for (let i = 0; i < 20000; i++) ls.push(lab('p' + i, (i * 37) % 800, (i * 91) % 600, 50));
  const t0 = Date.now();
  const placed = Labels.place(ls, Object.assign({ obstacles: dots(ls) }, VIEW));
  const ms = Date.now() - t0;
  assert.ok(ms < 1500, 'took ' + ms + ' ms');
  checkClean(placed, ls, dots(ls).slice(0, 2000));
});

console.log(passed + ' label tests passed');
