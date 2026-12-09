/*
 * overlays.js - image overlays from KML / KMZ files (Google Earth GroundOverlays), shown under the GPX items.
 *
 *   GroundOverlay with a LatLonBox (optionally rotated) or a gx:LatLonQuad
 *   Super-overlays: Regions with Lod limits (image pyramids, as Global Mapper, GDAL and others write them),
 *     nested in Folders or spread over NetworkLinked KML files, inside the KMZ, next to the KML or on the web
 *
 * Only the images the current view needs are loaded, the way Google Earth does it: a Region is active while
 * it is in view and its size on screen (square root of its area, in device pixels) is between minLodPixels and
 * maxLodPixels. Images are read by URL from the main process (gpxpro-ov://source/path, see main.js).
 *
 * parse() and select() are plain functions (tested in Node); createManager() needs Leaflet.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Overlays = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------- KML

  function kids(el, name) {
    const out = [];
    if (!el) return out;
    for (let c = el.firstElementChild; c; c = c.nextElementSibling) if (c.localName === name) out.push(c);
    return out;
  }
  const kid = (el, name) => kids(el, name)[0] || null;
  const txt = (el, name) => { const c = kid(el, name); return c ? (c.textContent || '').trim() : ''; };
  const num = (el, name, dflt) => { const v = parseFloat(txt(el, name)); return isFinite(v) ? v : dflt; };

  function parseBox(el) {
    if (!el) return null;
    const n = num(el, 'north', NaN), s = num(el, 'south', NaN);
    let e = num(el, 'east', NaN);
    const w = num(el, 'west', NaN);
    if (![n, s, e, w].every(isFinite) || n <= s) return null;
    if (e < w) e += 360; // across the antimeridian
    return { n, s, e, w, rot: num(el, 'rotation', 0) };
  }

  function parseRegion(el) {
    const r = kid(el, 'Region');
    const box = r && parseBox(kid(r, 'LatLonAltBox'));
    if (!box) return null;
    const lod = kid(r, 'Lod');
    return { box, min: num(lod, 'minLodPixels', 0), max: num(lod, 'maxLodPixels', -1) };
  }

  /** Corners (upper-left, upper-right, lower-right, lower-left) of a rotated box; rotation is counter-clockwise in degrees. */
  function rotatedCorners(b) {
    const cy = (b.n + b.s) / 2, cx = (b.e + b.w) / 2, k = Math.cos(cy * Math.PI / 180) || 1e-9;
    const hw = (b.e - b.w) / 2 * k, hh = (b.n - b.s) / 2, a = b.rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    return [[-hw, hh], [hw, hh], [hw, -hh], [-hw, -hh]].map(([x, y]) => [cy + x * s + y * c, cx + (x * c - y * s) / k]);
  }

  function quadCorners(el) {
    const q = kid(el, 'LatLonQuad');
    if (!q) return null;
    const pts = txt(q, 'coordinates').replace(/\s*,\s*/g, ',').split(/\s+/).filter(Boolean)
      .map((t) => t.split(',').map(Number)).filter((p) => isFinite(p[0]) && isFinite(p[1])).map((p) => [p[1], p[0]]);
    if (pts.length !== 4) return null;
    return [pts[3], pts[2], pts[1], pts[0]]; // KML lists lower-left first, counter-clockwise
  }

  const boxOf = (pts) => ({ n: Math.max(...pts.map((p) => p[0])), s: Math.min(...pts.map((p) => p[0])),
    e: Math.max(...pts.map((p) => p[1])), w: Math.min(...pts.map((p) => p[1])) });

  /** KML colour aabbggrr: its alpha as an opacity (an overlay's color tints it in Google Earth; only alpha is used). */
  function alphaOf(c) {
    const m = /^\s*#?([0-9a-f]{2})[0-9a-f]{6}\s*$/i.exec(c || '');
    return m ? parseInt(m[1], 16) / 255 : 1;
  }

  /**
   * The overlays in a KML document: { name, nodes, images, links }. Nodes:
   *   { kind: 'image', name, href, src, base, box, corners, bounds, drawOrder, opacity, region }
   *   { kind: 'folder', name, region, children }
   *   { kind: 'link', name, href, src, base, region, children: null until loaded }
   * src / base: the source id and the KML's own path in it, to find the files it refers to (see resolve()).
   */
  function parse(text, src, base) {
    const doc = new DOMParser().parseFromString(String(text).replace(/^\uFEFF/, ''), 'application/xml');
    const rootEl = doc.documentElement;
    if (!rootEl || rootEl.localName !== 'kml' || doc.getElementsByTagName('parsererror').length) throw new Error('The file is not a KML file.');
    const count = { images: 0, links: 0 };
    const hidden = (el) => txt(el, 'visibility') === '0';
    function walk(el) {
      const out = [];
      for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
        const name = txt(c, 'name');
        if (c.localName === 'Document' || c.localName === 'Folder') {
          if (hidden(c)) continue;
          const children = walk(c);
          if (children.length) out.push({ kind: 'folder', name, region: parseRegion(c), children });
        } else if (c.localName === 'GroundOverlay') {
          const href = txt(kid(c, 'Icon'), 'href');
          const box = parseBox(kid(c, 'LatLonBox')), quad = quadCorners(c);
          if (!href || (!box && !quad) || hidden(c)) continue;
          const corners = quad || (box.rot ? rotatedCorners(box) : null);
          out.push({ kind: 'image', name, href, src, base, box, corners, bounds: corners ? boxOf(corners) : box,
            drawOrder: num(c, 'drawOrder', 0), opacity: alphaOf(txt(c, 'color')), region: parseRegion(c) });
          count.images++;
        } else if (c.localName === 'NetworkLink') {
          const link = kid(c, 'Link') || kid(c, 'Url');
          const href = txt(link, 'href');
          if (!href || hidden(c)) continue;
          out.push({ kind: 'link', name, href, src, base, region: parseRegion(c), children: null });
          count.links++;
        }
      }
      return out;
    }
    const nodes = walk(rootEl);
    const d = kid(rootEl, 'Document') || kid(rootEl, 'Folder');
    return { name: (d && txt(d, 'name')) || '', nodes, images: count.images, links: count.links };
  }

  /**
   * Where an href in a KML points: { url } for a web address, or { path } inside the KML's source
   * ('/' separated, relative to the source's top). null for a local absolute path, which cannot be read.
   */
  function resolve(base, href) {
    href = String(href).trim().replace(/\\/g, '/');
    if (/^https?:\/\//i.test(href)) return { url: href };
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('/')) return null; // file:, C:/... and others
    let rel = href.replace(/[?#].*$/, '');
    try { rel = decodeURIComponent(rel); } catch (e) { /* keep it as it is */ }
    const parts = String(base || '').split('/').slice(0, -1);
    for (const p of rel.split('/')) {
      if (p === '..') parts.pop();
      else if (p && p !== '.') parts.push(p);
    }
    return { path: parts.join('/') };
  }

  /** Bounds { n, s, e, w } of everything in nodes (regions of links not loaded yet included), or null. */
  function boundsOf(nodes) {
    let b = null;
    const add = (x) => {
      if (!x) return;
      b = b ? { n: Math.max(b.n, x.n), s: Math.min(b.s, x.s), e: Math.max(b.e, x.e), w: Math.min(b.w, x.w) } : { n: x.n, s: x.s, e: x.e, w: x.w };
    };
    (function walk(list) {
      for (const nd of list) {
        if (nd.kind === 'image') add(nd.bounds);
        else if (nd.kind === 'folder') walk(nd.children);
        else if (nd.children) walk(nd.children);
        else add(nd.region && nd.region.box);
      }
    })(nodes);
    return b;
  }

  /**
   * What the view needs: { images: [image nodes], links: [link nodes to load] }.
   * view: { visible(box) -> bool, pixels(box) -> size on screen }.
   * Two things differ from the letter of the KML rules so that image pyramids behave as in Google Earth:
   * a Folder's maxLodPixels hides only the images directly in it (its sub-folders are the finer levels and
   * stay possible), and the coarsest image of a pyramid still shows when it is smaller than its minLodPixels.
   */
  function select(nodes, view) {
    const out = { images: [], links: [] };
    (function walk(list, shown) {
      // the images of a level first, so that its sub-levels know whether something coarser is on screen
      const imgs = list.filter((nd) => nd.kind === 'image'), rest = list.filter((nd) => nd.kind !== 'image');
      let here = shown;
      for (const nd of imgs) {
        const r = nd.region;
        if (r) {
          if (!view.visible(r.box)) continue;
          const px = view.pixels(r.box);
          if ((r.max >= 0 && px > r.max) || (px < r.min && shown)) continue;
        }
        if (!view.visible(nd.bounds)) continue;
        out.images.push(nd);
        here = true;
      }
      for (const nd of rest) {
        const r = nd.region;
        let own = true; // may this node's own images show (as opposed to its finer levels)
        if (r) {
          if (!view.visible(r.box)) continue;
          const px = view.pixels(r.box);
          if (px < r.min && here) continue;
          if (r.max >= 0 && px > r.max) own = false;
        }
        if (nd.kind === 'link') {
          if (!own && !nd.children) continue;
          if (nd.children) walk(nd.children, here);
          else out.links.push(nd);
        } else {
          walk(own ? nd.children : nd.children.filter((c) => c.kind !== 'image'), here);
        }
      }
    })(nodes, false);
    return out;
  }

  // ---------------------------------------------------------------- Leaflet

  /** Projective transform (CSS matrix3d) taking a w x h image onto the four points (UL, UR, LR, LL). */
  function quadMatrix(w, h, p) {
    const [x0, y0] = p[0], [x1, y1] = p[1], [x2, y2] = p[2], [x3, y3] = p[3];
    const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
    let g = 0, k = 0;
    if (Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9) {
      const det = dx1 * dy2 - dx2 * dy1;
      g = (dx3 * dy2 - dx2 * dy3) / det;
      k = (dx1 * dy3 - dx3 * dy1) / det;
    }
    const a = x1 - x0 + g * x1, b = x3 - x0 + k * x3, c = x0, d = y1 - y0 + g * y1, e = y3 - y0 + k * y3, f = y0;
    return 'matrix3d(' + [a / w, d / w, 0, g / w, b / h, e / h, 0, k / h, 0, 0, 1, 0, c, f, 0, 1].join(',') + ')';
  }

  function createManager(map, opts) {
    const L = window.L;
    const dpr = () => window.devicePixelRatio || 1;
    const urlFor = (nd) => {
      const r = resolve(nd.base, nd.href);
      if (!r) return null;
      if (r.url) return r.url;
      return 'gpxpro-ov://' + nd.src + '/' + r.path.split('/').map(encodeURIComponent).join('/');
    };

    // An image warped onto four corners (rotated boxes and gx:LatLonQuad).
    const QuadImage = L.Layer.extend({
      initialize(url, corners, o) { this._url = url; this._ll = corners.map((c) => L.latLng(c[0], c[1])); L.setOptions(this, o); },
      onAdd(m) {
        const img = this._img = L.DomUtil.create('img', 'leaflet-image-layer ov-img' + (m._zoomAnimated ? ' leaflet-zoom-animated' : ''));
        img.style.position = 'absolute'; img.style.left = '0'; img.style.top = '0'; img.style.transformOrigin = '0 0';
        img.style.zIndex = this.options.zIndex || 0;
        if (this.options.opacity < 1) img.style.opacity = this.options.opacity;
        img.onload = () => { if (this._img) { this._reset(); this.fire('load'); } };
        img.onerror = () => this.fire('error');
        img.src = this._url;
        this.getPane().appendChild(img);
      },
      onRemove() { if (this._img) { this._img.onload = this._img.onerror = null; L.DomUtil.remove(this._img); this._img = null; } },
      getEvents() { const ev = { zoom: this._reset, viewreset: this._reset }; if (this._map._zoomAnimated) ev.zoomanim = this._anim; return ev; },
      _apply(pts) {
        const img = this._img;
        if (!img || !img.naturalWidth) return;
        img.style.transform = quadMatrix(img.naturalWidth, img.naturalHeight, pts.map((p) => [p.x, p.y]));
      },
      _reset() { this._apply(this._ll.map((ll) => this._map.latLngToLayerPoint(ll))); },
      _anim(e) { this._apply(this._ll.map((ll) => this._map._latLngToNewLayerPoint(ll, e.zoom, e.center))); },
    });

    const list = [];
    let nextId = 1;

    function view() {
      const vb = map.getBounds().pad(0.3), z = map.getZoom();
      return {
        visible: (b) => !(b.s > vb.getNorth() || b.n < vb.getSouth() || b.w > vb.getEast() || b.e < vb.getWest()),
        pixels: (b) => {
          const p1 = map.project([Math.min(b.n, 85), b.w], z), p2 = map.project([Math.max(b.s, -85), b.e], z);
          return Math.sqrt(Math.abs((p2.x - p1.x) * (p2.y - p1.y))) * dpr();
        },
      };
    }

    function makeLayer(ov, nd) {
      const url = urlFor(nd);
      if (!url) return null;
      const o = { pane: ov.pane, interactive: false, zIndex: nd.drawOrder, opacity: nd.opacity };
      const layer = nd.corners ? new QuadImage(url, nd.corners, o)
        : L.imageOverlay(url, [[nd.box.s, nd.box.w], [nd.box.n, nd.box.e]], Object.assign({ className: 'ov-img' }, o));
      layer._ovLoaded = false;
      layer.once('load error', (e) => { layer._ovLoaded = true; if (e.type === 'error') ov.missing++; settle(ov); });
      return layer;
    }

    // Layers that left the view stay until the ones replacing them have loaded, so zooming does not blink.
    function settle(ov) {
      const waiting = [...ov.layers.values()].some((l) => ov.wanted.has(l) && !l._ovLoaded);
      if (waiting && Date.now() - ov.since < 2000) return;
      for (const [nd, l] of ov.layers) if (l && !ov.wanted.has(l)) { map.removeLayer(l); ov.layers.delete(nd); }
    }

    function updateOne(ov) {
      if (!ov.visible) return;
      const sel = select(ov.nodes, view());
      const wanted = new Set();
      for (const nd of sel.images) {
        let l = ov.layers.get(nd);
        if (l === undefined) {
          l = makeLayer(ov, nd);
          ov.layers.set(nd, l);
          if (l) l.addTo(map);
        }
        if (l) wanted.add(l);
      }
      ov.wanted = wanted;
      ov.since = Date.now();
      settle(ov);
      clearTimeout(ov.settleTimer);
      ov.settleTimer = setTimeout(() => settle(ov), 2100);
      for (const ln of sel.links) loadLink(ov, ln);
    }

    function loadLink(ov, ln) {
      if (ln.loading) return;
      ln.loading = true;
      const r = resolve(ln.base, ln.href);
      if (!r) { ln.children = []; return; }
      opts.loadText(ln.src, r.url || r.path).then((res) => {
        const sub = parse(res.text, res.source || ln.src, res.source ? res.base : r.path);
        ln.children = sub.nodes;
        if (res.source) ov.sources.push(res.source);
      }).catch(() => { ln.children = []; ov.missing++; }).then(() => { if (list.includes(ov)) { updateOne(ov); if (opts.onChange) opts.onChange(); } });
    }

    // A walk of the overlay tree is cheap (a few hundred nodes), so the view is checked at once after each move.
    function update() { list.forEach(updateOne); }
    map.on('moveend resize', update);

    function restack() {
      list.forEach((ov, i) => { map.getPane(ov.pane).style.zIndex = 250 + i; });
    }

    return {
      list: () => list.slice(),
      /** Adds the overlays of a KML file record ({ name, text, source, base }); returns the overlay, or null if it has none. */
      add(file) {
        const p = parse(file.text, file.source, file.base);
        if (!p.images && !p.links) return null;
        const ov = { id: nextId++, name: p.name || file.name.replace(/\.(kml|kmz)$/i, ''), file: file.path || '', nodes: p.nodes, images: p.images,
          links: p.links, visible: true, opacity: 1, layers: new Map(), wanted: new Set(), since: 0, missing: 0, sources: [file.source] };
        ov.pane = 'ov' + ov.id;
        map.createPane(ov.pane).style.pointerEvents = 'none';
        list.push(ov);
        restack();
        updateOne(ov);
        return ov;
      },
      remove(ov) {
        const i = list.indexOf(ov);
        if (i < 0) return;
        list.splice(i, 1);
        for (const l of ov.layers.values()) if (l) map.removeLayer(l);
        ov.layers.clear();
        clearTimeout(ov.settleTimer);
        const pane = map.getPane(ov.pane);
        if (pane) { L.DomUtil.remove(pane); delete map._panes[ov.pane]; }
        restack();
      },
      setVisible(ov, on) {
        ov.visible = !!on;
        map.getPane(ov.pane).style.display = on ? '' : 'none';
        if (on) updateOne(ov);
        else { for (const l of ov.layers.values()) if (l) map.removeLayer(l); ov.layers.clear(); ov.wanted.clear(); }
      },
      setOpacity(ov, v) { ov.opacity = v; map.getPane(ov.pane).style.opacity = v; },
      /** Moves an overlay up (+1, drawn over the next one) or down (-1) in the stack. */
      move(ov, d) {
        const i = list.indexOf(ov), j = i + d;
        if (i < 0 || j < 0 || j >= list.length) return;
        list.splice(i, 1);
        list.splice(j, 0, ov);
        restack();
      },
      bounds(ov) { const b = boundsOf(ov.nodes); return b ? L.latLngBounds([b.s, b.w], [b.n, b.e]) : null; },
      /** Images on the map now (for tests and the status line). */
      shown(ov) { return [...ov.layers.values()].filter(Boolean).length; },
      update,
    };
  }

  return { parse, resolve, select, boundsOf, rotatedCorners, quadMatrix, alphaOf, createManager };
});
