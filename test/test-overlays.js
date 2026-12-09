// Tests for src/overlays.js (KML image overlays: parsing, paths, level-of-detail selection) and the random-access
// KMZ reader in src/zip.js.  Run: node test/test-overlays.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { JSDOM } = require('jsdom');

global.DOMParser = new JSDOM('').window.DOMParser;
const O = require(path.join(__dirname, '..', 'src', 'overlays.js'));
const zip = require(path.join(__dirname, '..', 'src', 'zip.js'));

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  ok  ' + name);
}
const near = (a, b, eps) => assert.ok(Math.abs(a - b) <= eps, a + ' vs ' + b);

const box = (n, s, e, w) => '<LatLonBox><north>' + n + '</north><south>' + s + '</south><east>' + e + '</east><west>' + w + '</west></LatLonBox>';
const region = (n, s, e, w, min, max) => '<Region><LatLonAltBox><north>' + n + '</north><south>' + s + '</south><east>' + e + '</east><west>' + w +
  '</west></LatLonAltBox><Lod><minLodPixels>' + min + '</minLodPixels><maxLodPixels>' + max + '</maxLodPixels></Lod></Region>';
const ground = (href, b, extra) => '<GroundOverlay>' + (extra || '') + '<Icon><href>' + href + '</href></Icon>' + b + '</GroundOverlay>';

// A two-level pyramid as Global Mapper writes it: nested Folders with Regions, the finer level inside the coarser one.
function pyramid() {
  let kml = '<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Mosaic</name><Folder><name>L1</name>' + region(31, 30, -86, -87, 64, 512) +
    ground('tiles/L1.png', box(31, 30, -86, -87), '<drawOrder>1</drawOrder>');
  for (const [i, [n, s]] of [[31, 30.5], [30.5, 30]].entries()) {
    for (const [j, [e, w]] of [[-86.5, -87], [-86, -86.5]].entries()) {
      kml += '<Folder><name>L2_' + i + j + '</name>' + region(n, s, e, w, 128, -1) + ground('tiles/L2_' + i + j + '.png', box(n, s, e, w), '<drawOrder>2</drawOrder>') + '</Folder>';
    }
  }
  return kml + '</Folder></Document></kml>';
}

// view of the whole 1x1 degree area at `size` pixels (the box covers the view)
const viewAt = (size) => ({ visible: () => true, pixels: (b) => size * Math.sqrt((b.n - b.s) * (b.e - b.w)) });

test('a single GroundOverlay: box, image path, name', () => {
  const p = O.parse('<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Side scan</name>' + ground('files/a b.png', box(30.3, 30.29, -87.62, -87.63)) +
    '<Placemark><name>pin</name><Point><coordinates>-87,30</coordinates></Point></Placemark></Document></kml>', 's1', 'doc.kml');
  assert.strictEqual(p.name, 'Side scan');
  assert.strictEqual(p.images, 1);
  const img = p.nodes[0].children[0];
  assert.deepStrictEqual([img.box.n, img.box.s, img.box.e, img.box.w], [30.3, 30.29, -87.62, -87.63]);
  assert.strictEqual(img.corners, null);
  assert.deepStrictEqual(O.resolve(img.base, img.href), { path: 'files/a b.png' });
  assert.strictEqual(O.select(p.nodes, viewAt(10)).images.length, 1, 'shown however small');
});

test('paths: relative to the KML, URL-escaped, web addresses, local absolute paths refused', () => {
  assert.deepStrictEqual(O.resolve('sub/dir/child.kml', '../img/t%201.png'), { path: 'sub/img/t 1.png' });
  assert.deepStrictEqual(O.resolve('doc.kml', './a\\b.jpg'), { path: 'a/b.jpg' });
  assert.deepStrictEqual(O.resolve('doc.kml', 'https://x.org/t.png'), { url: 'https://x.org/t.png' });
  assert.strictEqual(O.resolve('doc.kml', 'C:\\maps\\t.png'), null);
  assert.strictEqual(O.resolve('doc.kml', 'file:///c:/t.png'), null);
});

test('rotated box and gx:LatLonQuad give corners; colour alpha gives opacity', () => {
  const p = O.parse('<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Folder>' +
    ground('r.png', box(1, -1, 1, -1).replace('</west>', '</west><rotation>90</rotation>'), '<color>80ffffff</color>') +
    '<GroundOverlay><Icon><href>q.png</href></Icon><gx:LatLonQuad><coordinates>0,0 2,0 2,1 0,1</coordinates></gx:LatLonQuad></GroundOverlay></Folder></kml>', 's', 'doc.kml');
  const [r, q] = p.nodes[0].children;
  // 90 degrees counter-clockwise: the upper-left corner moves to the lower-left
  near(r.corners[0][0], -1, 1e-6); near(r.corners[0][1], -1, 1e-4);
  near(r.opacity, 128 / 255, 1e-9);
  assert.deepStrictEqual(q.corners, [[1, 0], [1, 2], [0, 2], [0, 0]]); // UL, UR, LR, LL
  assert.deepStrictEqual(q.bounds, { n: 1, s: 0, e: 2, w: 0 });
});

test('quadMatrix maps the image corners onto the four points', () => {
  const pts = [[10, 20], [110, 30], [120, 140], [5, 100]];
  const m = O.quadMatrix(200, 100, pts).match(/matrix3d\((.*)\)/)[1].split(',').map(Number);
  const at = (x, y) => { const X = m[0] * x + m[4] * y + m[12], Y = m[1] * x + m[5] * y + m[13], W = m[3] * x + m[7] * y + m[15]; return [X / W, Y / W]; };
  for (const [[x, y], [px, py]] of [[[0, 0], pts[0]], [[200, 0], pts[1]], [[200, 100], pts[2]], [[0, 100], pts[3]]]) {
    const [X, Y] = at(x, y); near(X, px, 1e-6); near(Y, py, 1e-6);
  }
});

