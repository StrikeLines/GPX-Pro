// Tests for the third-party format readers (formats.js) and the KMZ zip code (zip.js).
// Usage: node test/test-formats.js [file.adm|.usr|.hwr|.ht|.kml|.kmz ...]
// The sample files are built here byte by byte from the published format descriptions. Real files given on
// the command line are read too, and what was found in them is printed.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const win = new JSDOM('').window;
global.DOMParser = win.DOMParser;
global.XMLSerializer = win.XMLSerializer;
const GPX = require(path.join(__dirname, '..', 'src', 'gpx.js'));
const Formats = require(path.join(__dirname, '..', 'src', 'formats.js'));
const zip = require(path.join(__dirname, '..', 'src', 'zip.js'));

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  ok  ' + name);
}
const near = (a, b, eps, what) => assert.ok(Math.abs(a - b) <= eps, (what || '') + ' ' + a + ' vs ' + b);

/** Little/big-endian byte writer. */
function W(le = true) {
  const parts = [];
  const w = {
    u8: (v) => { parts.push(Buffer.from([v & 255])); return w; },
    i16: (v) => { const b = Buffer.alloc(2); le ? b.writeInt16LE(v) : b.writeInt16BE(v); parts.push(b); return w; },
    u16: (v) => { const b = Buffer.alloc(2); le ? b.writeUInt16LE(v) : b.writeUInt16BE(v); parts.push(b); return w; },
    i32: (v) => { const b = Buffer.alloc(4); le ? b.writeInt32LE(v) : b.writeInt32BE(v); parts.push(b); return w; },
    u32: (v) => { const b = Buffer.alloc(4); le ? b.writeUInt32LE(v >>> 0) : b.writeUInt32BE(v >>> 0); parts.push(b); return w; },
    f32: (v) => { const b = Buffer.alloc(4); b.writeFloatLE(v); parts.push(b); return w; },
    f64: (v) => { const b = Buffer.alloc(8); b.writeDoubleLE(v); parts.push(b); return w; },
    fix: (s, n) => { const b = Buffer.alloc(n); b.write(s, 'latin1'); parts.push(b); return w; },
    raw: (b) => { parts.push(Buffer.from(b)); return w; },
    str8: (s) => { const b = Buffer.from(s, 'utf8'); w.i32(b.length); parts.push(b); return w; },
    str16: (s) => { const b = Buffer.from(s, 'utf16le'); w.i32(b.length); parts.push(b); return w; },
    get length() { return parts.reduce((n, b) => n + b.length, 0); },
    buf: () => Buffer.concat(parts),
  };
  return w;
}

// ------------------------------------------------------------------ Garmin ADM

const mapUnit = (deg) => Math.round(deg / (360 / 4294967296));
const admTime = (iso) => Date.parse(iso) / 1000 - 631065600;

/** One ADM subfile: main record (with the data record) and checksum record. */
function admSubfile(kind, tables, body) {
  // tables: arrays of [type, len]; body(w, base) writes the records, base = absolute offset of the body
  const nPtr = kind === 0 ? 2 : 3;
  const head = 15 + 6 + nPtr * 8;
  const tabStarts = [];
  let at = head;
  for (const t of tables) { tabStarts.push(at); at += t.length * 4; }
  const bodyW = W();
  const counts = body(bodyW, at);
  const data = W();
  data.u16(2).u32(6 + nPtr * 8 + tables.reduce((n, t) => n + t.length * 4, 0) + bodyW.length);
  tables.forEach((t, i) => data.u32(tabStarts[i]).u32(t.length));
  data.u32(at).u32(counts);
  for (const t of tables) for (const [ty, len] of t) data.u16(ty).u16(len);
  data.raw(bodyW.buf());
  const main = W().u16(0).u32(15 + data.length).u8(kind).u32(15).u32(100).raw(data.buf()).buf();
  const sum = main.reduce((s, b) => s + b, 0) >>> 0;
  return Buffer.concat([main, W().u16(1).u32(10).u32(sum).buf()]);
}

