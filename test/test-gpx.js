// Tests for the GPX engine. Usage: node test/test-gpx.js [optional.gpx ...]
// Any GPX files given on the command line are also round-tripped.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const win = new JSDOM('').window;
global.DOMParser = win.DOMParser;
global.XMLSerializer = win.XMLSerializer;
const GPX = require(path.join(__dirname, '..', 'src', 'gpx.js'));

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  ok  ' + name);
}

const SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxx="http://www.garmin.com/xmlschemas/GpxExtensions/v3" version="1.1" creator="test">
  <wpt lat="30.3935" lon="-87.2169"><ele>-24.5</ele><time>2026-01-02T03:04:05Z</time><name>Reef &amp; "Wreck" &lt;1&gt;</name><cmt>c</cmt><desc>d</desc><sym>Fishing Area</sym><type>spot</type>
    <extensions><gpxx:WaypointExtension><gpxx:Depth>24.5</gpxx:Depth></gpxx:WaypointExtension></extensions></wpt>
  <wpt lat="999" lon="0"><name>bad</name></wpt>
  <rte><name>Pass Run</name><desc>out the pass</desc><number>3</number>
    <rtept lat="30.33" lon="-87.31"><name>PR-001</name><sym>Waypoint</sym></rtept>
    <rtept lat="30.30" lon="-87.30"><name>PR-002</name><sym>Waypoint</sym></rtept>
    <rtept lat="30.25" lon="-87.28"><name>PR-003</name><sym>Waypoint</sym></rtept>
  </rte>
  <trk><name>Drift 1</name>
    <trkseg>
      <trkpt lat="30.10" lon="-87.00"><ele>1</ele><time>2026-01-02T03:00:00Z</time></trkpt>
      <trkpt lat="30.11" lon="-87.00"><time>2026-01-02T03:01:00Z</time></trkpt>
      <trkpt lat="30.12" lon="-87.00"/>
    </trkseg>
    <trkseg>
      <trkpt lat="30.12" lon="-87.01"/>
      <trkpt lat="30.13" lon="-87.02"/>
    </trkseg>
  </trk>
