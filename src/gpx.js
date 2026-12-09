/*
 * gpx.js - GPX data model, parser, writer, geodesy helpers and conversions.
 * Works in the Electron renderer and in Node (tests) as long as DOMParser and
 * XMLSerializer exist on the global object.
 *
 * Data model
 *   waypoint : { id, lat, lon, ele, time, name, cmt, desc, sym, type, ext, folder }
 *              folder: name of the GPX Pro folder it is in, '' for none
 *   route    : { id, name, cmt, desc, type, number, ext, points:[point] }
 *   track    : { id, name, cmt, desc, type, number, ext, segments:[[point]], polygon? }
 *              polygon: true marks a closed area; segments[0] is its ring, not repeated at the end
 *   point    : { lat, lon, ele, time, name, cmt, desc, sym, type, ext }
 * `ext` holds the raw XML of an <extensions> element so vendor data survives a
 * round trip.
 *
 * Folders are a GPX Pro feature that GPX itself does not have. They are kept in GPX extensions in the
 * GPX Pro namespace, which other programs ignore: each waypoint's folder as <gpxpro:folder> in its
 * <extensions>, and the list of folders (in order, empty ones too) in <metadata><extensions>.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GPX = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const NM_METERS = 1852;
  const R_EARTH = 6371008.8;
  const rad = (d) => (d * Math.PI) / 180;
  const deg = (r) => (r * 180) / Math.PI;

  let idCounter = 1;
  const uid = () => 'o' + idCounter++;

  // ---------------------------------------------------------------- parsing

  const POINT_TEXT_FIELDS = ['name', 'cmt', 'desc', 'sym', 'type', 'time'];
  const NS = 'https://www.strikelines.com/xmlschemas/GpxPro/1';
  const isOurs = (c) => c.namespaceURI === NS;

  function kids(el, name) {
    const out = [];
    for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
      if (c.localName === name) out.push(c);
    }
    return out;
  }

  function kid(el, name) {
    for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
      if (c.localName === name) return c;
    }
    return null;
  }

  function text(el, name) {
    const c = kid(el, name);
    if (!c) return '';
    return (c.textContent || '').trim();
  }

  /** Raw XML of el's <extensions>, without GPX Pro's own elements (read separately, see ours()). */
  function extXml(el) {
    let c = kid(el, 'extensions');
    if (!c || !c.firstElementChild) return '';
    if ([...c.children].some(isOurs)) {
      c = c.cloneNode(true);
      for (const o of [...c.children]) if (isOurs(o)) o.remove();
      if (!c.firstElementChild) return '';
    }
    return new XMLSerializer().serializeToString(c);
  }

  /** GPX Pro's own extension elements named `name` inside el's <extensions>. */
  function ours(el, name) {
    const c = el && kid(el, 'extensions');
    return c ? [...c.children].filter((o) => isOurs(o) && o.localName === name) : [];
  }

  function parsePoint(el) {
    const lat = parseFloat(el.getAttribute('lat'));
    const lon = parseFloat(el.getAttribute('lon'));
    if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    const p = { lat, lon };
    const eleText = text(el, 'ele');
    const ele = parseFloat(eleText);
    p.ele = eleText !== '' && isFinite(ele) ? ele : null;
    for (const f of POINT_TEXT_FIELDS) p[f] = text(el, f);
    p.ext = extXml(el);
    return p;
  }

  function parseLineMeta(el) {
    return {
      id: uid(),
      name: text(el, 'name'),
      cmt: text(el, 'cmt'),
      desc: text(el, 'desc'),
      type: text(el, 'type'),
      number: text(el, 'number'),
      ext: extXml(el),
    };
  }

  /**
   * Parse GPX text (1.0 or 1.1). Returns { waypoints, routes, tracks, folders, skipped }
   * (folders: folder names in order).
   * Throws an Error with a readable message if the text is not GPX.
   */
  function parse(xmlText) {
    const clean = String(xmlText).replace(/^﻿/, '');
    const doc = new DOMParser().parseFromString(clean, 'application/xml');
    const rootEl = doc.documentElement;
    if (!rootEl || rootEl.localName === 'parsererror' || doc.getElementsByTagName('parsererror').length) {
      throw new Error('The file is not well-formed XML.');
    }
    if (rootEl.localName !== 'gpx') throw new Error('The file is not a GPX file (root element is <' + rootEl.localName + '>).');

    const out = { waypoints: [], routes: [], tracks: [], folders: [], skipped: 0 };
    const addFolder = (n) => { if (n && !out.folders.includes(n)) out.folders.push(n); };
    for (const list of ours(kid(rootEl, 'metadata'), 'folders')) {
      for (const f of [...list.children]) if (isOurs(f) && f.localName === 'folder') addFolder((f.textContent || '').trim());
    }

    for (const el of kids(rootEl, 'wpt')) {
      const p = parsePoint(el);
      if (!p) { out.skipped++; continue; }
      p.id = uid();
      const f = ours(el, 'folder')[0];
      p.folder = f ? (f.textContent || '').trim() : '';
      addFolder(p.folder);
      out.waypoints.push(p);
    }

    for (const el of kids(rootEl, 'rte')) {
      const r = parseLineMeta(el);
      r.points = [];
      for (const pe of kids(el, 'rtept')) {
        const p = parsePoint(pe);
        if (p) r.points.push(p); else out.skipped++;
      }
      if (r.points.length) out.routes.push(r);
    }

    for (const el of kids(rootEl, 'trk')) {
      const t = parseLineMeta(el);
      t.segments = [];
      for (const se of kids(el, 'trkseg')) {
        const seg = [];
        for (const pe of kids(se, 'trkpt')) {
          const p = parsePoint(pe);
          if (p) seg.push(p); else out.skipped++;
        }
        if (seg.length) t.segments.push(seg);
      }
      if (/^polygon$/i.test(t.type) && t.segments.length === 1) {
        // stored closed (first point repeated); kept in memory as an open ring
        const ring = t.segments[0], a = ring[0], z = ring[ring.length - 1];
        if (ring.length > 3 && a.lat === z.lat && a.lon === z.lon) ring.pop();
        if (ring.length >= 3) t.polygon = true;
      }
      if (t.segments.length) out.tracks.push(t);
    }
    return out;
  }

  // ---------------------------------------------------------------- writing

  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      // characters that are illegal in XML 1.0
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  }

  const num = (v, places) => String(+Number(v).toFixed(places));

  function tag(name, value, indent) {
    if (value === null || value === undefined || value === '') return '';
    return indent + '<' + name + '>' + esc(value) + '</' + name + '>\n';
  }

  // Child order follows the GPX 1.1 schema (wptType): ele, time, name, cmt, desc, sym, type, extensions
  function pointXml(elName, p, indent) {
    let inner = '';
    const i2 = indent + '  ';
    if (p.ele !== null && p.ele !== undefined && p.ele !== '' && isFinite(p.ele)) inner += tag('ele', num(p.ele, 3), i2);
    inner += tag('time', p.time, i2);
    inner += tag('name', p.name, i2);
    inner += tag('cmt', p.cmt, i2);
    inner += tag('desc', p.desc, i2);
    inner += tag('sym', p.sym, i2);
    inner += tag('type', p.type, i2);
    let ext = p.ext || '';
    if (p.folder) {
      const f = '<gpxpro:folder>' + esc(p.folder) + '</gpxpro:folder>';
      ext = !ext || /^<extensions\b[^>]*\/>$/.test(ext) ? '<extensions>' + f + '</extensions>'
        : ext.replace(/^<extensions\b[^>]*>/, (m) => m + f);
    }
    if (ext) inner += i2 + ext + '\n';
    const open = indent + '<' + elName + ' lat="' + num(p.lat, 8) + '" lon="' + num(p.lon, 8) + '"';
    return inner ? open + '>\n' + inner + indent + '</' + elName + '>\n' : open + '/>\n';
  }

  // rteType / trkType order: name, cmt, desc, number, type, extensions
  function lineMetaXml(o, indent) {
    let s = '';
    s += tag('name', o.name, indent);
    s += tag('cmt', o.cmt, indent);
    s += tag('desc', o.desc, indent);
    if (/^\d+$/.test(String(o.number || ''))) s += tag('number', o.number, indent);
    s += tag('type', o.type, indent);
    if (o.ext) s += indent + o.ext + '\n';
    return s;
  }

  function bounds(data) {
    let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180, n = 0;
    const add = (p) => {
      n++;
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lon < minLon) minLon = p.lon;
      if (p.lon > maxLon) maxLon = p.lon;
    };
    (data.waypoints || []).forEach(add);
    (data.routes || []).forEach((r) => r.points.forEach(add));
    (data.tracks || []).forEach((t) => t.segments.forEach((s) => s.forEach(add)));
    return n ? { minLat, maxLat, minLon, maxLon } : null;
  }

  /**
   * Serialize { waypoints, routes, tracks, folders? } to a GPX 1.1 document string. folders: the folder
   * names to list, in order (empty folders too); when left out, the folders of the waypoints are listed.
   */
  function serialize(data, opts) {
    opts = opts || {};
    const creator = opts.creator || 'GPX Pro';
    const folders = (data.folders || []).slice();
    for (const w of data.waypoints || []) if (w.folder && !folders.includes(w.folder)) folders.push(w.folder);
    let s = '<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n';
    s += '<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="' + esc(creator) + '"' +
      ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"' +
      (folders.length ? ' xmlns:gpxpro="' + NS + '"' : '') +
      ' xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">\n';
    s += '  <metadata>\n';
    s += tag('name', opts.name, '    ');
    s += '    <time>' + (opts.time || new Date().toISOString()) + '</time>\n';
    const b = bounds(data);
    if (b) {
      s += '    <bounds minlat="' + num(b.minLat, 8) + '" minlon="' + num(b.minLon, 8) +
        '" maxlat="' + num(b.maxLat, 8) + '" maxlon="' + num(b.maxLon, 8) + '"/>\n';
    }
    if (folders.length) {
      s += '    <extensions>\n      <gpxpro:folders>\n';
      for (const f of folders) s += '        <gpxpro:folder>' + esc(f) + '</gpxpro:folder>\n';
      s += '      </gpxpro:folders>\n    </extensions>\n';
    }
    s += '  </metadata>\n';

    for (const w of data.waypoints || []) s += pointXml('wpt', w, '  ');

    for (const r of data.routes || []) {
      s += '  <rte>\n' + lineMetaXml(r, '    ');
      for (const p of r.points) s += pointXml('rtept', p, '    ');
      s += '  </rte>\n';
    }

    for (const t of data.tracks || []) {
      // A polygon is written as a closed track of type "Polygon" so any GPX program can show its outline.
      const segs = t.polygon ? [t.segments[0].concat([t.segments[0][0]])] : t.segments;
      s += '  <trk>\n' + lineMetaXml(t.polygon ? Object.assign({}, t, { type: 'Polygon' }) : t, '    ');
      for (const seg of segs) {
        s += '    <trkseg>\n';
        for (const p of seg) s += pointXml('trkpt', { lat: p.lat, lon: p.lon, ele: p.ele, time: p.time, ext: p.ext }, '      ');
        s += '    </trkseg>\n';
      }
      s += '  </trk>\n';
    }
    return s + '</gpx>\n';
  }

  // ---------------------------------------------------------------- line colours

  // Garmin's 16 display colours (gpxx:DisplayColor), which BaseCamp, chartplotters and most GPX programs read.
  const LINE_COLORS = {
    Black: '#000000', DarkRed: '#8b0000', DarkGreen: '#006400', DarkYellow: '#9a9a00', DarkBlue: '#00008b',
    DarkMagenta: '#8b008b', DarkCyan: '#008b8b', LightGray: '#c8c8c8', DarkGray: '#696969', Red: '#ff2020',
    Green: '#20e020', Yellow: '#ffff00', Blue: '#2050ff', Magenta: '#ff00ff', Cyan: '#00ffff', White: '#ffffff',
  };
  const GPXX = 'http://www.garmin.com/xmlschemas/GpxExtensions/v3';
  const DISPLAY_COLOR_RE = /<((?:[\w.-]+:)?)DisplayColor(?:\s[^>]*)?>\s*([^<]*?)\s*<\/\1DisplayColor>/;

  /**
   * A route's or track's line colour: a Garmin colour name ("DarkRed"), "#rrggbb" for a colour written by another
   * program (OsmAnd, Locus, gpx_style), or '' when it has none.
   */
  function lineColor(o) {
    const ext = (o && o.ext) || '';
    if (!ext) return '';
    const g = ext.match(DISPLAY_COLOR_RE);
    if (g) {
      const name = Object.keys(LINE_COLORS).find((k) => k.toLowerCase() === g[2].toLowerCase());
      if (name) return name;
    }
    const x = ext.match(/<(?:[\w.-]+:)?(?:color|line_color)(?:\s[^>]*)?>\s*#?((?:[0-9a-f]{2})?[0-9a-f]{6})\s*</i);
    return x ? '#' + x[1].slice(-6).toLowerCase() : '';
  }

  /** The CSS colour to draw a line colour with (see lineColor), or '' for none. */
  function colorHex(c) {
    if (!c) return '';
    if (/^#[0-9a-f]{6}$/i.test(c)) return c;
    return LINE_COLORS[c] || '';
  }

  /**
   * Set (Garmin colour name) or clear ('') the line colour of a route (kind 'Route') or track (kind 'Track'),
   * keeping every other extension it has. Colours written by other programs are replaced too.
   */
  function setLineColor(o, name, kind) {
    let ext = (o.ext || '')
      .replace(/<((?:[\w.-]+:)?)DisplayColor(?:\s[^>]*)?>[^<]*<\/\1DisplayColor>/g, '')
      .replace(/<((?:[\w.-]+:)?)(?:color|line_color)(?:\s[^>]*)?>\s*#?[0-9a-f]{6,8}\s*<\/\1(?:color|line_color)>/gi, '')
      .replace(/<((?:[\w.-]+:)?)(?:Route|Track)Extension(?:\s[^>]*)?>\s*<\/\1(?:Route|Track)Extension>/g, '')
      .replace(/<((?:[\w.-]+:)?)(?:Route|Track)Extension(?:\s[^>]*)?\/>/g, '');
    if (name) {
      const tagName = (kind === 'Route' ? 'Route' : 'Track') + 'Extension';
      const block = '<gpxx:' + tagName + ' xmlns:gpxx="' + GPXX + '"><gpxx:DisplayColor>' + name + '</gpxx:DisplayColor></gpxx:' + tagName + '>';
      if (!ext || /^<extensions\b[^>]*\/>$/.test(ext)) ext = '<extensions>' + block + '</extensions>';
      else ext = ext.replace(/^<extensions\b[^>]*>/, (m) => m + block);
    }
    if (/^<extensions\b[^>]*>\s*<\/extensions>$/.test(ext) || /^<extensions\b[^>]*\/>$/.test(ext)) ext = '';
    o.ext = ext;
  }

  // ---------------------------------------------------------------- geodesy

  // Distances, bearings and areas are computed on the WGS84 ellipsoid (Vincenty's formulae),
  // so they agree with survey-grade software rather than a spherical approximation.
  const WGS84_A = 6378137;
  const WGS84_F = 1 / 298.257223563;
  const WGS84_B = WGS84_A * (1 - WGS84_F);
  const WGS84_E2 = WGS84_F * (2 - WGS84_F);
  const WGS84_E = Math.sqrt(WGS84_E2);

  function sphericalInverse(a, b) {
    const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
    const hav = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    const y = Math.sin(dLon) * Math.cos(rad(b.lat));
    const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(dLon);
    return { dist: 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(hav))), brg: (deg(Math.atan2(y, x)) + 360) % 360 };
  }

  /** Geodesic from a to b: { dist (metres), brg (initial true bearing, degrees 0-360) }. */
  function inverse(a, b) {
    if (a.lat === b.lat && a.lon === b.lon) return { dist: 0, brg: 0 };
    const f = WGS84_F;
    const L = rad(((b.lon - a.lon + 540) % 360) - 180);
    const U1 = Math.atan((1 - f) * Math.tan(rad(a.lat))), U2 = Math.atan((1 - f) * Math.tan(rad(b.lat)));
    const sinU1 = Math.sin(U1), cosU1 = Math.cos(U1), sinU2 = Math.sin(U2), cosU2 = Math.cos(U2);
    let lam = L, sinLam, cosLam, sinSig, cosSig, sig, sinAlpha, cos2Alpha, cos2SigM, converged = false;
    for (let i = 0; i < 200; i++) {
      sinLam = Math.sin(lam); cosLam = Math.cos(lam);
      sinSig = Math.hypot(cosU2 * sinLam, cosU1 * sinU2 - sinU1 * cosU2 * cosLam);
      if (sinSig === 0) return { dist: 0, brg: 0 };
      cosSig = sinU1 * sinU2 + cosU1 * cosU2 * cosLam;
      sig = Math.atan2(sinSig, cosSig);
      sinAlpha = (cosU1 * cosU2 * sinLam) / sinSig;
      cos2Alpha = 1 - sinAlpha * sinAlpha;
      cos2SigM = cos2Alpha ? cosSig - (2 * sinU1 * sinU2) / cos2Alpha : 0;
      const C = (f / 16) * cos2Alpha * (4 + f * (4 - 3 * cos2Alpha));
      const next = L + (1 - C) * f * sinAlpha * (sig + C * sinSig * (cos2SigM + C * cosSig * (-1 + 2 * cos2SigM * cos2SigM)));
      const done = Math.abs(next - lam) < 1e-12;
      lam = next;
      if (done) { converged = true; break; }
    }
    if (!converged) return sphericalInverse(a, b); // nearly antipodal points
    const u2 = (cos2Alpha * (WGS84_A * WGS84_A - WGS84_B * WGS84_B)) / (WGS84_B * WGS84_B);
    const A = 1 + (u2 / 16384) * (4096 + u2 * (-768 + u2 * (320 - 175 * u2)));
    const B = (u2 / 1024) * (256 + u2 * (-128 + u2 * (74 - 47 * u2)));
    const dSig = B * sinSig * (cos2SigM + (B / 4) * (cosSig * (-1 + 2 * cos2SigM * cos2SigM) -
      (B / 6) * cos2SigM * (-3 + 4 * sinSig * sinSig) * (-3 + 4 * cos2SigM * cos2SigM)));
    sinLam = Math.sin(lam); cosLam = Math.cos(lam);
    const brg = Math.atan2(cosU2 * sinLam, cosU1 * sinU2 - sinU1 * cosU2 * cosLam);
    return { dist: WGS84_B * A * (sig - dSig), brg: (deg(brg) + 360) % 360 };
  }

  const distance = (a, b) => inverse(a, b).dist;
  /** Initial true bearing from a to b, degrees 0-360. */
  const bearing = (a, b) => inverse(a, b).brg;

  function lineLength(pts) {
    let d = 0;
    for (let i = 1; i < pts.length; i++) d += distance(pts[i - 1], pts[i]);
    return d;
  }

  /** Point reached by travelling distM metres from p on true bearing bearingDeg (Vincenty direct). */
  function destination(p, bearingDeg, distM) {
    const f = WGS84_F, a1 = rad(bearingDeg);
    const sinA1 = Math.sin(a1), cosA1 = Math.cos(a1);
    const tanU1 = (1 - f) * Math.tan(rad(p.lat));
    const cosU1 = 1 / Math.sqrt(1 + tanU1 * tanU1), sinU1 = tanU1 * cosU1;
    const sig1 = Math.atan2(tanU1, cosA1);
    const sinAlpha = cosU1 * sinA1, cos2Alpha = 1 - sinAlpha * sinAlpha;
    const u2 = (cos2Alpha * (WGS84_A * WGS84_A - WGS84_B * WGS84_B)) / (WGS84_B * WGS84_B);
    const A = 1 + (u2 / 16384) * (4096 + u2 * (-768 + u2 * (320 - 175 * u2)));
    const B = (u2 / 1024) * (256 + u2 * (-128 + u2 * (74 - 47 * u2)));
    let sig = distM / (WGS84_B * A), sinSig, cosSig, cos2SigM;
    for (let i = 0; i < 100; i++) {
      cos2SigM = Math.cos(2 * sig1 + sig); sinSig = Math.sin(sig); cosSig = Math.cos(sig);
      const dSig = B * sinSig * (cos2SigM + (B / 4) * (cosSig * (-1 + 2 * cos2SigM * cos2SigM) -
        (B / 6) * cos2SigM * (-3 + 4 * sinSig * sinSig) * (-3 + 4 * cos2SigM * cos2SigM)));
      const next = distM / (WGS84_B * A) + dSig;
      const done = Math.abs(next - sig) < 1e-12;
      sig = next;
      if (done) break;
    }
    cos2SigM = Math.cos(2 * sig1 + sig); sinSig = Math.sin(sig); cosSig = Math.cos(sig);
    const tmp = sinU1 * sinSig - cosU1 * cosSig * cosA1;
    const lat2 = Math.atan2(sinU1 * cosSig + cosU1 * sinSig * cosA1, (1 - f) * Math.hypot(sinAlpha, tmp));
    const lam = Math.atan2(sinSig * sinA1, cosU1 * cosSig - sinU1 * sinSig * cosA1);
    const C = (f / 16) * cos2Alpha * (4 + f * (4 - 3 * cos2Alpha));
    const L = lam - (1 - C) * f * sinAlpha * (sig + C * sinSig * (cos2SigM + C * cosSig * (-1 + 2 * cos2SigM * cos2SigM)));
    return { lat: deg(lat2), lon: ((p.lon + deg(L) + 540) % 360) - 180 };
  }

  /**
   * Area in square metres enclosed by a ring of points (not repeated at the end), on the
   * WGS84 ellipsoid. The ring is mapped with an equal-area projection of the ellipsoid, so
   * the result does not degrade with latitude or polygon size.
   */
  function ringArea(pts) {
    const n = pts.length;
    if (n < 3) return 0;
    const q = (latDeg) => {
      const sn = Math.sin(rad(latDeg)), es = WGS84_E * sn;
      return (1 - WGS84_E2) * (sn / (1 - es * es) - Math.log((1 - es) / (1 + es)) / (2 * WGS84_E));
    };
    const X = pts.map((p) => rad(((p.lon - pts[0].lon + 540) % 360) - 180));
    const Q = pts.map((p) => q(p.lat));
    let sum = 0;
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; sum += X[i] * Q[j] - X[j] * Q[i]; }
    return (Math.abs(sum) * WGS84_A * WGS84_A) / 4;
  }

  /** Length of the closed outline of a ring of points. */
  const ringPerimeter = (pts) => (pts.length < 2 ? 0 : lineLength(pts) + distance(pts[pts.length - 1], pts[0]));

  /**
   * Grid of points around a base point. spacing in metres, heading in degrees true.
   * o: { spacing, cols, rows, heading, anchor: 'corner' | 'center' }
   * Rows step along `heading`, columns step to the right of it. With anchor 'corner' the
   * base point is row 0 / column 0; with 'center' it is the middle of the grid. Rotation is
   * always about the base point.
   * Returns { points: [{ row, col, lat, lon }] (row by row), corners: [4 points],
   * handle } where handle is a point straight ahead of the base on the heading (the on-map
   * rotation grip).
   */
  function pointGrid(base, o) {
    const centered = o.anchor === 'center';
    const h = (o.rows - 1) * o.spacing, w = (o.cols - 1) * o.spacing;
    const u0 = centered ? -h / 2 : 0;
    const v0 = centered ? -w / 2 : 0;
    const th = rad(o.heading);
    const pt = (u, v) => {
      u += u0; v += v0;
      const e = u * Math.sin(th) + v * Math.cos(th);
      const n = u * Math.cos(th) - v * Math.sin(th);
      const d = Math.hypot(e, n);
      return d < 1e-9 ? { lat: base.lat, lon: base.lon } : destination(base, deg(Math.atan2(e, n)), d);
    };
    const points = [];
    for (let r = 0; r < o.rows; r++) {
      for (let c = 0; c < o.cols; c++) points.push(Object.assign({ row: r, col: c }, pt(r * o.spacing, c * o.spacing)));
    }
    const reach = Math.max(centered ? h / 2 : h, o.spacing) + (centered ? 0 : o.spacing);
    return { points, corners: [pt(0, 0), pt(h, 0), pt(h, w), pt(0, w)], handle: destination(base, o.heading, reach) };
  }

  const routeLength = (r) => lineLength(r.points);
  const trackLength = (t) => t.segments.reduce((d, s) => d + lineLength(s), 0);
  const trackPointCount = (t) => t.segments.reduce((n, s) => n + s.length, 0);

  // Douglas-Peucker on a local equirectangular projection (metres). Returns kept indices.
  function simplifyIndices(pts, toleranceM) {
    const n = pts.length;
    if (n <= 2 || !(toleranceM > 0)) return pts.map((_, i) => i);
    const lat0 = rad(pts[0].lat);
    const kx = R_EARTH * Math.cos(lat0) * (Math.PI / 180);
    const ky = R_EARTH * (Math.PI / 180);
    const X = new Float64Array(n), Y = new Float64Array(n);
    for (let i = 0; i < n; i++) { X[i] = pts[i].lon * kx; Y[i] = pts[i].lat * ky; }
    const keep = new Uint8Array(n);
    keep[0] = keep[n - 1] = 1;
    const tol2 = toleranceM * toleranceM;
    const stack = [[0, n - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      if (b - a < 2) continue;
      const dx = X[b] - X[a], dy = Y[b] - Y[a];
      const len2 = dx * dx + dy * dy;
      let worst = -1, worstD = -1;
      for (let i = a + 1; i < b; i++) {
        let px = X[i] - X[a], py = Y[i] - Y[a];
        if (len2 > 0) {
          let t = (px * dx + py * dy) / len2;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          px -= t * dx; py -= t * dy;
        }
        const d2 = px * px + py * py;
        if (d2 > worstD) { worstD = d2; worst = i; }
      }
      if (worstD > tol2) {
        keep[worst] = 1;
        stack.push([a, worst], [worst, b]);
      }
    }
    const out = [];
    for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
    return out;
  }

  /**
   * Reduce a point list. toleranceM = cross-track tolerance in metres (0 = none).
   * maxPoints (0 = unlimited) raises the tolerance until the result fits.
   */
  function simplify(pts, toleranceM, maxPoints) {
    let idx = simplifyIndices(pts, toleranceM || 0);
    if (maxPoints && maxPoints >= 2 && idx.length > maxPoints) {
      let lo = toleranceM || 0, hi = Math.max(1, lo * 2);
      while (simplifyIndices(pts, hi).length > maxPoints && hi < 1e7) { lo = hi; hi *= 2; }
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (simplifyIndices(pts, mid).length > maxPoints) lo = mid; else hi = mid;
      }
      idx = simplifyIndices(pts, hi);
    }
    return idx.map((i) => pts[i]);
  }

  // ---------------------------------------------------------------- conversions

  const pad = (n, w) => String(n).padStart(w, '0');

  /** Route-point names: PREFIX001, PREFIX002 ... unique within the route. */
  function numberRoutePoints(route, prefix) {
    const w = Math.max(3, String(route.points.length).length);
    route.points.forEach((p, i) => { p.name = (prefix || '') + pad(i + 1, w); });
    return route;
  }

  function defaultPrefix(name) {
    const base = String(name || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
    return (base || 'RP') + '-';
  }

  /**
   * Track -> route. All segments are joined in order. Every route point gets a
   * unique name and a symbol, which is what chartplotters need to navigate it.
   * opts: { toleranceM, maxPoints, prefix, sym, name }
   */
  function trackToRoute(track, opts) {
    opts = opts || {};
    let pts = [];
    for (const seg of track.segments) pts = pts.concat(seg);
    // drop consecutive duplicates
    pts = pts.filter((p, i) => i === 0 || p.lat !== pts[i - 1].lat || p.lon !== pts[i - 1].lon);
    pts = simplify(pts, opts.toleranceM || 0, opts.maxPoints || 0);
    const route = {
      id: uid(),
      name: opts.name || track.name || 'Route',
      cmt: track.cmt || '',
      desc: track.desc || '',
      type: track.type || '',
      number: '',
      ext: '',
      points: pts.map((p) => ({
        lat: p.lat, lon: p.lon, ele: p.ele === undefined ? null : p.ele, time: '',
        name: '', cmt: '', desc: '', sym: opts.sym === undefined ? 'Waypoint' : opts.sym, type: '', ext: '',
      })),
    };
    numberRoutePoints(route, opts.prefix === undefined ? defaultPrefix(route.name) : opts.prefix);
    return route;
  }

  /** Route -> track with one segment. opts: { name } */
  function routeToTrack(route, opts) {
    opts = opts || {};
    return {
      id: uid(),
      name: opts.name || route.name || 'Track',
      cmt: route.cmt || '',
      desc: route.desc || '',
      type: route.type || '',
      number: '',
      ext: '',
      segments: [route.points.map((p) => ({
        lat: p.lat, lon: p.lon, ele: p.ele === undefined ? null : p.ele, time: p.time || '',
        name: '', cmt: '', desc: '', sym: '', type: '', ext: '',
      }))],
    };
  }

  /** Ordered waypoints -> route (waypoint names and symbols are kept). */
  function waypointsToRoute(wpts, name) {
    return {
      id: uid(), name: name || 'Route', cmt: '', desc: '', type: '', number: '', ext: '',
      points: wpts.map((w) => ({
        lat: w.lat, lon: w.lon, ele: w.ele, time: '', name: w.name, cmt: w.cmt, desc: w.desc,
        sym: w.sym || 'Waypoint', type: w.type, ext: '',
      })),
    };
  }

  /** Route points -> standalone waypoints. */
  function routeToWaypoints(route) {
    return route.points.map((p) => ({
      id: uid(), lat: p.lat, lon: p.lon, ele: p.ele, time: '', name: p.name, cmt: p.cmt, desc: p.desc,
      sym: p.sym || 'Waypoint', type: p.type, ext: '',
    }));
  }

  // ---------------------------------------------------------------- coordinates

  function fmtPart(v, isLat, fmt) {
    const hemi = isLat ? (v < 0 ? 'S' : 'N') : (v < 0 ? 'W' : 'E');
    const a = Math.abs(v);
    if (fmt === 'dd') return v.toFixed(6) + '°';
    const w = isLat ? 2 : 3;
    if (fmt === 'dms') {
      let d = Math.floor(a), m = Math.floor((a - d) * 60), s = ((a - d) * 60 - m) * 60;
      if (+s.toFixed(1) >= 60) { s = 0; m++; }
      if (m >= 60) { m = 0; d++; }
      return hemi + ' ' + pad(d, w) + '° ' + pad(m, 2) + "' " + s.toFixed(1).padStart(4, '0') + '"';
    }
    // degrees + decimal minutes, the usual marine format
    let d = Math.floor(a), m = (a - d) * 60;
    if (+m.toFixed(3) >= 60) { m = 0; d++; }
    return hemi + ' ' + pad(d, w) + '° ' + m.toFixed(3).padStart(6, '0') + "'";
  }

  const formatLat = (v, fmt) => fmtPart(v, true, fmt);
  const formatLon = (v, fmt) => fmtPart(v, false, fmt);

  /**
   * Parse one coordinate typed in almost any style: -87.2169, 30 23.456 N,
   * N30° 23.456', 30°23'27.4"N, W 087 13.014 ... Returns NaN when unreadable.
   */
  function parseCoord(str, isLat) {
    let s = String(str).trim().toUpperCase();
    if (!s) return NaN;
    let sign = 1;
    const h = s.match(/[NSEW]/);
    if (h) {
      if (h[0] === 'S' || h[0] === 'W') sign = -1;
      s = s.replace(/[NSEW]/g, ' ');
    }
    if (/^\s*-/.test(s)) sign *= -1;
    const parts = s.match(/\d+(?:\.\d+)?/g);
    if (!parts || parts.length > 3) return NaN;
    const [d, m = 0, sec = 0] = parts.map(Number);
    if (m >= 60 || sec >= 60) return NaN;
    const v = sign * (d + m / 60 + sec / 3600);
    if (Math.abs(v) > (isLat ? 90 : 180)) return NaN;
    return v;
  }

  return {
    NM_METERS, uid, parse, serialize, bounds,
    distance, bearing, destination, pointGrid, ringArea, ringPerimeter, lineLength, routeLength, trackLength, trackPointCount,
    simplify, numberRoutePoints, defaultPrefix,
    trackToRoute, routeToTrack, waypointsToRoute, routeToWaypoints,
    formatLat, formatLon, parseCoord,
    LINE_COLORS, lineColor, colorHex, setLineColor,
  };
});