/** The IMG/ADM container around subfiles { 'USERDATA.WPT': Buffer }, 512-byte clusters. */
function admContainer(files, xor) {
  const names = Object.keys(files);
  const tableAt = 2, entries = names.length + 1;
  const ctrlSectors = tableAt + entries;
  const clusters = [];
  let next = ctrlSectors;
  for (const n of names) { const c = Math.ceil(files[n].length / 512); clusters.push([...Array(c).keys()].map((k) => next + k)); next += c; }
  const out = Buffer.alloc(next * 512);
  out.write('DSKIMG', 0x10, 'latin1'); out.writeUInt16LE(512, 0x16);
  out[0x0e] = 1; out[0x40] = tableAt; out.write('GARMIN', 0x41, 'latin1'); out.write('USERDATA', 0x49, 'latin1');
  out[0x61] = 9; out[0x62] = 0; out.writeUInt16LE(next, 0x63); out[0x1fe] = 0x55; out[0x1ff] = 0xaa;
  const entry = (i, name, ext, size, special, cl) => {
    const at = (tableAt + i) * 512;
    out[at] = 1; out.write(name.padEnd(8), at + 1, 'latin1'); out.write(ext.padEnd(3), at + 9, 'latin1');
    out.writeUInt32LE(size, at + 0x0c); out[at + 0x10] = special;
    for (let k = 0; k < 240; k++) out.writeUInt16LE(k < cl.length ? cl[k] : 0xffff, at + 0x20 + k * 2);
  };
  entry(0, '', '', ctrlSectors * 512, 1, [...Array(ctrlSectors).keys()]);
  names.forEach((n, i) => {
    const [base, ext] = n.split('.');
    entry(i + 1, base, ext, files[n].length, 0, clusters[i]);
    files[n].copy(out, clusters[i][0] * 512);
  });
  if (xor) { for (let i = 0; i < out.length; i++) out[i] ^= xor; }
  return out;
}

function sampleAdm(xor) {
  const wptFields = [[1, 4], [2, 4], [20, 30], [21, 40], [22, 2], [23, 1], [24, 4], [25, 4], [26, 4]];
  const wpts = [
    { lat: 30.123456, lon: -86.654321, name: 'Liberty Ship', notes: 'Big fish here', sym: 19, depth: 31.5, time: '2023-06-01T12:00:00Z' },
    { lat: 29.5, lon: -87.25, name: 'Ledge 2', notes: '', sym: 213, depth: 1e25, time: null },
    { lat: 29.75, lon: -86.9, name: 'Mystery', notes: '', sym: 4242, depth: 1e25, time: null },
  ];
  const wpt = admSubfile(0, [wptFields], (w) => {
    for (const p of wpts) {
      w.i32(mapUnit(p.lat)).i32(mapUnit(p.lon)).fix(p.name, 30).fix(p.notes, 40).u16(p.sym).u8(3)
        .f32(p.depth).f32(1e25).u32(p.time ? admTime(p.time) : 0xffffffff);
    }
    return wpts.length;
  });
  const rte = admSubfile(2, [[[200, 30], [201, 2], [202, 4]], [[0, 1], [1, 4], [2, 4], [20, 30], [22, 2]]], (w, base) => {
    const pts = [[30.1, -86.6, 'RP1'], [30.2, -86.5, 'RP2'], [30.3, -86.4, 'RP3']];
    w.fix('To the reef', 30).u16(pts.length).u32(base + 36);
    for (const [la, lo, n] of pts) w.u8(2).i32(mapUnit(la)).i32(mapUnit(lo)).fix(n, 30).u16(18);
    return 1;
  });
  const trk = admSubfile(3, [[[300, 30], [301, 2], [302, 1], [303, 1], [304, 4]], [[500, 4], [501, 4], [502, 4], [503, 4], [504, 1], [505, 4]]], (w, base) => {
    const n = 300; // more than one 512-byte cluster
    w.fix('Trip home', 30).u16(n).u8(0).u8(9).u32(base + 38);
    for (let i = 0; i < n; i++) {
      w.i32(mapUnit(30 + i * 0.001)).i32(mapUnit(-86 - i * 0.001)).u32(admTime('2023-06-01T13:00:00Z') + i)
        .f32(i % 2 ? 20 + i / 10 : 1e25).u8(i === 0 ? 1 : 0).f32(1e25);
    }
    return 1;
  });
  return admContainer({ 'USERDATA.WPT': wpt, 'USERDATA.RTE': rte, 'USERDATA.TRK': trk }, xor);
}

const viaGpx = (d) => GPX.parse(GPX.serialize(d)); // what the app does with every import

