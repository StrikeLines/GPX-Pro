/*
 * formats.js - readers for third-party waypoint / route / track files, and a KML writer.
 *
 *   Garmin ADM (chartplotter user data, Garmin\UserData\*.adm)
 *   Lowrance / Simrad / B&G USR (user data versions 2 to 6)
 *   Humminbird HWR (waypoints and routes) and HT (tracks)
 *   Google Earth KML (KMZ is unzipped in the main process, see zip.js)
 *
 * Every reader returns the GPX data model of gpx.js without ids: { waypoints, routes, tracks, folders, skipped }.
 * The caller turns that into GPX text with GPX.serialize and parses it back, so imported items are exactly
 * like ones read from a GPX file. Depth, where a format has it, is kept in the Garmin GPX extensions that
 * chartplotters and other programs read.
 *
 * The binary layouts follow published descriptions of the formats: Herbert Oppmann's "Garmin IMG, ADM and TTS
 * Container File Format" and "Garmin UserData (ADM) Subfiles File Format", and the format notes of the GPSBabel
 * project for USR and HWR. The code is written from those descriptions.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./gpx.js'));
  else root.Formats = factory(root.GPX);
})(typeof self !== 'undefined' ? self : this, function (GPX) {
  'use strict';

  const DEG = 180 / Math.PI;

  // ---------------------------------------------------------------- common

  function point(lat, lon) {
    return { lat, lon, ele: null, time: '', name: '', cmt: '', desc: '', sym: '', type: '', ext: '' };
  }
  const waypoint = (lat, lon) => Object.assign(point(lat, lon), { folder: '' });
  const validLL = (lat, lon) => isFinite(lat) && isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);
  const isoTime = (unixSeconds) => {
    if (!isFinite(unixSeconds) || unixSeconds <= 0) return '';
    const d = new Date(Math.round(unixSeconds) * 1000);
    return isNaN(d) || d.getUTCFullYear() < 1980 || d.getUTCFullYear() > 2100 ? '' : d.toISOString().replace('.000Z', 'Z');
  };
  const fixDepth = (m) => (isFinite(m) && m > 0 && m < 12000 ? Math.round(m * 1000) / 1000 : null);
  const GPXX = 'http://www.garmin.com/xmlschemas/GpxExtensions/v3';
  const TPX = 'http://www.garmin.com/xmlschemas/TrackPointExtension/v2';
  const wptDepthExt = (m) => (m === null ? '' :
    '<extensions><gpxx:WaypointExtension xmlns:gpxx="' + GPXX + '"><gpxx:Depth>' + m + '</gpxx:Depth></gpxx:WaypointExtension></extensions>');
  const trkDepthExt = (m) => (m === null ? '' :
    '<extensions><gpxtpx:TrackPointExtension xmlns:gpxtpx="' + TPX + '"><gpxtpx:depth>' + m + '</gpxtpx:depth></gpxtpx:TrackPointExtension></extensions>');
  const result = () => ({ waypoints: [], routes: [], tracks: [], folders: [], skipped: 0 });
  const route = (name) => ({ name: name || '', cmt: '', desc: '', type: '', number: '', ext: '', points: [] });
  const track = (name) => ({ name: name || '', cmt: '', desc: '', type: '', number: '', ext: '', segments: [] });

  function latin1(bytes, start, len) {
    let s = '';
    for (let i = start, end = Math.min(start + len, bytes.length); i < end; i++) {
      if (!bytes[i]) break; // padded with zeros
      s += String.fromCharCode(bytes[i]);
    }
    return s.trim();
  }
  function utf8(bytes, start, len) {
    const b = bytes.subarray(start, start + len);
    return new TextDecoder('utf-8').decode(b).replace(/\u0000+$/, '').trim();
  }
  function utf16le(bytes, start, len) {
    const b = bytes.subarray(start, start + (len & ~1));
    return new TextDecoder('utf-16le').decode(b).replace(/\u0000+$/, '').trim();
  }

  /** Sequential little- or big-endian reader over a Uint8Array; throws RangeError past the end. */
  function Reader(bytes, littleEndian) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const le = littleEndian;
    const r = {
      pos: 0, bytes, dv,
      need(n) { if (n < 0 || r.pos + n > bytes.length) throw new RangeError('unexpected end of file'); },
      left: () => bytes.length - r.pos,
      u8() { r.need(1); return bytes[r.pos++]; },
      i16() { r.need(2); const v = dv.getInt16(r.pos, le); r.pos += 2; return v; },
      u16() { r.need(2); const v = dv.getUint16(r.pos, le); r.pos += 2; return v; },
      i32() { r.need(4); const v = dv.getInt32(r.pos, le); r.pos += 4; return v; },
      u32() { r.need(4); const v = dv.getUint32(r.pos, le); r.pos += 4; return v; },
      f32() { r.need(4); const v = dv.getFloat32(r.pos, le); r.pos += 4; return v; },
      f64() { r.need(8); const v = dv.getFloat64(r.pos, le); r.pos += 8; return v; },
      skip(n) { r.need(n); r.pos += n; },
    };
    return r;
  }

  // ---------------------------------------------------------------- Garmin ADM

  // Symbol numbers used in ADM files, named as Garmin names them in GPX <sym>.
  const ADM_SYMBOLS = {
    0: 'Anchor', 1: 'Bell', 2: 'Diamond, Green', 3: 'Diamond, Red', 4: 'Diver Down Flag 1', 5: 'Diver Down Flag 2',
    6: 'Bank', 7: 'Fishing Area', 8: 'Gas Station', 9: 'Horn', 10: 'Residence', 11: 'Restaurant', 12: 'Light',
    13: 'Bar', 14: 'Skull and Crossbones', 15: 'Square, Green', 16: 'Square, Red', 17: 'Buoy, White', 18: 'Waypoint',
    19: 'Shipwreck', 21: 'Man Overboard', 22: 'Navaid, Amber', 23: 'Navaid, Black', 24: 'Navaid, Blue',
    25: 'Navaid, Green', 26: 'Navaid, Green/Red', 27: 'Navaid, Green/White', 28: 'Navaid, Orange', 29: 'Navaid, Red',
    30: 'Navaid, Red/Green', 31: 'Navaid, Red/White', 32: 'Navaid, Violet', 33: 'Navaid, White',
    34: 'Navaid, White/Green', 35: 'Navaid, White/Red', 36: 'Dot, White', 37: 'Radio Beacon',
    150: 'Boat Ramp', 151: 'Campground', 152: 'Restroom', 153: 'Shower', 154: 'Drinking Water', 155: 'Telephone',
    156: 'Medical Facility', 157: 'Information', 158: 'Parking Area', 159: 'Park', 160: 'Picnic Area',
    161: 'Scenic Area', 162: 'Skiing Area', 163: 'Swimming Area', 164: 'Dam', 165: 'Controlled Area',
    166: 'Danger Area', 167: 'Restricted Area', 168: 'Null', 169: 'Ball Park', 170: 'Car', 171: 'Hunting Area',
    172: 'Shopping Center', 173: 'Lodging', 174: 'Mine', 175: 'Trail Head', 176: 'Truck Stop', 177: 'Exit',
    178: 'Flag', 179: 'Circle with X', 180: 'Open 24 Hours', 181: 'Fishing Hot Spot Facility',
    182: 'Bottom Conditions', 183: 'Tide/Current Prediction Station', 184: 'Anchor Prohibited', 185: 'Beacon',
    186: 'Coast Guard', 187: 'Reef', 188: 'Weed Bed', 189: 'Dropoff', 190: 'Dock', 191: 'Marina',
    192: 'Bait and Tackle', 193: 'Stump', 196: 'Navaid, Dark', 197: 'Exposed Wreck', 198: 'Recommended Anchor',
    199: 'Brush Pile', 200: 'Caution', 201: 'Fishing Area 1', 202: 'Fishing Area 2', 203: 'Fishing Area 3',
    204: 'Fishing Area 4', 205: 'Fishing Area 5', 206: 'Fishing Area 6', 207: 'Fishing Area 7',
    208: 'Fishing Area 8', 209: 'Fishing Area 9', 210: 'Fish Attractor', 211: 'Hump', 212: 'Laydown', 213: 'Ledge',
    214: 'Lilly Pads', 215: 'No Wake Zone', 216: 'Rocks', 217: 'Stop', 218: 'Underwater Grass',
    219: 'Underwater Tree', 220: 'Pin, Yellow', 221: 'Flag, Yellow', 222: 'Diamond, Yellow', 223: 'Circle, Yellow',
    224: 'Square, Yellow', 225: 'Triangle, Yellow',
    8193: 'US Hwy', 8194: 'State Hwy', 8195: 'Mile Marker', 8196: 'TracBack Point', 8197: 'Golf Course',
    8198: 'City (Small)', 8199: 'City (Medium)', 8200: 'City (Large)', 8201: 'Intl freeway hwy',
    8202: 'Intl national hwy', 8203: 'City (Capitol)', 8204: 'Amusement Park', 8205: 'Bowling', 8206: 'Car Rental',
    8207: 'Car Repair', 8208: 'Fast Food', 8209: 'Fitness Center', 8210: 'Movie Theater', 8211: 'Museum',
    8212: 'Pharmacy', 8213: 'Pizza', 8214: 'Post Office', 8215: 'RV Park', 8216: 'School', 8217: 'Stadium',
    8218: 'Department Store', 8219: 'Zoo', 8220: 'Convenience Store', 8221: 'Live Theater',
    8222: 'Ramp intersection', 8223: 'Street intersection', 8226: 'Scales', 8227: 'Toll Booth',
    8228: 'Elevation point', 8229: 'Exit without services', 8230: 'Geographic place name, Man-made',
    8231: 'Geographic place name, water', 8232: 'Geographic place name, land', 8233: 'Bridge', 8234: 'Building',
    8235: 'Cemetery', 8236: 'Church', 8237: 'Civil', 8238: 'Crossing', 8239: 'Ghost Town', 8240: 'Levee',
    8241: 'Military', 8242: 'Oil Field', 8243: 'Tunnel', 8244: 'Beach', 8245: 'Forest', 8246: 'Summit',
    8247: 'Large Ramp intersection', 8248: 'Large exit without services', 8249: 'Police Station',
    8250: 'Gambling/casino', 8251: 'Ski Resort', 8252: 'Ice Skating', 8253: 'Wrecker', 8254: 'Border Crossing (Port Of Entry)',
    8255: 'Geocache', 8256: 'Geocache Found', 8282: 'Water Hydrant', 8284: 'Flag, Blue', 8285: 'Flag, Green',
    8286: 'Flag, Red', 8287: 'Pin, Blue', 8288: 'Pin, Green', 8289: 'Pin, Red', 8290: 'Block, Blue',
    8291: 'Block, Green', 8292: 'Block, Red', 8293: 'Bike Trail', 8294: 'Circle, Red', 8295: 'Circle, Green',
    8296: 'Circle, Blue', 8299: 'Diamond, Blue', 8300: 'Oval, Red', 8301: 'Oval, Green', 8302: 'Oval, Blue',
    8303: 'Rectangle, Red', 8304: 'Rectangle, Green', 8305: 'Rectangle, Blue', 8308: 'Square, Blue',
    8351: 'Triangle, Blue', 8352: 'Triangle, Green', 8353: 'Triangle, Red', 8354: 'Library',
    8355: 'Ground Transportation', 8356: 'City Hall', 8357: 'Winery', 8359: 'Asian Food', 8360: 'Deli',
    8361: 'Italian Food', 8362: 'Seafood', 8363: 'Steak', 8382: 'Multi-Cache', 8383: 'Letterbox Cache',
    8384: 'Puzzle Cache', 16384: 'Airport', 16385: 'Intersection', 16386: 'Non-directional beacon',
    16387: 'VHF Omni-range', 16388: 'Heliport', 16389: 'Private Field', 16390: 'Soft Field', 16391: 'Tall Tower',
    16392: 'Short Tower', 16393: 'Glider Area', 16394: 'Ultralight Area', 16395: 'Parachute Area',
    16396: 'VOR/TACAN', 16397: 'VOR-DME', 16398: 'First approach fix', 16399: 'Localizer Outer Marker',
    16400: 'Missed approach point', 16401: 'TACAN', 16402: 'Seaplane Base',
  };
  (function () { // the long, regular runs of the table
    const contacts = ['Smiley', 'Ball Cap', 'Big Ears', 'Spike', 'Goatee', 'Afro', 'Dreadlocks', 'Female1', 'Female2',
      'Female3', 'Ranger', 'Kung-Fu', 'Sumo', 'Pirate', 'Biker', 'Alien', 'Bug', 'Cat', 'Dog', 'Pig', 'Blonde', 'Clown',
      'Glasses', 'Panda'];
    contacts.forEach((c, i) => { ADM_SYMBOLS[8257 + i] = 'Contact, ' + c; });
    ['Red', 'Green', 'Blue'].forEach((c, ci) => {
      'ABCD'.split('').forEach((l, li) => { ADM_SYMBOLS[8309 + ci * 4 + li] = 'Letter ' + l + ', ' + c; });
      for (let n = 0; n < 10; n++) ADM_SYMBOLS[8321 + ci * 10 + n] = 'Number ' + n + ', ' + c;
    });
    ['ATV', 'Big Game', 'Blind', 'Blood Trail', 'Cover', 'Covey', 'Food Source', 'Furbearer', 'Lodge', 'Small Game',
      'Animal Tracks', 'Treed Quarry', 'Tree Stand', 'Truck', 'Upland Game', 'Waterfowl', 'Water Source']
      .forEach((s, i) => { ADM_SYMBOLS[8364 + i] = s; });
    for (let i = 0; i < 8; i++) ADM_SYMBOLS[7680 + i] = 'Custom ' + i;
  })();
  const admSymbol = (n) => ADM_SYMBOLS[n] || 'Garmin symbol ' + n;

  const ADM_EPOCH = 631065600; // 1989-12-31T00:00:00Z
  const MAPUNIT = 360 / 4294967296;
  const NO_FLOAT = 1e24; // 1e25 means "no value"

  /** The subfiles of a Garmin IMG / ADM container: [{ name: 'USERDATA.WPT', bytes }]. */
  function admSubfiles(bytes) {
    if (bytes.length < 1024) throw new Error('The file is too short to be a Garmin ADM file.');
    if (bytes[0]) { // obfuscated: every byte is XORed with the first
      const x = bytes[0];
      bytes = bytes.map((b) => b ^ x);
    }
    const sig = latin1(bytes, 0x10, 6), sig2 = latin1(bytes, 0x41, 6);
    if (sig !== 'DSKIMG' && sig !== 'DSDIMG' || sig2 !== 'GARMIN') throw new Error('The file is not a Garmin ADM file.');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const cluster = 2 ** (bytes[0x61] + bytes[0x62]);
    const tableAt = bytes[0x40] * 512;
    const files = new Map();
    let ctrlSize = 0;
    for (let at = tableAt; at + 512 <= bytes.length; at += 512) {
      if (ctrlSize && at >= ctrlSize) break; // past the end of the file table
      const flag = bytes[at];
      const name = latin1(bytes, at + 1, 8), ext = latin1(bytes, at + 9, 3);
      const size = dv.getUint32(at + 0x0c, true), extent = bytes[at + 0x11];
      if (flag !== 1) { if (!ctrlSize) break; continue; }
      if (!name && !ext) { if (extent === 0) ctrlSize = size; continue; } // the table itself
      const key = name + '.' + ext;
      if (!files.has(key)) files.set(key, { name: key, size: 0, extents: [] });
      const f = files.get(key);
      if (extent === 0) f.size = size;
      const clusters = [];
      for (let i = 0; i < 240; i++) {
        const c = dv.getUint16(at + 0x20 + i * 2, true);
        if (c === 0xffff) break;
        clusters.push(c);
      }
      f.extents[extent] = clusters;
    }
    const out = [];
    for (const f of files.values()) {
      const data = new Uint8Array(f.size);
      let n = 0;
      for (const c of [].concat(...f.extents.filter(Boolean))) {
        if (n >= f.size) break;
        const from = c * cluster, len = Math.min(cluster, f.size - n);
        if (from + len > bytes.length) throw new Error('The ADM file is cut short (' + f.name + ').');
        data.set(bytes.subarray(from, from + len), n);
        n += len;
      }
      out.push({ name: f.name, bytes: data });
    }
    return out;
  }

  /** Reads one record of an ADM data record from a field table [{ type, len }]. */
  function admRecord(dv, bytes, at, fields) {
    const rec = {};
    for (const f of fields) {
      switch (f.type) {
        case 1: case 2: case 500: case 501: rec[f.type] = dv.getInt32(at, true) * MAPUNIT; break;
        case 20: case 21: case 40: case 200: case 300: rec[f.type] = latin1(bytes, at, f.len); break;
        case 22: case 201: case 301: rec[f.type] = dv.getUint16(at, true); break;
        case 24: case 503: { const v = dv.getFloat32(at, true); rec[f.type] = v < NO_FLOAT ? v : null; break; }
        case 26: case 502: { const v = dv.getUint32(at, true); rec[f.type] = v && v !== 0xffffffff ? v + ADM_EPOCH : 0; break; }
        case 202: case 304: rec[f.type] = dv.getUint32(at, true); break;
        default: break; // display mode, temperature, address fields and the unknown ones
      }
      at += f.len;
    }
    return rec;
  }

  function admWaypoint(rec, latT, lonT, isRoute) {
    const lat = rec[latT], lon = rec[lonT];
    if (!validLL(lat, lon)) return null;
    const p = isRoute ? point(lat, lon) : waypoint(lat, lon);
    p.name = rec[20] || rec[40] || '';
    p.cmt = rec[21] || '';
    if (rec[22] !== undefined) p.sym = admSymbol(rec[22]);
    p.time = isoTime(rec[26]);
    if (!isRoute) p.ext = wptDepthExt(fixDepth(rec[24]));
    return p;
  }

  function readAdm(input) {
    const out = result();
    const subs = admSubfiles(input);
    for (const sf of subs) {
      const b = sf.bytes;
      if (b.length < 37) continue;
      const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
      if (dv.getUint16(0, true) !== 0) continue; // not a main record (PRX and others are not needed)
      const kind = b[6], d = dv.getUint32(7, true);
      if (kind > 3 || d + 30 > b.length || dv.getUint16(d, true) !== 2) continue;
      const table = (ptrAt) => {
        const p = dv.getUint32(d + ptrAt, true), n = dv.getUint32(d + ptrAt + 4, true);
        const t = [];
        for (let i = 0; i < n && p + i * 4 + 4 <= b.length; i++) t.push({ type: dv.getUint16(p + i * 4, true), len: dv.getUint16(p + i * 4 + 2, true) });
        return t;
      };
      const size = (t) => t.reduce((s, f) => s + f.len, 0);
      try {
        if (kind === 0) { // waypoints
          const fields = table(6), rs = size(fields);
          let at = dv.getUint32(d + 14, true);
          const n = dv.getUint32(d + 18, true);
          for (let i = 0; i < n && at + rs <= b.length; i++, at += rs) {
            const w = admWaypoint(admRecord(dv, b, at, fields), 1, 2, false);
            if (w) out.waypoints.push(w); else out.skipped++;
          }
        } else if (kind === 2 || kind === 3) { // routes and tracks: each followed by its points
          const head = table(6), pts = table(14), hs = size(head), ps = size(pts);
          let at = dv.getUint32(d + 22, true);
          const n = dv.getUint32(d + 26, true);
          for (let i = 0; i < n && at + hs <= b.length; i++) {
            const rec = admRecord(dv, b, at, head);
            at += hs;
            const count = kind === 2 ? rec[201] || 0 : rec[301] || 0;
            const ptr = kind === 2 ? rec[202] : rec[304];
            let pa = ptr && ptr + count * ps <= b.length ? ptr : at;
            const list = [];
            for (let k = 0; k < count && pa + ps <= b.length; k++, pa += ps) {
              const pr = admRecord(dv, b, pa, pts);
              if (kind === 2) { const p = admWaypoint(pr, 1, 2, true); if (p) list.push(p); else out.skipped++; continue; }
              if (!validLL(pr[500], pr[501])) { out.skipped++; continue; }
              const p = point(pr[500], pr[501]);
              p.time = isoTime(pr[502]);
              p.ext = trkDepthExt(fixDepth(pr[503]));
              list.push(p);
            }
            at = Math.max(at, pa);
            if (kind === 2 && list.length) { const r = route(rec[200]); r.points = list; out.routes.push(r); }
            if (kind === 3 && list.length) { const t = track(rec[300]); t.segments = [list]; out.tracks.push(t); }
          }
        }
      } catch (e) {
        if (!(e instanceof RangeError)) throw e;
        out.skipped++;
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- Lowrance USR

  const USR_SEMIMINOR = 6356752.3142;
  const usrLon = (x) => (x / USR_SEMIMINOR) * DEG;
  const usrLat = (y) => (2 * Math.atan(Math.exp(y / USR_SEMIMINOR)) - Math.PI / 2) * DEG;
  const USR_EPOCH = 946706400; // version 2/3 times count seconds from 2000-01-01 (as Lowrance units write them)
  const FEET = 0.3048;
  // Version 4+ icon numbers, named as Lowrance's own GPX export names them (worked out from a USR file and the GPX
  // the same unit wrote). Icons 0-2 come in colours; colour 0 is blue. Others are kept as "Lowrance icon N" so each
  // still gets its own map icon.
  const USR4_ICONS = { 7: 'dropoff', 8: 'hole', 9: 'hump', 12: 'rocks', 13: 'l_cross', 21: 'exitsign', 23: 'exclamation',
    38: 'fish', 40: 'diveflag', 45: 'flagbuoy', 59: 'musicalnote', 61: 'star' };
  const USR4_COLOURED = { 0: 'circle', 1: 'diamond', 2: 'cross' };
  function usr4Icon(icon, color) {
    if (USR4_COLOURED[icon] !== undefined) return USR4_COLOURED[icon] + (color > 0 ? ',colour ' + color : ',blue');
    return USR4_ICONS[icon] || 'Lowrance icon ' + icon + (color > 0 ? '/' + color : '');
  }

  function readUsr(bytes, opts) {
    const rawIcons = !!(opts && opts.rawIcons); // for working out icon tables from paired files
    const r = Reader(bytes, true);
    const out = result();
    const ver = r.i16();
    if (ver < 2 || ver > 6) throw new Error('The file is not a Lowrance USR file (or is version ' + ver + ', which is not supported).');
    const rstream = r.i16();
    const v4 = ver >= 4, v5 = ver >= 5;
    const str = (wide) => {
      const len = r.i32();
      if (len <= 0) return '';
      r.need(len);
      const s = wide ? utf16le(bytes, r.pos, len) : utf8(bytes, r.pos, len).replace(/\u0001/g, '*');
      r.pos += len;
      return s;
    };
    const count = () => (v4 ? r.i32() : r.i16());
    const altitude = () => { // version 2/3, in feet
      const ft = rstream === 0 ? r.f32() : r.i32();
      return isFinite(ft) && ft !== 0 && ft > -10000 && ft < 60000 ? Math.round(ft * FEET * 1000) / 1000 : null; // 0: not set
    };
    const usrDepthFt = (ft) => (isFinite(ft) && Math.abs(ft - 99999) > 0.1 ? fixDepth(ft * FEET) : null);
    const ids = new Map(); // version 4+: waypoint ids, for route legs

    // version 2/3 waypoint (also the route legs, which are whole waypoints)
    function wpt23(isRoute) {
      const lat = usrLat(r.i32()), lon = usrLon(r.i32());
      const ele = altitude();
      const name = str(false), desc = str(false);
      const t = r.i32();
      let icon = r.i32();
      if (icon === 0) icon = r.i32();
      r.i16(); // waypoint type
      const depth = ver === 3 ? usrDepthFt(r.f32()) : null;
      if (!validLL(lat, lon)) { out.skipped++; return null; }
      const p = isRoute ? point(lat, lon) : waypoint(lat, lon);
      Object.assign(p, { ele, name, desc, time: t ? isoTime(t + USR_EPOCH) : '', sym: 'Lowrance icon ' + icon });
      if (!isRoute) p.ext = wptDepthExt(depth);
      return p;
    }
    const uuid = () => [r.u32(), r.u32(), r.u32(), r.u32()].join('-');

    function wpt4() {
      const id = v5 ? uuid() : null;
      const unit = r.u32(), lo = r.u32(), hi = r.u32();
      r.i16(); // stream version
      const name = str(true);
      if (v5) r.i32();
      const lon = usrLon(r.i32()), lat = usrLat(r.i32());
      r.i32(); // flags
      const icon = r.i16(), color = r.i16();
      const desc = str(true);
      r.f32(); // alarm radius
      const jd = r.i32(), ms = r.i32();
      r.u8();
      const depth = usrDepthFt(r.f32());
      r.skip(12); // Loran
      if (!validLL(lat, lon)) { out.skipped++; return; }
      const w = waypoint(lat, lon);
      w.name = name;
      w.desc = desc;
      w.sym = rawIcons ? icon + '/' + color : usr4Icon(icon, color);
      if (jd > 2440588) w.time = isoTime((jd - 2440588) * 86400 + ms / 1000);
      w.ext = wptDepthExt(depth);
      out.waypoints.push(w);
      ids.set(v5 ? id : unit + ':' + lo + ':' + hi, w);
    }

    try {
      if (v4) { // file header
        r.i32();
        str(false); str(false); // title, date
        r.skip(4 + 4 + 1 + 4);
        str(false); // description
      }
      const nw = count();
      for (let i = 0; i < nw; i++) {
        if (v4) { wpt4(); continue; }
        r.i16(); // sequence number
        const w = wpt23(false);
        if (w) out.waypoints.push(w);
      }

      const nr = count();
      for (let i = 0; i < nr; i++) {
        let rt;
        if (!v4) {
          rt = route(str(false));
          const legs = r.i16();
          r.u8(); // reversed
          for (let k = 0; k < legs; k++) { const p = wpt23(true); if (p) rt.points.push(p); }
        } else {
          if (v5) uuid();
          r.skip(12);
          r.i16();
          rt = route(str(true));
          if (v5) r.i32();
          const legs = r.i32();
          for (let k = 0; k < legs; k++) {
            const key = v5 ? uuid() : r.u32() + ':' + r.u32() + ':' + r.u32();
            const w = ids.get(key);
            if (!w) { out.skipped++; continue; }
            const p = point(w.lat, w.lon);
            Object.assign(p, { name: w.name, desc: w.desc, sym: w.sym, time: w.time });
            rt.points.push(p);
          }
          if (v5) r.skip(9);
          r.u8();
        }
        if (rt.points.length) out.routes.push(rt);
      }

      if (!v4) { // event markers
        const ne = r.i16();
        for (let i = 0; i < ne; i++) {
          const lat = usrLat(r.i32()), lon = usrLon(r.i32()), icon = r.i32();
          if (!validLL(lat, lon)) { out.skipped++; continue; }
          const w = waypoint(lat, lon);
          w.name = 'Event Marker ' + (i + 1);
          w.sym = 'Lowrance icon ' + icon;
          out.waypoints.push(w);
        }
      }

      const nt = count();
      for (let i = 0; i < nt; i++) {
        if (!v4) {
          const t = track(str(false));
          r.u8();
          let left = r.i16();
          r.i16();
          let seg = [];
          while (left > 0) {
            const n = r.i16();
            if (n <= 0) break;
            for (let k = 0; k < n && left > 0; k++, left--) {
              const lat = usrLat(r.i32()), lon = usrLon(r.i32()), cont = r.u8();
              if (!cont && seg.length) { t.segments.push(seg); seg = []; }
              if (validLL(lat, lon)) seg.push(point(lat, lon)); else out.skipped++;
            }
          }
          if (seg.length) t.segments.push(seg);
          if (t.segments.length) out.tracks.push(t);
          continue;
        }
        r.skip(12);
        const sv = r.i16();
        if (sv < 3 || sv > 5) throw new Error('trail version ' + sv);
        const t = track(str(true));
        r.skip(8);
        t.desc = str(true);
        r.skip(8 + 3);
        const na = r.i32();
        r.skip(na * (sv === 5 ? 4 : 1));
        const np = r.i32();
        let seg = [];
        for (let k = 0; k < np; k++) {
          r.skip(2);
          const flags = r.u8(); // 3 starts a new piece of the trail, 1 continues it
          const ts = r.i32();
          const lon = r.f64() * DEG, lat = r.f64() * DEG;
          const m = r.i32();
          r.skip(m * 5);
          if (!validLL(lat, lon)) { out.skipped++; continue; }
          if (flags & 2 && seg.length) { t.segments.push(seg); seg = []; }
          const p = point(lat, lon);
          p.time = isoTime(ts);
          seg.push(p);
        }
        if (seg.length) t.segments.push(seg);
        if (t.segments.length) out.tracks.push(t);
      }
    } catch (e) {
      // A cut-short or unusual tail: keep what was read, unless nothing was.
      if (!out.waypoints.length && !out.routes.length && !out.tracks.length) throw new Error('Could not read the USR file (' + e.message + ').');
      out.skipped++;
    }
    return out;
  }

  // ---------------------------------------------------------------- Humminbird HWR / HT

  const HB_A = 6378388.0, HB_EAST = 20038297.0, HB_COS2 = 0.9966349016452 ** 2;
  const hbLon = (e) => (e * 180) / HB_EAST;
  const hbLat = (n) => Math.atan(Math.sinh(n / HB_A) / HB_COS2) * DEG;
  const HB_ICONS = ['Normal', 'House', 'Red cross', 'Fish', 'Duck', 'Anchor', 'Buoy', 'Airport', 'Camping', 'Danger',
    'Fuel', 'Rock', 'Weed', 'Wreck', 'Phone', 'Coffee', 'Beer', 'Mooring', 'Pier', 'Slip', 'Ramp', 'Circle', 'Diamond',
    'Flag', 'Pattern', 'Shower', 'Water tap', 'Tree', 'Recording', 'Snapshot'];

  function readHumminbird(bytes) {
    const out = result();
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const byNum = new Map();
    let at = 0, records = 0;
    while (at + 4 <= bytes.length) {
      const sig = dv.getUint32(at, false);
      if (sig === 0x02020024 || sig === 0x02030024) { // waypoint, 36 bytes
        if (at + 36 > bytes.length) break;
        const num = dv.getUint16(at + 4, false), status = bytes[at + 8], icon = bytes[at + 9];
        const depth = dv.getUint16(at + 10, false), time = dv.getUint32(at + 12, false);
        const lon = hbLon(dv.getInt32(at + 16, false)), lat = hbLat(dv.getInt32(at + 20, false));
        if (status >= 1 && status <= 3) {
          if (validLL(lat, lon)) {
            const w = waypoint(lat, lon);
            w.name = latin1(bytes, at + 24, 12);
            w.sym = HB_ICONS[icon] || '';
            if (status === 3) w.sym = 'Man Overboard';
            w.time = time === 946684800 ? '' : isoTime(time); // exactly 2000-01-01: written when there is no time
            w.ext = wptDepthExt(depth ? fixDepth(depth / 100) : null);
            out.waypoints.push(w);
            byNum.set(num, w);
          } else out.skipped++;
        }
        at += 36;
      } else if (sig === 0x03030088) { // route, 136 bytes
        if (at + 136 > bytes.length) break;
        const n = Math.min(Math.max(dv.getInt8(at + 11), 0), 50);
        const rt = route(latin1(bytes, at + 16, 20));
        for (let i = 0; i < n; i++) {
          const w = byNum.get(dv.getUint16(at + 36 + i * 2, false));
          if (!w) { out.skipped++; continue; }
          const p = point(w.lat, w.lon);
          Object.assign(p, { name: w.name, sym: w.sym, time: w.time });
          rt.points.push(p);
        }
        if (rt.points.length) out.routes.push(rt);
        at += 136;
      } else if (sig === 0x01030000 || sig === 0x01021f70) { // track: the rest of the file
        const big = sig === 0x01030000;
        const n = dv.getUint16(at + 8, false), time = dv.getUint32(at + 12, false);
        let e = dv.getInt32(at + 16, false), nn = dv.getInt32(at + 20, false);
        const max = big ? 21835 : 1999, step = big ? 6 : 4, first = at + (big ? 68 : 32);
        const t = track(big ? latin1(bytes, at + 48, 20) : latin1(bytes, at + 8028, 20));
        const seg = [point(hbLat(nn), hbLon(e))];
        const count = Math.min(n, max);
        const deltas = [];
        for (let k = 0; k < count - 1 && first + k * step + step <= bytes.length; k++) {
          const o = first + k * step;
          deltas.push([dv.getInt16(o, false), dv.getInt16(o + 2, false), big ? dv.getUint16(o + 4, false) : 0]);
        }
        if (big) for (let k = 0; k + 1 < deltas.length; k++) { // a step of -1 is stored as 32767, -32768
          for (const c of [0, 1]) if (deltas[k][c] === 32767 && deltas[k + 1][c] === -32768) { deltas[k][c] = -1; deltas[k + 1][c] = 0; }
        }
        for (const [de, dn, dep] of deltas) {
          e += de; nn += dn;
          const p = point(hbLat(nn), hbLon(e));
          if (dep) p.ext = trkDepthExt(fixDepth(dep / 100));
          seg.push(p);
        }
        if (time && seg.length > 1) seg[seg.length - 1].time = isoTime(time);
        const good = seg.filter((p) => validLL(p.lat, p.lon));
        out.skipped += seg.length - good.length;
        if (good.length) { t.segments = [good]; out.tracks.push(t); }
        records++;
        break;
      } else {
        if (!records) throw new Error('The file is not a Humminbird HWR or HT file.');
        break; // padding or something unknown after the records
      }
      records++;
    }
    if (!records) throw new Error('The file is not a Humminbird HWR or HT file.');
    return out;
  }

  // ---------------------------------------------------------------- KML

  function kmlKids(el, name) {
    const out = [];
    for (let c = el.firstElementChild; c; c = c.nextElementSibling) if (c.localName === name) out.push(c);
    return out;
  }
  const kmlKid = (el, name) => kmlKids(el, name)[0] || null;
  const kmlText = (el, name) => { const c = el && kmlKid(el, name); return c ? (c.textContent || '').trim() : ''; };
  const plainText = (html) => String(html).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').trim();

  function kmlCoords(s) {
    const pts = [];
    for (const tup of String(s || '').replace(/\s*,\s*/g, ',').trim().split(/\s+/)) { // some writers put spaces around commas
      if (!tup) continue;
      const [lon, lat, alt] = tup.split(',').map(Number);
      if (!validLL(lat, lon)) continue;
      const p = point(lat, lon);
      if (isFinite(alt) && alt !== 0) p.ele = alt;
      pts.push(p);
    }
    return pts;
  }

  /** gx:Track: <when> times and <gx:coord>lon lat alt</gx:coord> */
  function kmlGxTrack(el) {
    const whens = kmlKids(el, 'when').map((w) => (w.textContent || '').trim());
    const pts = [];
    kmlKids(el, 'coord').forEach((c, i) => {
      const [lon, lat, alt] = (c.textContent || '').trim().split(/\s+/).map(Number);
      if (!validLL(lat, lon)) return;
      const p = point(lat, lon);
      if (isFinite(alt) && alt !== 0) p.ele = alt;
      const t = Date.parse(whens[i]);
      if (isFinite(t)) p.time = isoTime(t / 1000);
      pts.push(p);
    });
    return pts;
  }

  function readKml(text) {
    const clean = String(text).replace(/^﻿/, '');
    const doc = new DOMParser().parseFromString(clean, 'application/xml');
    const rootEl = doc.documentElement;
    if (!rootEl || rootEl.localName === 'parsererror' || doc.getElementsByTagName('parsererror').length) {
      throw new Error('The file is not well-formed XML.');
    }
    if (rootEl.localName !== 'kml') throw new Error('The file is not a KML file (root element is <' + rootEl.localName + '>).');
    const out = result();
    const addFolder = (n) => { if (n && !out.folders.includes(n)) out.folders.push(n); };

    // Line colours: <Style id> and <StyleMap id> (its "normal" style) anywhere in the file, or a Style inside the placemark.
    const styleColor = (st) => {
      if (!st) return '';
      return kmlColorName(kmlText(kmlKid(st, 'LineStyle'), 'color') || kmlText(kmlKid(st, 'PolyStyle'), 'color'));
    };
    const styles = new Map(), maps = new Map();
    for (const st of [...doc.getElementsByTagNameNS('*', 'Style')]) {
      const id = st.getAttribute('id');
      if (id && !id.startsWith('gpxpro-')) styles.set(id, styleColor(st)); // GPX Pro's own default styles are no colour
    }
    for (const sm of [...doc.getElementsByTagNameNS('*', 'StyleMap')]) {
      const pairs = kmlKids(sm, 'Pair');
      const pair = pairs.find((pr) => kmlText(pr, 'key') === 'normal') || pairs[0];
      if (!pair || !sm.getAttribute('id')) continue;
      maps.set(sm.getAttribute('id'), kmlKid(pair, 'Style') ? { color: styleColor(kmlKid(pair, 'Style')) } : { url: kmlText(pair, 'styleUrl') });
    }
    const urlColor = (url, depth) => {
      const id = String(url || '').replace(/^.*#/, '');
      if (!id || depth > 4) return '';
      if (styles.has(id)) return styles.get(id);
      const m = maps.get(id);
      return !m ? '' : m.url !== undefined ? urlColor(m.url, depth + 1) : m.color;
    };
    const colorOf = (pm) => styleColor(kmlKid(pm, 'Style')) || urlColor(kmlText(pm, 'styleUrl'), 0);

    function placemark(pm, folder) {
      const name = kmlText(pm, 'name');
      const desc = plainText(kmlText(pm, 'description'));
      const when = kmlText(kmlKid(pm, 'TimeStamp'), 'when');
      const time = when && isFinite(Date.parse(when)) ? isoTime(Date.parse(when) / 1000) : '';
      const segs = [], rings = [];
      const geom = (g) => {
        for (let c = g.firstElementChild; c; c = c.nextElementSibling) {
          switch (c.localName) {
            case 'Point': {
              const [p] = kmlCoords(kmlText(c, 'coordinates'));
              if (!p) { out.skipped++; break; }
              const w = Object.assign(waypoint(p.lat, p.lon), { ele: p.ele, name, desc, time, folder });
              out.waypoints.push(w);
              break;
            }
            case 'LineString': case 'LinearRing': { const s = kmlCoords(kmlText(c, 'coordinates')); if (s.length > 1) segs.push(s); break; }
            case 'Track': { const s = kmlGxTrack(c); if (s.length > 1) segs.push(s); break; }
            case 'MultiTrack': geom(c); break;
            case 'Polygon': {
              const ring = kmlCoords(kmlText(kmlKid(kmlKid(c, 'outerBoundaryIs') || c, 'LinearRing') || c, 'coordinates'));
              const a = ring[0], z = ring[ring.length - 1];
              if (ring.length > 3 && a.lat === z.lat && a.lon === z.lon) ring.pop();
              if (ring.length >= 3) rings.push(ring);
              break;
            }
            case 'MultiGeometry': geom(c); break;
            default: break;
          }
        }
      };
      geom(pm);
      if (folder) addFolder(folder);
      const color = segs.length || rings.length ? colorOf(pm) : '';
      const add = (t) => { if (color) GPX.setLineColor(t, color, 'Track'); out.tracks.push(t); };
      if (segs.length) { const t = track(name); t.desc = desc; t.segments = segs; add(t); }
      for (const ring of rings) { const t = track(name); t.desc = desc; t.type = 'Polygon'; t.segments = [ring]; t.polygon = true; add(t); }
    }

    // Placemarks keep the name of the nearest enclosing <Folder> as their GPX Pro folder.
    (function walk(el, folder) {
      for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
        if (c.localName === 'Placemark') placemark(c, folder);
        else if (c.localName === 'Folder') walk(c, kmlText(c, 'name') || folder);
        else if (c.localName === 'Document') walk(c, folder);
      }
    })(rootEl, '');
    // only folders that hold waypoints are useful in the waypoint list
    out.folders = out.folders.filter((f) => out.waypoints.some((w) => w.folder === f));
    return out;
  }

  /** KML colour (aabbggrr hex) to the nearest Garmin line colour name, or '' (none, or fully transparent). */
  function kmlColorName(c) {
    const m = /^\s*#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})\s*$/i.exec(c || '');
    if (!m || parseInt(m[1], 16) === 0) return '';
    const r = parseInt(m[4], 16), g = parseInt(m[3], 16), b = parseInt(m[2], 16);
    let best = '', bd = Infinity;
    for (const [name, hex] of Object.entries(GPX.LINE_COLORS)) {
      const n = parseInt(hex.slice(1), 16);
      const d = 2 * (r - (n >> 16)) ** 2 + 4 * (g - ((n >> 8) & 255)) ** 2 + 3 * (b - (n & 255)) ** 2;
      if (d < bd) { bd = d; best = name; }
    }
    return best;
  }
  /** '#rrggbb' to a KML colour (aabbggrr) with the given alpha (2 hex digits). */
  const kmlColor = (hex, alpha) => alpha + hex.slice(5, 7) + hex.slice(3, 5) + hex.slice(1, 3);

  function xmlEsc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  }
  const kmlNum = (v) => String(+Number(v).toFixed(8));
  const kmlCoord = (p) => kmlNum(p.lon) + ',' + kmlNum(p.lat) + (p.ele !== null && p.ele !== undefined && isFinite(p.ele) ? ',' + +Number(p.ele).toFixed(2) : '');

  /** KML 2.2 for Google Earth: waypoints (in their folders), routes and tracks as paths, areas as polygons. */
  function writeKml(data, opts) {
    opts = opts || {};
    const ind = (n) => '  '.repeat(n);
    let s = '<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document>\n';
    s += ind(1) + '<name>' + xmlEsc(opts.name || 'GPX Pro export') + '</name>\n';
    s += ind(1) + '<Style id="gpxpro-wpt"><IconStyle><scale>0.9</scale><Icon><href>http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href></Icon></IconStyle></Style>\n';
    s += ind(1) + '<Style id="gpxpro-rte"><LineStyle><color>ffff8b3d</color><width>3</width></LineStyle></Style>\n';
    s += ind(1) + '<Style id="gpxpro-trk"><LineStyle><color>ff1a8cff</color><width>3</width></LineStyle></Style>\n';
    s += ind(1) + '<Style id="gpxpro-area"><LineStyle><color>ff1a8cff</color><width>2</width></LineStyle><PolyStyle><color>401a8cff</color></PolyStyle></Style>\n';
    const descOf = (o) => [o.cmt, o.desc].filter(Boolean).join('\n');
    const wpt = (w, n) => {
      let p = ind(n) + '<Placemark>\n' + ind(n + 1) + '<name>' + xmlEsc(w.name || '') + '</name>\n';
      if (descOf(w)) p += ind(n + 1) + '<description>' + xmlEsc(descOf(w)) + '</description>\n';
      if (w.time) p += ind(n + 1) + '<TimeStamp><when>' + xmlEsc(w.time) + '</when></TimeStamp>\n';
      p += ind(n + 1) + '<styleUrl>#gpxpro-wpt</styleUrl>\n';
      if (w.sym) p += ind(n + 1) + '<ExtendedData><Data name="sym"><value>' + xmlEsc(w.sym) + '</value></Data></ExtendedData>\n';
      return p + ind(n + 1) + '<Point><coordinates>' + kmlCoord(w) + '</coordinates></Point>\n' + ind(n) + '</Placemark>\n';
    };
    const line = (o, segs, style, n) => {
      let p = ind(n) + '<Placemark>\n' + ind(n + 1) + '<name>' + xmlEsc(o.name || '') + '</name>\n';
      if (descOf(o)) p += ind(n + 1) + '<description>' + xmlEsc(descOf(o)) + '</description>\n';
      p += ind(n + 1) + '<styleUrl>#gpxpro-' + style + '</styleUrl>\n';
      const hex = GPX.colorHex(GPX.lineColor(o));
      if (hex) p += ind(n + 1) + '<Style><LineStyle><color>' + kmlColor(hex, 'ff') + '</color><width>3</width></LineStyle></Style>\n';
      const ls = (pts) => '<LineString><tessellate>1</tessellate><coordinates>' + pts.map(kmlCoord).join(' ') + '</coordinates></LineString>';
      p += ind(n + 1) + (segs.length === 1 ? ls(segs[0]) : '<MultiGeometry>' + segs.map(ls).join('') + '</MultiGeometry>') + '\n';
      return p + ind(n) + '</Placemark>\n';
    };
    const area = (t, n) => {
      const ring = t.segments[0].concat([t.segments[0][0]]);
      const hex = GPX.colorHex(GPX.lineColor(t));
      const own = hex ? ind(n + 1) + '<Style><LineStyle><color>' + kmlColor(hex, 'ff') + '</color><width>2</width></LineStyle><PolyStyle><color>' +
        kmlColor(hex, '40') + '</color></PolyStyle></Style>\n' : '';
      return ind(n) + '<Placemark>\n' + ind(n + 1) + '<name>' + xmlEsc(t.name || '') + '</name>\n' + ind(n + 1) + '<styleUrl>#gpxpro-area</styleUrl>\n' + own +
        ind(n + 1) + '<Polygon><tessellate>1</tessellate><outerBoundaryIs><LinearRing><coordinates>' + ring.map(kmlCoord).join(' ') +
        '</coordinates></LinearRing></outerBoundaryIs></Polygon>\n' + ind(n) + '</Placemark>\n';
    };
    const wpts = data.waypoints || [];
    if (wpts.length) {
      const folders = (data.folders || []).slice();
      for (const w of wpts) if (w.folder && !folders.includes(w.folder)) folders.push(w.folder);
      // GPX Pro folders become KML folders; waypoints in no folder sit at the top, so they read back the same
      for (const f of folders) {
        const inF = wpts.filter((w) => w.folder === f);
        if (!inF.length) continue;
        s += ind(1) + '<Folder>\n' + ind(2) + '<name>' + xmlEsc(f) + '</name>\n' + inF.map((w) => wpt(w, 2)).join('') + ind(1) + '</Folder>\n';
      }
      s += wpts.filter((w) => !w.folder).map((w) => wpt(w, 1)).join('');
    }
    if ((data.routes || []).length) {
      s += ind(1) + '<Folder>\n' + ind(2) + '<name>Routes</name>\n';
      s += data.routes.map((r) => line(r, [r.points], 'rte', 2)).join('');
      s += ind(1) + '</Folder>\n';
    }
    if ((data.tracks || []).length) {
      s += ind(1) + '<Folder>\n' + ind(2) + '<name>Tracks</name>\n';
      s += data.tracks.map((t) => (t.polygon ? area(t, 2) : line(t, t.segments, 'trk', 2))).join('');
      s += ind(1) + '</Folder>\n';
    }
    return s + '</Document>\n</kml>\n';
  }

  // ---------------------------------------------------------------- dispatch

  const KINDS = {
    adm: { label: 'Garmin ADM', read: readAdm },
    usr: { label: 'Lowrance USR', read: readUsr },
    hwr: { label: 'Humminbird HWR', read: readHumminbird },
    ht: { label: 'Humminbird HT', read: readHumminbird },
  };

  /** Reads a file record from the main process: { format, text } for KML, { format, data: Uint8Array } for binary ones. */
  function read(file) {
    if (file.format === 'kml') return readKml(file.text);
    const k = KINDS[file.format];
    if (!k) throw new Error('Unsupported file type.');
    const bytes = file.data instanceof Uint8Array ? file.data : new Uint8Array(file.data);
    return k.read(bytes);
  }

  return { read, readAdm, readUsr, readHumminbird, readKml, writeKml, admSubfiles, ADM_SYMBOLS, HB_ICONS,
    coords: { usrLat, usrLon, hbLat, hbLon } };
});
