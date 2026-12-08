// Tests for waypoint symbol icons (src/symbols.js). Usage: node test/test-symbols.js
const assert = require('assert');
const path = require('path');
const Symbols = require(path.join(__dirname, '..', 'src', 'symbols.js'));

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  ok  ' + name);
}

const names = (n) => Array.from({ length: n }, (_, i) => 'Symbol ' + i);

test('no symbol and the generic "Waypoint" keep the default red dot', () => {
  const a = Symbols.assign(['', 'Waypoint', 'Airport']);
  for (const s of ['', undefined, null, '  ', 'Waypoint', 'waypoint', ' WAYPOINT ']) assert.strictEqual(a.iconOf(s), Symbols.DEFAULT);
  assert.deepStrictEqual(Symbols.style(Symbols.DEFAULT), { color: '#ff4040', shape: 'circle' });
});

test('named symbols never get the default icon', () => {
  const a = Symbols.assign(names(39));
  for (const n of names(200)) assert.notStrictEqual(a.iconOf(n), Symbols.DEFAULT, n);
});

test('the same name gets the same icon, whatever the order, case or spacing', () => {
  const a = Symbols.assign(['Airport', 'Flag', 'Divespot', 'Airport']);
  const b = Symbols.assign(['Divespot', 'flag', '  airport ']);
  for (const n of ['Airport', 'Flag', 'Divespot']) assert.strictEqual(a.iconOf(n), b.iconOf(n), n);
  assert.strictEqual(a.iconOf('Airport'), a.iconOf('AIRPORT'));
  assert.strictEqual(a.iconOf('Fishing  Area'), a.iconOf('fishing area'));
});

test('a name gets its hash icon unless another name in the document already has it', () => {
  const a = Symbols.assign(['Airport']);
  assert.strictEqual(a.iconOf('Airport'), Symbols.preferred('airport'));
  assert.strictEqual(Symbols.assign([]).iconOf('Airport'), Symbols.preferred('airport')); // names not in the document
});

test('different symbols in one document get different icons until all 39 are used', () => {
  for (const n of [2, 10, 25, 39]) {
    const a = Symbols.assign(names(n));
    const icons = names(n).map((x) => a.iconOf(x));
    assert.strictEqual(new Set(icons).size, n, n + ' symbols');
  }
});

test('more than 39 symbols share icons without failing', () => {
  const a = Symbols.assign(names(100));
  const icons = new Set(names(100).map((x) => a.iconOf(x)));
  assert.strictEqual(icons.size, 39);
});

test('icons cover every colour and shape; there is no yellow (the selection colour)', () => {
  const seen = new Set();
  for (let i = 0; i < Symbols.COUNT; i++) { const s = Symbols.style(i); seen.add(s.color + s.shape); }
  assert.strictEqual(seen.size, Symbols.COUNT);
  assert.ok(Symbols.COLORS.every((c) => !/^#(ff[cdef]|f[cdef]f)[0-4]/i.test(c)));
});

test('the hash spreads common names over many icons', () => {
  const common = ['Airport', 'Flag', 'Flag, Blue', 'Flag, Red', 'Flag, Green', 'Anchor', 'Marina', 'Boat Ramp', 'Fishing Area',
    'Shipwreck', 'Wreck', 'Diving Area', 'Danger Area', 'Fuel', 'Light', 'Bridge', 'Residence', 'Pin, Blue', 'Man Overboard', 'Divespot'];
  const pref = new Set(common.map((n) => Symbols.preferred(Symbols.norm(n))));
  assert.ok(pref.size >= 13, 'only ' + pref.size + ' different preferred icons for 20 names');
});

test('each shape fits inside its SVG and reaches at most 1.55 marker radii', () => {
  for (const shape of Symbols.SHAPES) assert.ok(Symbols.reach(shape) <= 1.55 + 1e-9, shape);
  for (let i = 0; i < Symbols.COUNT; i++) {
    const svg = Symbols.svg(i, 14);
    assert.ok(/^<svg [^>]*width="14"/.test(svg) && svg.includes(Symbols.style(i).color));
    for (const v of (svg.match(/points="([^"]*)"/) || [, ''])[1].split(/[ ,]/).filter(Boolean)) assert.ok(+v >= 0 && +v <= 14, v);
  }
});

console.log(passed + ' symbol tests passed');