test('ADM: container subfiles found by name, also across clusters', () => {
  const subs = Formats.admSubfiles(new Uint8Array(sampleAdm()));
  assert.deepStrictEqual(subs.map((s) => s.name).sort(), ['USERDATA.RTE', 'USERDATA.TRK', 'USERDATA.WPT']);
  assert.ok(subs.find((s) => s.name === 'USERDATA.TRK').bytes.length > 1024);
});

test('ADM: waypoints with names, notes, symbols, depth and time', () => {
  const d = Formats.readAdm(new Uint8Array(sampleAdm()));
  assert.strictEqual(d.waypoints.length, 3);
  const [a, b, c] = d.waypoints;
  near(a.lat, 30.123456, 1e-6, 'lat'); near(a.lon, -86.654321, 1e-6, 'lon');
  assert.strictEqual(a.name, 'Liberty Ship');
  assert.strictEqual(a.cmt, 'Big fish here');
  assert.strictEqual(a.sym, 'Shipwreck');
  assert.strictEqual(a.time, '2023-06-01T12:00:00Z');
  assert.ok(/<gpxx:Depth>31.5<\/gpxx:Depth>/.test(a.ext), a.ext);
  assert.strictEqual(b.sym, 'Ledge');
  assert.strictEqual(b.ext, '');
  assert.strictEqual(b.time, '');
  assert.strictEqual(c.sym, 'Garmin symbol 4242');
});

test('ADM: routes and tracks with their points', () => {
  const d = viaGpx(Formats.readAdm(new Uint8Array(sampleAdm())));
  assert.strictEqual(d.routes.length, 1);
  assert.strictEqual(d.routes[0].name, 'To the reef');
  assert.deepStrictEqual(d.routes[0].points.map((p) => p.name), ['RP1', 'RP2', 'RP3']);
  assert.strictEqual(d.routes[0].points[0].sym, 'Waypoint');
  near(d.routes[0].points[2].lon, -86.4, 1e-6);
  assert.strictEqual(d.tracks.length, 1);
  assert.strictEqual(d.tracks[0].name, 'Trip home');
  const pts = d.tracks[0].segments[0];
  assert.strictEqual(pts.length, 300);
  near(pts[299].lat, 30.299, 1e-6);
  assert.strictEqual(pts[1].time, '2023-06-01T13:00:01Z');
  assert.ok(/<gpxtpx:depth>20.1<\/gpxtpx:depth>/.test(pts[1].ext), pts[1].ext);
  assert.strictEqual(pts[0].ext, '');
});

test('ADM: an obfuscated (XORed) file reads the same', () => {
  const d = Formats.readAdm(new Uint8Array(sampleAdm(0x5a)));
  assert.strictEqual(d.waypoints.length, 3);
  assert.strictEqual(d.tracks[0].segments[0].length, 300);
});

test('ADM: other files are refused with a clear message', () => {
  assert.throws(() => Formats.readAdm(new Uint8Array(4096)), /not a Garmin ADM/);
});

// ------------------------------------------------------------------ Lowrance USR

const SEMI = 6356752.3142, R = Math.PI / 180;
const usrY = (lat) => Math.round(SEMI * Math.log(Math.tan((lat * R + Math.PI / 2) / 2)));
const usrX = (lon) => Math.round(lon * R * SEMI);

function sampleUsr2or3(ver) {
  const w = W().i16(ver).i16(0);
  const wptBody = (lat, lon, name, desc, t, icon, depthFt) => {
    w.i32(usrY(lat)).i32(usrX(lon)).f32(32.8084).str8(name).str8(desc).i32(t).i32(icon).i16(0);
    if (ver === 3) w.f32(depthFt);
  };
  w.i16(2);
  w.i16(0); wptBody(30.5, -86.5, 'Reef A', 'notes A', 1000, 10002, 100);
  w.i16(1); wptBody(30.6, -86.4, 'Reef B', '', 0, 10003, 99999);
  w.i16(1); // routes
  w.str8('Run 1').i16(2).u8(0);
  wptBody(30.5, -86.5, 'Reef A', '', 0, 10002, 99999);
  wptBody(30.6, -86.4, 'Reef B', '', 0, 10003, 99999);
  w.i16(1).i32(usrY(30.7)).i32(usrX(-86.3)).i32(10010); // one event marker
  w.i16(1); // trails
  w.str8('Trail 1').u8(1).i16(5).i16(10000);
  w.i16(3);
  for (let i = 0; i < 3; i++) w.i32(usrY(30 + i * 0.01)).i32(usrX(-86 - i * 0.01)).u8(1);
  w.i16(2);
  for (let i = 3; i < 5; i++) w.i32(usrY(30 + i * 0.01)).i32(usrX(-86 - i * 0.01)).u8(i === 3 ? 0 : 1); // break before point 3
  return w.buf();
}