</gpx>`;

console.log('GPX engine tests');

test('parse reads waypoints, routes, tracks and skips bad points', () => {
  const d = GPX.parse(SAMPLE);
  assert.strictEqual(d.waypoints.length, 1);
  assert.strictEqual(d.skipped, 1);
  assert.strictEqual(d.waypoints[0].name, 'Reef & "Wreck" <1>');
  assert.strictEqual(d.waypoints[0].ele, -24.5);
  assert.strictEqual(d.waypoints[0].sym, 'Fishing Area');
  assert.ok(d.waypoints[0].ext.includes('Depth'));
  assert.strictEqual(d.routes.length, 1);
  assert.strictEqual(d.routes[0].points.length, 3);
  assert.strictEqual(d.routes[0].points[1].name, 'PR-002');
  assert.strictEqual(d.tracks.length, 1);
  assert.deepStrictEqual(d.tracks[0].segments.map((s) => s.length), [3, 2]);
});

test('parse rejects non-GPX input', () => {
  assert.throws(() => GPX.parse('<kml></kml>'), /not a GPX/);
  assert.throws(() => GPX.parse('not xml <<<'), /XML|GPX/);
});

const strip = (d) => JSON.parse(JSON.stringify(d, (k, v) => (k === 'id' || k === 'skipped' ? undefined : v)));

test('serialize -> parse round trip is lossless', () => {
  const d1 = GPX.parse(SAMPLE);
  const xml = GPX.serialize(d1);
  const d2 = GPX.parse(xml);
  assert.deepStrictEqual(strip(d2), strip(d1));
  // and stable on a second pass
  assert.deepStrictEqual(strip(GPX.parse(GPX.serialize(d2))), strip(d1));
});

test('serialized GPX is 1.1 with schema-ordered children', () => {
  const xml = GPX.serialize(GPX.parse(SAMPLE));
  assert.ok(xml.includes('version="1.1"'));
  assert.ok(xml.includes('xmlns="http://www.topografix.com/GPX/1/1"'));
  const w = xml.slice(xml.indexOf('<wpt'), xml.indexOf('</wpt>'));
  const order = ['<ele>', '<time>', '<name>', '<cmt>', '<desc>', '<sym>', '<type>', '<extensions'].map((t) => w.indexOf(t));
  assert.ok(order.every((v, i) => v > -1 && (i === 0 || v > order[i - 1])), 'wpt child order');
  const r = xml.slice(xml.indexOf('<rte>'), xml.indexOf('</rte>'));
  assert.ok(r.indexOf('<name>') < r.indexOf('<number>') && r.indexOf('<number>') < r.indexOf('<rtept'));
  assert.ok(xml.includes('&amp;') && xml.includes('&lt;1&gt;'));
});

test('track -> route joins segments, names every point uniquely, sets symbols', () => {
  const d = GPX.parse(SAMPLE);
  const r = GPX.trackToRoute(d.tracks[0], {});
  assert.strictEqual(r.points.length, 5);
  assert.strictEqual(r.name, 'Drift 1');
  const names = r.points.map((p) => p.name);
  assert.strictEqual(new Set(names).size, 5);
  assert.strictEqual(names[0], 'DRIFT-001');
  assert.ok(r.points.every((p) => p.sym === 'Waypoint'));
  const xml = GPX.serialize({ routes: [r] });
  assert.strictEqual((xml.match(/<rtept /g) || []).length, 5);
  assert.strictEqual((xml.match(/<trk/g) || []).length, 0);
  assert.strictEqual(GPX.parse(xml).routes[0].points[4].name, 'DRIFT-005');
});

test('route -> track gives one segment with the same geometry', () => {
  const d = GPX.parse(SAMPLE);
  const t = GPX.routeToTrack(d.routes[0]);
  assert.strictEqual(t.segments.length, 1);
  assert.deepStrictEqual(t.segments[0].map((p) => [p.lat, p.lon]), d.routes[0].points.map((p) => [p.lat, p.lon]));
  const xml = GPX.serialize({ tracks: [t] });
  assert.strictEqual((xml.match(/<trkpt /g) || []).length, 3);
  assert.ok(!xml.includes('<rte>'));
});

test('track -> route -> track preserves geometry', () => {
  const d = GPX.parse(SAMPLE);
  const t2 = GPX.routeToTrack(GPX.trackToRoute(d.tracks[0], {}));
  const flat = [].concat(...d.tracks[0].segments).map((p) => [p.lat, p.lon]);
  assert.deepStrictEqual(t2.segments[0].map((p) => [p.lat, p.lon]), flat);
});

test('simplify honours tolerance and max point count, keeps endpoints', () => {
  const pts = [];
  for (let i = 0; i <= 2000; i++) pts.push({ lat: 30 + i * 0.0001, lon: -87 + Math.sin(i / 40) * 0.002 });
  const s1 = GPX.simplify(pts, 5, 0);
  assert.ok(s1.length < pts.length && s1.length > 10);
  const s2 = GPX.simplify(pts, 0, 50);
  assert.ok(s2.length <= 50 && s2.length >= 25, 'got ' + s2.length);
  assert.strictEqual(s2[0], pts[0]);
  assert.strictEqual(s2[s2.length - 1], pts[pts.length - 1]);
  assert.strictEqual(GPX.simplify(pts, 0, 0).length, pts.length);
  const r = GPX.trackToRoute({ name: 'Long', segments: [pts] }, { maxPoints: 100 });
  assert.ok(r.points.length <= 100);
  assert.strictEqual(new Set(r.points.map((p) => p.name)).size, r.points.length);
});

test('waypoints <-> route helpers', () => {
  const w = [{ lat: 1, lon: 2, name: 'A', sym: 'Flag' }, { lat: 3, lon: 4, name: 'B', sym: '' }];
  const r = GPX.waypointsToRoute(w, 'AB');
  assert.deepStrictEqual(r.points.map((p) => p.name), ['A', 'B']);
  assert.strictEqual(r.points[1].sym, 'Waypoint');
  assert.strictEqual(GPX.routeToWaypoints(r).length, 2);
});

test('distance and bearing', () => {
  const a = { lat: 30, lon: -87 }, b = { lat: 31, lon: -87 };
  // one degree of latitude, checked against numerical integration of the WGS84 meridian
  const A = 6378137, F = 1 / 298.257223563, E2 = F * (2 - F);
  let arc = 0;
  for (let i = 0; i < 20000; i++) {
    const phi = ((30 + (i + 0.5) / 20000) * Math.PI) / 180;
    arc += ((A * (1 - E2)) / (1 - E2 * Math.sin(phi) ** 2) ** 1.5) * (Math.PI / 180 / 20000);
  }
  assert.ok(Math.abs(GPX.distance(a, b) - arc) < 0.001, GPX.distance(a, b) + ' vs ' + arc);
  assert.ok(Math.abs(GPX.bearing(a, b)) < 1e-9);
  assert.ok(Math.abs(GPX.bearing(a, { lat: 30, lon: -86 }) - 90) < 0.5);
});

test('coordinate formatting and parsing', () => {
  assert.strictEqual(GPX.formatLat(30.3935, 'ddm'), "N 30° 23.610'");
  assert.strictEqual(GPX.formatLon(-87.2169, 'ddm'), "W 087° 13.014'");
  assert.strictEqual(GPX.formatLon(-87.2169, 'dd'), '-87.216900°');
  const close = (x, y) => assert.ok(Math.abs(x - y) < 1e-6, x + ' vs ' + y);
  close(GPX.parseCoord("N 30° 23.6100'", true), 30.3935);
  assert.strictEqual(GPX.formatLat(30.99999999, 'ddm'), "N 31° 00.000'"); // minutes that round to 60 carry into the degrees
  assert.strictEqual(GPX.formatLon(-87.00004, 'ddm'), "W 087° 00.002'");
  close(GPX.parseCoord("W 087° 13.0140'", false), -87.2169);
  close(GPX.parseCoord('-87.2169', false), -87.2169);
  close(GPX.parseCoord('87 13.014 W', false), -87.2169);
  close(GPX.parseCoord('30°23\'36.6"N', true), 30.3935);
  close(GPX.parseCoord(GPX.formatLat(-29.999999, 'dms'), true), -30);
  assert.ok(isNaN(GPX.parseCoord('abc', true)));
  assert.ok(isNaN(GPX.parseCoord('95', true)));
  assert.ok(isNaN(GPX.parseCoord('30 61', true)));
});

test('destination is the inverse of distance and bearing', () => {
  const a = { lat: 30.3, lon: -87.3 };
  const b = GPX.destination(a, 57, 2500);
  assert.ok(Math.abs(GPX.distance(a, b) - 2500) < 0.01);
  assert.ok(Math.abs(GPX.bearing(a, b) - 57) < 0.001);
});

test('point grid: count, spacing, heading, corner anchor', () => {
  const base = { lat: 30.3, lon: -87.3 };
  const g = GPX.pointGrid(base, { spacing: 50, cols: 6, rows: 4, heading: 37, anchor: 'corner' });
  assert.strictEqual(g.points.length, 24);
  const at = (r, c) => g.points[r * 6 + c];
  assert.deepStrictEqual([at(2, 3).row, at(2, 3).col], [2, 3]);
  assert.ok(GPX.distance(base, at(0, 0)) < 0.001, 'first point is the base point');
  assert.ok(Math.abs(GPX.distance(at(0, 0), at(1, 0)) - 50) < 0.01, 'row spacing');
  assert.ok(Math.abs(GPX.bearing(at(0, 0), at(1, 0)) - 37) < 0.01, 'rows step along the heading');
  assert.ok(Math.abs(GPX.distance(at(0, 0), at(0, 1)) - 50) < 0.01, 'column spacing');
  assert.ok(Math.abs(GPX.bearing(at(0, 0), at(0, 1)) - 127) < 0.01, 'columns step to the right');
  assert.ok(Math.abs(GPX.distance(at(0, 0), at(3, 5)) - Math.hypot(150, 250)) < 0.05, 'far corner');
  assert.ok(Math.abs(GPX.distance(at(2, 3), at(2, 4)) - 50) < 0.02 && Math.abs(GPX.distance(at(2, 3), at(3, 3)) - 50) < 0.02, 'interior spacing');
  assert.ok(Math.abs(GPX.bearing(base, g.handle) - 37) < 0.01);
  assert.strictEqual(g.corners.length, 4);
});

test('point grid: centred anchor and single point', () => {
  const base = { lat: 27.5, lon: -83.0 };
  const g = GPX.pointGrid(base, { spacing: 100, cols: 5, rows: 3, heading: 300, anchor: 'center' });
  assert.ok(GPX.distance(base, g.points[1 * 5 + 2]) < 0.001, 'middle point is the base point');
  assert.ok(Math.abs(GPX.distance(g.points[0], g.points[14]) - Math.hypot(400, 200)) < 0.05);
  const one = GPX.pointGrid(base, { spacing: 100, cols: 1, rows: 1, heading: 0, anchor: 'corner' });
  assert.strictEqual(one.points.length, 1);
  assert.ok(GPX.distance(base, one.handle) > 50, 'rotation grip stays clear of the base point');
});

test('WGS84 geodesic matches the published Vincenty test line', () => {
  // Flinders Peak to Buninyong (Geoscience Australia): 54 972.271 m, azimuth 306 52 05.37
  const dms = (d, m, s2) => d + m / 60 + s2 / 3600;
  const fp = { lat: -dms(37, 57, 3.7203), lon: dms(144, 25, 29.5244) };
  const bn = { lat: -dms(37, 39, 10.1561), lon: dms(143, 55, 35.3839) };
  assert.ok(Math.abs(GPX.distance(fp, bn) - 54972.271) < 0.002, 'distance ' + GPX.distance(fp, bn));
  assert.ok(Math.abs(GPX.bearing(fp, bn) - dms(306, 52, 5.37)) < 1e-5, 'azimuth ' + GPX.bearing(fp, bn));
  const d = GPX.destination(fp, dms(306, 52, 5.37), 54972.271);
  assert.ok(Math.abs(d.lat - bn.lat) < 1e-7 && Math.abs(d.lon - bn.lon) < 1e-7);
  assert.strictEqual(GPX.distance(fp, fp), 0);
});

test('polygon area and perimeter on the ellipsoid', () => {
  // a 1000 m x 400 m rectangle laid out on heading 037
  const g = GPX.pointGrid({ lat: 30.3, lon: -87.3 }, { spacing: 1, cols: 2, rows: 2, heading: 37, anchor: 'corner' });
  const a = { lat: 30.3, lon: -87.3 };
  const b = GPX.destination(a, 37, 1000), d = GPX.destination(a, 127, 400);
  const c = GPX.destination(b, GPX.bearing(a, d), 400);
  const area = GPX.ringArea([a, b, c, d]);
  assert.ok(Math.abs(area - 400000) < 40, 'rectangle area ' + area);          // within 0.01 %
  assert.ok(Math.abs(GPX.ringPerimeter([a, b, c, d]) - 2800) < 0.1);
  assert.ok(Math.abs(GPX.ringArea([d, c, b, a]) - area) < 1e-6, 'direction does not matter');
  assert.strictEqual(GPX.ringArea([a, b]), 0);
  assert.strictEqual(g.points.length, 4);

  // a 1 x 1 degree cell checked against direct numerical integration of the ellipsoid
  const A = 6378137, F = 1 / 298.257223563, E2 = F * (2 - F);
  let sum = 0;
  const N = 20000;
  for (let i = 0; i < N; i++) {
    const phi = ((30 + (i + 0.5) / N) * Math.PI) / 180, w = 1 - E2 * Math.sin(phi) ** 2;
    sum += ((A * (1 - E2)) / w ** 1.5) * (A / Math.sqrt(w)) * Math.cos(phi) * (Math.PI / 180 / N);
  }
  const cell = sum * (Math.PI / 180);
  const got = GPX.ringArea([{ lat: 30, lon: -88 }, { lat: 31, lon: -88 }, { lat: 31, lon: -87 }, { lat: 30, lon: -87 }]);
  assert.ok(Math.abs(got - cell) / cell < 1e-8, got + ' vs ' + cell);
  // across the antimeridian
  const anti = GPX.ringArea([{ lat: 30, lon: 179.5 }, { lat: 31, lon: 179.5 }, { lat: 31, lon: -179.5 }, { lat: 30, lon: -179.5 }]);
  assert.ok(Math.abs(anti - cell) / cell < 1e-8);
});

test('polygons round-trip through GPX as closed tracks of type Polygon', () => {
  const ring = [{ lat: 30, lon: -87 }, { lat: 30.01, lon: -87 }, { lat: 30.01, lon: -86.99 }, { lat: 30, lon: -86.99 }];
  const poly = { name: 'Area 1', polygon: true, type: 'Polygon', segments: [ring] };
  const xml = GPX.serialize({ tracks: [poly] });
  assert.strictEqual((xml.match(/<trkpt /g) || []).length, 5, 'written closed');
  assert.ok(xml.includes('<type>Polygon</type>'));
  const back = GPX.parse(xml).tracks[0];
  assert.strictEqual(back.polygon, true);
  assert.strictEqual(back.segments[0].length, 4, 'closing point removed again');
  assert.ok(Math.abs(GPX.ringArea(back.segments[0]) - GPX.ringArea(ring)) < 1e-6);
  const plain = GPX.parse(GPX.serialize({ tracks: [{ name: 'T', segments: [ring] }] })).tracks[0];
  assert.ok(!plain.polygon);
});

test('folders round-trip: waypoint folders, empty folders and folder order', () => {
  const d = GPX.parse(SAMPLE);
  const w = d.waypoints[0];
  w.folder = 'Reefs & <Wrecks>';
  const extra = { id: 'x', lat: 30, lon: -87, ele: null, time: '', name: 'Loose', cmt: '', desc: '', sym: '', type: '', ext: '', folder: 'Spots' };
  const xml = GPX.serialize({ waypoints: [w, extra], routes: [], tracks: [], folders: ['Empty one', 'Reefs & <Wrecks>'] });
  const back = GPX.parse(xml);
  assert.deepStrictEqual(back.folders, ['Empty one', 'Reefs & <Wrecks>', 'Spots']);
  assert.strictEqual(back.waypoints[0].folder, 'Reefs & <Wrecks>');
  assert.strictEqual(back.waypoints[1].folder, 'Spots');
  // the Garmin extension next to ours survives, and ours is not kept in ext as well
  assert.ok(back.waypoints[0].ext.includes('Depth') && !back.waypoints[0].ext.includes('folder'));
  assert.ok(!back.waypoints[1].ext);
  assert.ok(/xmlns:gpxpro="[^"]+"/.test(xml) && (xml.match(/<gpxpro:folder>/g) || []).length === 5);
  // stable on a second pass
  assert.strictEqual(GPX.serialize(back, { time: 'T' }), GPX.serialize(GPX.parse(GPX.serialize(back, { time: 'T' })), { time: 'T' }));
});

test('files without folders stay free of GPX Pro extensions', () => {
  const d = GPX.parse(SAMPLE);
  assert.deepStrictEqual(d.folders, []);
  assert.ok(d.waypoints.every((w) => w.folder === ''));
  const xml = GPX.serialize(d);
  assert.ok(!/gpxpro/.test(xml));
});

for (const f of process.argv.slice(2)) {
  test('round trip of ' + path.basename(f), () => {
    const d1 = GPX.parse(fs.readFileSync(f, 'utf8'));
    const d2 = GPX.parse(GPX.serialize(d1));
    assert.deepStrictEqual(strip(d2), strip(d1));
    console.log('      ' + d1.waypoints.length + ' wpt, ' + d1.routes.length + ' rte, ' + d1.tracks.length + ' trk');
  });
}

console.log(passed + ' tests passed');