test('super-overlay: the coarse tile when small, the fine tiles when zoomed in, both in between', () => {
  const p = O.parse(pyramid(), 's', 'doc.kml');
  assert.strictEqual(p.images, 5);
  const names = (size) => O.select(p.nodes, viewAt(size)).images.map((n) => n.href).sort();
  assert.deepStrictEqual(names(20), ['tiles/L1.png'], 'smaller than minLodPixels: still the coarsest level');
  assert.deepStrictEqual(names(200), ['tiles/L1.png']);
  assert.deepStrictEqual(names(300), ['tiles/L1.png', 'tiles/L2_00.png', 'tiles/L2_01.png', 'tiles/L2_10.png', 'tiles/L2_11.png']);
  assert.deepStrictEqual(names(5000), ['tiles/L2_00.png', 'tiles/L2_01.png', 'tiles/L2_10.png', 'tiles/L2_11.png'], 'past maxLodPixels the coarse tile goes, its finer levels stay');
  // only what is in view
  const v = viewAt(5000);
  v.visible = (b) => b.s >= 30.5 && b.w >= -86.5 || (b.n === 31 && b.s === 30); // the NE quarter (and the level boxes around it)
  assert.deepStrictEqual(O.select(p.nodes, v).images.map((n) => n.href), ['tiles/L2_01.png']);
  assert.deepStrictEqual(O.boundsOf(p.nodes), { n: 31, s: 30, e: -86, w: -87 });
});

test('NetworkLinks: listed to load when their Region is active, then followed', () => {
  const p = O.parse('<kml xmlns="http://www.opengis.net/kml/2.2"><Document>' +
    '<NetworkLink><name>a</name>' + region(31, 30, -86, -87, 128, -1) + '<Link><href>1/0/0.kml</href></Link></NetworkLink>' +
    '<NetworkLink><Url><href>http://example.com/x.kml</href></Url></NetworkLink></Document></kml>', 's', 'doc.kml');
  assert.strictEqual(p.links, 2);
  assert.strictEqual(O.select(p.nodes, viewAt(50)).links.length, 2, 'top level: loaded even when small, so something shows');
  const far = { visible: (b) => b.n < 20, pixels: () => 500 };
  assert.strictEqual(O.select(p.nodes, far).links.length, 1, 'a Region out of view waits');
  const sel = O.select(p.nodes, viewAt(500));
  assert.strictEqual(sel.links.length, 2);
  const ln = sel.links[0];
  assert.deepStrictEqual(O.resolve(ln.base, ln.href), { path: '1/0/0.kml' });
  ln.children = O.parse('<kml xmlns="http://www.opengis.net/kml/2.2">' + ground('0.png', box(31, 30, -86, -87)) + '</kml>', 's', '1/0/0.kml').nodes;
  const img = O.select(p.nodes, viewAt(500)).images[0];
  assert.deepStrictEqual(O.resolve(img.base, img.href), { path: '1/0/0.png' }, 'paths in a linked file are relative to it');
  assert.deepStrictEqual(O.boundsOf(p.nodes), { n: 31, s: 30, e: -86, w: -87 });
});

test('hidden items are left out; files with no overlays have none; non-KML is refused', () => {
  const p = O.parse('<kml xmlns="http://www.opengis.net/kml/2.2"><Document>' + ground('h.png', box(1, 0, 1, 0), '<visibility>0</visibility>') + '</Document></kml>', 's', 'doc.kml');
  assert.strictEqual(p.images, 0);
  assert.strictEqual(O.parse('<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><Point><coordinates>1,1</coordinates></Point></Placemark></kml>', 's', 'd').images, 0);
  assert.throws(() => O.parse('<gpx/>', 's', 'd'), /not a KML/);
});

test('KMZ random access: index, main KML, single entries (stored and deflated)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpxpro-ov-'));
  try {
    // two entries: build with zipOne twice and merge the central directories
    const a = zip.zipOne('doc.kml', '<kml/>'), b = zip.zipOne('files/t.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    const parts = (z) => { const eocd = z.length - 22, cdAt = z.readUInt32LE(eocd + 16); return { local: z.subarray(0, cdAt), cd: z.subarray(cdAt, eocd) }; };
    const pa = parts(a), pb = parts(b);
    const cdb = Buffer.from(pb.cd); cdb.writeUInt32LE(pa.local.length, 42);
    const cd = Buffer.concat([pa.cd, cdb]), at = pa.local.length + pb.local.length;
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(2, 8); end.writeUInt16LE(2, 10);
    end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(at, 16);
    const f = path.join(dir, 'two.kmz');
    fs.writeFileSync(f, Buffer.concat([pa.local, pb.local, cd, end]));
    const ix = zip.indexZip(f);
    assert.deepStrictEqual([...ix.keys()], ['doc.kml', 'files/t.png']);
    assert.strictEqual(zip.mainKmlName(ix), 'doc.kml');
    assert.strictEqual(zip.readEntrySync(f, ix.get('doc.kml')).toString(), '<kml/>');
    return zip.readEntry(f, ix.get('files/t.png')).then((buf) => assert.deepStrictEqual([...buf], [0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  } finally {
    setTimeout(() => fs.rmSync(dir, { recursive: true, force: true }), 200);
  }
});

process.on('exit', (code) => { if (!code) console.log(passed + ' overlay tests passed'); });