function sampleUsr4or5(ver) {
  const v5 = ver >= 5;
  const w = W().i16(ver).i16(0).i32(10).str8('My file').str8('06/01/2023').i32(2460097).i32(0).u8(0).u32(12345).str8('desc');
  const ids = [[1, 2, 3, 4], [5, 6, 7, 8]];
  const wpts = [[30.5, -86.5, 'Spot ☆', 'deep', 38, 0], [30.6, -86.4, 'Spot 2', '', 1, 0]];
  w.i32(wpts.length);
  wpts.forEach(([lat, lon, name, desc, icon, color], i) => {
    if (v5) ids[i].forEach((v) => w.u32(v));
    w.u32(99).u32(i).u32(0).i16(2).str16(name);
    if (v5) w.i32(99);
    w.i32(usrX(lon)).i32(usrY(lat)).i32(0).i16(icon).i16(color).str16(desc).f32(0)
      .i32(2460097).i32(3600 * 1000).u8(0).f32(i === 0 ? 50 : 0).i32(0).i32(0).i32(0);
  });
  w.i32(1); // routes
  if (v5) [9, 9, 9, 9].forEach((v) => w.u32(v));
  w.u32(99).u32(7).u32(0).i16(1).str16('Route ☆');
  if (v5) w.i32(99);
  w.i32(3);
  for (const i of [1, 0, 1]) { if (v5) ids[i].forEach((v) => w.u32(v)); else w.u32(99).u32(i).u32(0); }
  if (v5) w.i32(0).i32(0).u8(0);
  w.u8(0);
  w.i32(1); // trails
  const sv = v5 ? 5 : 4;
  w.u32(99).u32(8).u32(0).i16(sv).str16('Trail ☆').i32(0).i32(0).str16('trail desc').i32(0).i32(0).raw([0, 0, 0]);
  w.i32(2); for (let i = 0; i < 2; i++) { if (sv === 5) w.i32(0); else w.u8(0); }
  w.i32(3);
  for (let i = 0; i < 3; i++) {
    w.i16(0).u8(i === 2 ? 3 : i === 0 ? 3 : 1).i32(1685620800 + i).f64((-86 - i * 0.01) * R).f64((30 + i * 0.01) * R).i32(i).raw(Buffer.alloc(i * 5)); // flag 3 starts a piece of the trail
  }
  return w.buf();
}

test('USR v2 and v3: waypoints, route legs, event marker and trail with a break', () => {
  for (const ver of [2, 3]) {
    const d = Formats.readUsr(new Uint8Array(sampleUsr2or3(ver)));
    assert.strictEqual(d.waypoints.length, 3, 'v' + ver);
    const a = d.waypoints[0];
    near(a.lat, 30.5, 1e-5, 'lat'); near(a.lon, -86.5, 1e-5, 'lon');
    assert.strictEqual(a.name, 'Reef A');
    assert.strictEqual(a.desc, 'notes A');
    near(a.ele, 10, 1e-3, 'ele');
    assert.strictEqual(a.sym, 'Lowrance icon 10002');
    assert.strictEqual(a.time, new Date((1000 + 946706400) * 1000).toISOString().replace('.000Z', 'Z'));
    if (ver === 3) assert.ok(/<gpxx:Depth>30.48<\/gpxx:Depth>/.test(a.ext), a.ext);
    else assert.strictEqual(a.ext, '');
    assert.strictEqual(d.waypoints[1].ext, ''); // 99999: no depth
    assert.strictEqual(d.waypoints[2].name, 'Event Marker 1');
    assert.strictEqual(d.routes.length, 1);
    assert.deepStrictEqual(d.routes[0].points.map((p) => p.name), ['Reef A', 'Reef B']);
    assert.strictEqual(d.tracks.length, 1);
    assert.deepStrictEqual(d.tracks[0].segments.map((s) => s.length), [3, 2]);
    near(d.tracks[0].segments[1][1].lat, 30.04, 1e-5);
  }
});

test('USR v4, v5 and v6: UTF-16 names, routes by reference, trails in radians', () => {
  for (const ver of [4, 5, 6]) {
    const d = viaGpx(Formats.readUsr(new Uint8Array(sampleUsr4or5(ver))));
    assert.strictEqual(d.waypoints.length, 2, 'v' + ver);
    const a = d.waypoints[0];
    assert.strictEqual(a.name, 'Spot ☆');
    assert.strictEqual(a.desc, 'deep');
    near(a.lat, 30.5, 1e-5); near(a.lon, -86.5, 1e-5);
    assert.strictEqual(a.sym, 'fish');
    assert.strictEqual(a.time, '2023-06-01T01:00:00Z');
    assert.ok(/<gpxx:Depth>15.24<\/gpxx:Depth>/.test(a.ext), a.ext);
    assert.strictEqual(d.waypoints[1].sym, 'diamond,blue');
    assert.strictEqual(d.routes.length, 1);
    assert.strictEqual(d.routes[0].name, 'Route ☆');
    assert.deepStrictEqual(d.routes[0].points.map((p) => p.name), ['Spot 2', 'Spot ☆', 'Spot 2']);
    assert.strictEqual(d.tracks.length, 1);
    assert.strictEqual(d.tracks[0].name, 'Trail ☆');
    assert.deepStrictEqual(d.tracks[0].segments.map((sg) => sg.length), [2, 1]);
    const pts = [].concat(...d.tracks[0].segments);
    near(pts[2].lat, 30.02, 1e-9); near(pts[2].lon, -86.02, 1e-9);
    assert.strictEqual(pts[1].time, '2023-06-01T12:00:01Z');
  }
});

test('USR: a cut-short file keeps what was read; other files are refused', () => {
  const full = sampleUsr4or5(5);
  const d = Formats.readUsr(new Uint8Array(full.subarray(0, full.length - 40)));
  assert.strictEqual(d.waypoints.length, 2);
  assert.ok(d.skipped >= 1);
  assert.throws(() => Formats.readUsr(new Uint8Array([9, 0, 0, 0])), /not a Lowrance USR/);
});

// ------------------------------------------------------------------ Humminbird

const HB_A = 6378388.0, HB_EAST = 20038297.0, HB_COS2 = 0.9966349016452 ** 2;
const hbE = (lon) => Math.round((lon / 180) * HB_EAST);
const hbN = (lat) => Math.round(HB_A * Math.log(Math.tan(Math.PI / 4 + Math.atan(HB_COS2 * Math.tan(lat * R)) / 2)));

function sampleHwr() {
  const w = W(false);
  const wpt = (num, status, icon, depthCm, t, lat, lon, name, magic = 0x02020024) =>
    w.u32(magic).u16(num).u16(0).u8(status).u8(icon).u16(depthCm).u32(t).i32(hbE(lon)).i32(hbN(lat)).fix(name, 12);
  wpt(0, 1, 3, 1234, 1685620800, 30.5, -86.5, 'FISH HOLE');
  wpt(1, 2, 13, 0, 0, 30.6, -86.4, 'WRECK', 0x02030024);
  wpt(2, 0, 0, 0, 0, 30.7, -86.3, 'DELETED');
  wpt(3, 16, 0, 0, 0, 30.7, -86.3, 'GROUP');
  w.u32(0x03030088).u16(0).u16(0).u8(1).u8(0).u8(0).u8(3).u32(0).fix('HOME RUN', 20);
  const refs = [1, 0, 7];
  for (let i = 0; i < 50; i++) w.u16(i < refs.length ? refs[i] : 0);
  return w.buf();
}

function sampleHt() {
  const w = W(false);
  const pts = [[30, -86], [30.001, -86.001], [30.0015, -86.003], [30.004, -86.002]];
  const e0 = hbE(pts[0][1]), n0 = hbN(pts[0][0]);
  w.u32(0x01030000).u16(0).u16(0).u16(pts.length).u16(0).u32(1685620800).i32(e0).i32(n0).i32(0).i32(0)
    .i32(0).i32(0).i32(0).i32(0).fix('TRACK 1', 20);
  let pe = e0, pn = n0;
  pts.slice(1).forEach(([lat, lon], i) => {
    const e = hbE(lon), n = hbN(lat);
    w.i16(e - pe).i16(n - pn).u16(i === 1 ? 1550 : 0);
    pe = e; pn = n;
  });
  const used = w.length;
  w.raw(Buffer.alloc(131080 - used));
  return w.buf();
}

test('Humminbird HWR: waypoints by status, icons, depth, routes by number', () => {
  const d = Formats.readHumminbird(new Uint8Array(sampleHwr()));
  assert.deepStrictEqual(d.waypoints.map((w) => w.name), ['FISH HOLE', 'WRECK']);
  const a = d.waypoints[0];
  near(a.lat, 30.5, 1e-5); near(a.lon, -86.5, 1e-5);
  assert.strictEqual(a.sym, 'Fish');
  assert.strictEqual(a.time, '2023-06-01T12:00:00Z');
  assert.ok(/<gpxx:Depth>12.34<\/gpxx:Depth>/.test(a.ext), a.ext);
  assert.strictEqual(d.waypoints[1].sym, 'Wreck');
  assert.strictEqual(d.routes.length, 1);
  assert.strictEqual(d.routes[0].name, 'HOME RUN');
  assert.deepStrictEqual(d.routes[0].points.map((p) => p.name), ['WRECK', 'FISH HOLE']); // number 7 does not exist
  assert.strictEqual(d.skipped, 1);
});

test('Humminbird HT: track from start point and deltas, depth, end time', () => {
  const d = viaGpx(Formats.readHumminbird(new Uint8Array(sampleHt())));
  assert.strictEqual(d.tracks.length, 1);
  assert.strictEqual(d.tracks[0].name, 'TRACK 1');
  const pts = d.tracks[0].segments[0];
  assert.strictEqual(pts.length, 4);
  near(pts[3].lat, 30.004, 1e-5); near(pts[3].lon, -86.002, 1e-5);
  near(pts[2].lat, 30.0015, 1e-5);
  assert.ok(/<gpxtpx:depth>15.5<\/gpxtpx:depth>/.test(pts[2].ext), pts[2].ext);
  assert.strictEqual(pts[3].time, '2023-06-01T12:00:00Z');
  assert.throws(() => Formats.readHumminbird(new Uint8Array([1, 2, 3, 4, 5, 6])), /not a Humminbird/);
});

// ------------------------------------------------------------------ KML / KMZ

const KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">
<Document><name>Trip</name>
  <Folder><name>Reefs</name>
    <Placemark><name>Reef &amp; Rock</name><description><![CDATA[<b>Good</b> spot<br/>line 2]]></description>
      <TimeStamp><when>2023-06-01T12:00:00Z</when></TimeStamp>
      <Point><coordinates>-86.5,30.5,0</coordinates></Point></Placemark>
    <Folder><name>Deep</name>
      <Placemark><name>Deep one</name><Point><coordinates> -86.6 , 30.6 </coordinates></Point></Placemark>
    </Folder>
  </Folder>
  <Placemark><name>Loose</name><Point><coordinates>-86.7,30.7,12.5</coordinates></Point></Placemark>
  <Placemark><name>Path</name><LineString><coordinates>-86,30 -86.1,30.1 -86.2,30.2</coordinates></LineString></Placemark>
  <Placemark><name>Two parts</name><MultiGeometry>
    <LineString><coordinates>-86,30 -86.1,30.1</coordinates></LineString>
    <LineString><coordinates>-86.3,30.3 -86.4,30.4</coordinates></LineString></MultiGeometry></Placemark>
  <Placemark><name>Area</name><Polygon><outerBoundaryIs><LinearRing>
    <coordinates>-86,30 -86.1,30 -86.1,30.1 -86,30.1 -86,30</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
  <Placemark><name>GPS log</name><gx:Track>
    <when>2023-06-01T12:00:00Z</when><when>2023-06-01T12:00:05Z</when>
    <gx:coord>-86 30 0</gx:coord><gx:coord>-86.001 30.001 0</gx:coord></gx:Track></Placemark>
</Document></kml>`;

test('KML: placemarks become waypoints in their folders, paths tracks, polygons areas', () => {
  const d = viaGpx(Formats.readKml(KML));
  assert.deepStrictEqual(d.waypoints.map((w) => w.name), ['Reef & Rock', 'Deep one', 'Loose']);
  assert.deepStrictEqual(d.waypoints.map((w) => w.folder), ['Reefs', 'Deep', '']);
  assert.deepStrictEqual(d.folders, ['Reefs', 'Deep']);
  assert.strictEqual(d.waypoints[0].desc, 'Good spot\nline 2');
  assert.strictEqual(d.waypoints[0].time, '2023-06-01T12:00:00Z');
  assert.strictEqual(d.waypoints[0].ele, null);
  assert.strictEqual(d.waypoints[2].ele, 12.5);
  near(d.waypoints[1].lat, 30.6, 1e-9);
  assert.deepStrictEqual(d.tracks.map((t) => t.name), ['Path', 'Two parts', 'Area', 'GPS log']);
  assert.deepStrictEqual(d.tracks[1].segments.map((s) => s.length), [2, 2]);
  assert.ok(d.tracks[2].polygon);
  assert.strictEqual(d.tracks[2].segments[0].length, 4);
  assert.strictEqual(d.tracks[3].segments[0][1].time, '2023-06-01T12:00:05Z');
  assert.throws(() => Formats.readKml('<gpx/>'), /not a KML/);
});

test('KML export reads back with the same items and folders', () => {
  const src = viaGpx(Formats.readKml(KML));
  src.routes = [{ name: 'R <1>', cmt: '', desc: 'd', type: '', number: '', ext: '', points: src.waypoints.map((w) => Object.assign({}, w)) }];
  const kml = Formats.writeKml(src, { name: 'Test' });
  assert.ok(new win.DOMParser().parseFromString(kml, 'application/xml').getElementsByTagName('parsererror').length === 0);
  const back = viaGpx(Formats.readKml(kml));
  assert.deepStrictEqual(back.waypoints.map((w) => w.name), ['Reef & Rock', 'Deep one', 'Loose']);
  assert.deepStrictEqual(back.waypoints.map((w) => w.folder).sort(), ['', 'Deep', 'Reefs']);
  assert.deepStrictEqual(back.tracks.map((t) => t.name), ['R <1>', 'Path', 'Two parts', 'Area', 'GPS log']);
  assert.ok(back.tracks[3].polygon);
});

test('KMZ: zip and unzip, doc.kml preferred', () => {
  const kmz = zip.zipOne('doc.kml', KML);
  assert.strictEqual(zip.kmlFromKmz(kmz), KML);
  assert.strictEqual(zip.crc32(Buffer.from('123456789')), 0xcbf43926);
  assert.throws(() => zip.kmlFromKmz(Buffer.from('not a zip at all, really not a zip file')), /not a ZIP/);
});

// ------------------------------------------------------------------ line colours

const GARMIN_GPX = '<?xml version="1.0"?><gpx xmlns="http://www.topografix.com/GPX/1/1" ' +
  'xmlns:gpxx="http://www.garmin.com/xmlschemas/GpxExtensions/v3" xmlns:x="urn:other" version="1.1" creator="t">' +
  '<trk><name>Blue</name><extensions><x:keep>1</x:keep><gpxx:TrackExtension><gpxx:DisplayColor>DarkBlue</gpxx:DisplayColor>' +
  '</gpxx:TrackExtension></extensions><trkseg><trkpt lat="30" lon="-86"/><trkpt lat="30.1" lon="-86"/></trkseg></trk>' +
  '<trk><name>Plain</name><trkseg><trkpt lat="30" lon="-86"/><trkpt lat="30.1" lon="-86"/></trkseg></trk>' +
  '<rte><name>Osm</name><extensions><x:color>#ff3300</x:color></extensions><rtept lat="30" lon="-86"/></rte></gpx>';

test('GPX line colours: read Garmin and other programs, set, change and clear', () => {
  const d = GPX.parse(GARMIN_GPX);
  assert.strictEqual(GPX.lineColor(d.tracks[0]), 'DarkBlue');
  assert.strictEqual(GPX.colorHex('DarkBlue'), '#00008b');
  assert.strictEqual(GPX.lineColor(d.tracks[1]), '');
  assert.strictEqual(GPX.lineColor(d.routes[0]), '#ff3300');
  GPX.setLineColor(d.tracks[0], 'Red', 'Track');
  GPX.setLineColor(d.tracks[1], 'Green', 'Track');
  GPX.setLineColor(d.routes[0], 'Magenta', 'Route');
  let b = GPX.parse(GPX.serialize(d));
  assert.deepStrictEqual(b.tracks.map(GPX.lineColor), ['Red', 'Green']);
  assert.strictEqual(GPX.lineColor(b.routes[0]), 'Magenta');
  assert.ok(/keep/.test(b.tracks[0].ext), 'other extensions are kept');
  assert.strictEqual((b.tracks[0].ext.match(/DisplayColor>/g) || []).length, 2, 'one DisplayColor element');
  assert.ok(/RouteExtension/.test(b.routes[0].ext) && !/x:color/.test(b.routes[0].ext));
  GPX.setLineColor(b.tracks[0], '', 'Track');
  GPX.setLineColor(b.tracks[1], '', 'Track');
  b = GPX.parse(GPX.serialize(b));
  assert.strictEqual(GPX.lineColor(b.tracks[0]), '');
  assert.ok(/keep/.test(b.tracks[0].ext) && !/TrackExtension/.test(b.tracks[0].ext), b.tracks[0].ext);
  assert.strictEqual(b.tracks[1].ext, '', 'nothing left behind');
});

const KML_STYLED = '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>' +
  '<Style id="red"><LineStyle><color>ff0000ff</color></LineStyle></Style>' +
  '<Style id="hl"><LineStyle><color>ffffffff</color></LineStyle></Style>' +
  '<StyleMap id="map"><Pair><key>normal</key><styleUrl>#red</styleUrl></Pair><Pair><key>highlight</key><styleUrl>#hl</styleUrl></Pair></StyleMap>' +
  '<Placemark><name>ByMap</name><styleUrl>#map</styleUrl><LineString><coordinates>-86,30 -86,30.1</coordinates></LineString></Placemark>' +
  '<Placemark><name>Inline</name><Style><LineStyle><color>ffff0000</color></LineStyle></Style><LineString><coordinates>-86,30 -86,30.1</coordinates></LineString></Placemark>' +
  '<Placemark><name>Yellowish</name><styleUrl>#y</styleUrl><Style><LineStyle><color>ff10f0f0</color></LineStyle></Style><LineString><coordinates>-86,30 -86,30.1</coordinates></LineString></Placemark>' +
  '<Placemark><name>None</name><LineString><coordinates>-86,30 -86,30.1</coordinates></LineString></Placemark>' +
  '</Document></kml>';

test('KML line colours: styles, style maps and inline styles in, colours out', () => {
  const d = viaGpx(Formats.readKml(KML_STYLED));
  assert.deepStrictEqual(d.tracks.map(GPX.lineColor), ['Red', 'Blue', 'Yellow', '']);
  const kml = Formats.writeKml(d, { name: 't' });
  assert.ok(/<color>ff2020ff<\/color>/.test(kml), 'red written as aabbggrr');
  const back = viaGpx(Formats.readKml(kml));
  assert.deepStrictEqual(back.tracks.map(GPX.lineColor), ['Red', 'Blue', 'Yellow', '']);
});

// ------------------------------------------------------------------ real files from the command line

for (const f of process.argv.slice(2)) {
  const ext = path.extname(f).slice(1).toLowerCase();
  const rec = ext === 'kmz' ? { format: 'kml', text: zip.kmlFromKmz(fs.readFileSync(f)) }
    : ext === 'kml' ? { format: 'kml', text: fs.readFileSync(f, 'utf8') }
      : { format: ext, data: new Uint8Array(fs.readFileSync(f)) };
  const d = viaGpx(Formats.read(rec));
  const nPts = d.tracks.reduce((n, t) => n + t.segments.reduce((m, s) => m + s.length, 0), 0);
  console.log('  ' + path.basename(f) + ': ' + d.waypoints.length + ' waypoints, ' + d.routes.length + ' routes, ' +
    d.tracks.length + ' tracks (' + nPts + ' points)');
  for (const w of d.waypoints.slice(0, 5)) console.log('      ' + w.name + '  ' + w.lat.toFixed(6) + ', ' + w.lon.toFixed(6) + '  ' + w.sym);
}

console.log(passed + ' format tests passed');
