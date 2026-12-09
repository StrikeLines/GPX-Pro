/* app.js - GPX Pro user interface (Electron renderer). */
(() => {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const NM = GPX.NM_METERS;
  const TYPES = { w: 'waypoints', r: 'routes', t: 'tracks' };
  const TYPE_LABEL = { w: 'waypoint', r: 'route', t: 'track' };
  const COLORS = { w: '#ff4040', r: '#ff3df0', t: '#ffb020', p: '#39d98a', sel: '#ffe14a' };
  const MAX_LIST_ROWS = 3000;
  const MAX_HANDLES = 800;
  const SYMBOLS = [
    'Waypoint', 'Fishing Area', 'Wreck', 'Shipwreck', 'Anchor', 'Marina', 'Boat Ramp', 'Diving Area',
    'Danger Area', 'Skull and Crossbones', 'Flag, Blue', 'Flag, Green', 'Flag, Red', 'Pin, Blue', 'Pin, Green',
    'Pin, Red', 'Navaid, Green', 'Navaid, Red', 'Navaid, White', 'Buoy, White', 'Light', 'Bridge', 'Fuel',
    'Man Overboard', 'Residence', 'Circle with X', 'Block, Blue', 'Block, Green', 'Block, Red',
  ];

  // ------------------------------------------------------------------ state

  const state = {
    waypoints: [], routes: [], tracks: [],
    folders: [],         // waypoint folders in list order: { name, open }; waypoint.folder holds the name
    sel: new Set(),      // keys "w:id", "r:id", "t:id" in the order they were selected
    anchor: null,        // last clicked key, for shift-range selection in the list
    vertex: null,        // { si, i } selected point of the single selected route/track
    tool: 'select',
    tab: 'w',
    ovSel: null,         // id of the image overlay selected on the Overlays tab
    filter: '',
    file: null,
    dirty: false,
  };

  const settings = Object.assign({
    basemap: 'noaa', coordFmt: 'ddm',
    labels: null, // { w, r, t } name labels per feature type
    customLayers: [], view: { lat: 29.6, lon: -86.2, zoom: 7 },
    grid: { units: 'm', spacing: 50, cols: 10, rows: 10, heading: 0, anchor: 'corner', sym: 'Waypoint' },
    wptSort: { by: 'manual', desc: false }, // order of the waypoint list, see sortWaypoints
  }, loadSettings());
  if (!settings.labels) { const on = settings.labelsOn !== false; settings.labels = { w: on, r: on, t: on }; } // labelsOn: versions before 1.3
  // Until 1.6 the default map was satellite, and every install saved it with the map view. Move those
  // to the new default, the NOAA chart, once; a map picked from now on is kept.
  if (!(settings.settingsVersion >= 2)) {
    if (settings.basemap === 'sat') settings.basemap = 'noaa';
    settings.settingsVersion = 2;
  }
  delete settings.overlayOn; delete settings.overlayOpacity; // the chart overlay was removed in 1.6
  if (!(settings.grid.cols >= 1) || !(settings.grid.rows >= 1)) { settings.grid.cols = 10; settings.grid.rows = 10; settings.grid.sym = 'Waypoint'; } // settings saved by version 1.1

  function loadSettings() {
    try { return JSON.parse(localStorage.getItem('gpxwb-settings') || '{}'); } catch (e) { return {}; }
  }
  function saveSettings() {
    try { localStorage.setItem('gpxwb-settings', JSON.stringify(settings)); } catch (e) { /* not fatal */ }
  }

  // ------------------------------------------------------------------ helpers

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v !== false && v !== null && v !== undefined) el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
    return el;
  }
  const escHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const nm = (m) => (m / NM).toFixed(2) + ' nm';
  const fmtLat = (v) => GPX.formatLat(v, settings.coordFmt);
  const fmtLon = (v) => GPX.formatLon(v, settings.coordFmt);
  const keyOf = (type, o) => type + ':' + o.id;
  const plural = (n, word) => n.toLocaleString() + ' ' + word + (n === 1 ? '' : 's');
  const isMac = window.api.platform === 'darwin';
  // Shortcut names in messages are written for Windows; on a Mac they read Cmd+Z, Cmd+Shift+Z and so on.
  const keyText = (t) => (isMac ? String(t).replace(/Ctrl\+Y/g, 'Cmd+Shift+Z').replace(/Ctrl/g, 'Cmd').replace(/\bDel\b/g, 'Delete') : t);
  // Ctrl-click adds to a selection; on a Mac Ctrl-click is a right-click, so Cmd-click does it.
  const addKey = (e) => e.ctrlKey || e.metaKey;
  const status = (msg) => { $('#st-msg').textContent = keyText(msg); };

  function find(key) {
    if (!key) return null;
    const type = key[0];
    const arr = state[TYPES[type]];
    const idx = arr.findIndex((o) => o.id === key.slice(2));
    return idx < 0 ? null : { key, type, arr, idx, obj: arr[idx] };
  }
  const selected = (type) => [...state.sel].map(find).filter((f) => f && (!type || f.type === type));
  const single = () => (state.sel.size === 1 ? find([...state.sel][0]) : null);
  const linesOf = (f) => (f.type === 'r' ? [f.obj.points] : f.obj.segments);

  function nextName(arr, base) {
    let max = 0;
    const re = new RegExp('^' + base + ' ?(\\d+)$', 'i');
    for (const o of arr) { const m = re.exec(o.name || ''); if (m) max = Math.max(max, +m[1]); }
    return max + 1;
  }

  function setDirty(d) {
    state.dirty = d;
    window.api.setState({ dirty: d, file: state.file || state.saveName }); // saveName: opened from KML, ADM, ...
  }

  // ------------------------------------------------------------------ undo / redo

  const undoStack = [];
  const redoStack = [];
  const snapshot = () => structuredClone({ waypoints: state.waypoints, routes: state.routes, tracks: state.tracks, folders: state.folders });

  /** Call before every change to the document. */
  function checkpoint() {
    undoStack.push(snapshot());
    if (undoStack.length > 40) undoStack.shift();
    redoStack.length = 0;
    setDirty(true);
  }
  function restore(snap) {
    Object.assign(state, snap);
    state.sel = new Set([...state.sel].filter(find));
    state.vertex = null;
    setDirty(true);
    refresh();
  }
  function undo() {
    if (!undoStack.length) return status('Nothing to undo');
    redoStack.push(snapshot());
    restore(undoStack.pop());
    status('Undone');
  }
  function redo() {
    if (!redoStack.length) return status('Nothing to redo');
    undoStack.push(snapshot());
    restore(redoStack.pop());
    status('Redone');
  }

  // ------------------------------------------------------------------ modal dialogs

  let modalOpen = false;

  /**
   * fields: [{ id, label, type: 'text'|'number'|'check'|'select', value, options:[[value,label]], list }]
   * Resolves to { id: value } or null when cancelled.
   */
  function dialog({ title, text, fields = [], ok = 'OK', cancel = 'Cancel' }) {
    return new Promise((resolve) => {
      const box = $('#modal-box');
      box.textContent = '';
      const inputs = {};
      box.append(h('h2', {}, title));
      if (text) box.append(h('p', {}, text));
      for (const f of fields) {
        let inp;
        if (f.type === 'check') {
          inp = h('input', { type: 'checkbox' });
          inp.checked = !!f.value;
          box.append(h('label', { class: 'check' }, inp, f.label));
        } else {
          if (f.type === 'select') {
            inp = h('select', {}, f.options.map(([v, l]) => h('option', { value: v }, l)));
          } else {
            inp = h('input', { type: f.type === 'number' ? 'number' : 'text', list: f.list, min: f.min, step: f.step });
          }
          inp.value = f.value === undefined ? '' : f.value;
          box.append(h('div', { class: 'field' }, h('label', {}, f.label), inp));
        }
        inputs[f.id] = inp;
      }
      const finish = (accept) => {
        document.removeEventListener('keydown', onKey, true);
        $('#modal').classList.add('hidden');
        modalOpen = false;
        if (!accept) return resolve(null);
        const out = {};
        for (const f of fields) {
          const inp = inputs[f.id];
          out[f.id] = f.type === 'check' ? inp.checked : f.type === 'number' ? Number(inp.value) : inp.value;
        }
        resolve(out);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
        else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); e.stopPropagation(); finish(true); }
      };
      document.addEventListener('keydown', onKey, true);
      const okBtn = h('button', { class: 'ok', onclick: () => finish(true) }, ok);
      box.append(h('div', { class: 'actions' },
        cancel ? h('button', { onclick: () => finish(false) }, cancel) : null, okBtn));
      modalOpen = true;
      $('#modal').classList.remove('hidden');
      const first = fields.length ? inputs[fields[0].id] : okBtn;
      first.focus();
      if (first.select) first.select();
    });
  }
  const alertBox = (title, text) => dialog({ title, text, cancel: null });
  const confirmBox = async (title, text, ok) => (await dialog({ title, text, ok: ok || 'OK' })) !== null;

  // ------------------------------------------------------------------ map and base layers

  const BUILTIN_LAYERS = [
    { id: 'sat', name: 'Satellite (Esri World Imagery)', kind: 'xyz', maxNativeZoom: 19,
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics' },
    // This NOAA tile cache numbers its levels two below standard web-map zoom, hence zoomOffset.
    { id: 'noaa', name: 'NOAA Nautical Chart', kind: 'xyz', maxNativeZoom: 16, zoomOffset: -2,
      url: 'https://gis.charttools.noaa.gov/arcgis/rest/services/MarineChart_Services/NOAACharts/MapServer/tile/{z}/{y}/{x}',
      attribution: 'NOAA Office of Coast Survey' },
    { id: 'enc', name: 'NOAA ENC (ECDIS symbols)', kind: 'wms', layers: '0,1,2,3,4,5,6,7',
      url: 'https://gis.charttools.noaa.gov/arcgis/rest/services/MCS/ENCOnline/MapServer/exts/MaritimeChartService/WMSServer',
      attribution: 'NOAA Office of Coast Survey' },
    { id: 'ocean', name: 'Ocean Basemap (Esri)', kind: 'xyz', maxNativeZoom: 13,
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Base/MapServer/tile/{z}/{y}/{x}',
      attribution: 'Esri, GEBCO, NOAA' },
    { id: 'street', name: 'Street Map (Esri)', kind: 'xyz', maxNativeZoom: 19,
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      attribution: '&copy; Esri' },
  ];
  const allLayers = () => BUILTIN_LAYERS.concat(settings.customLayers);

  function makeLayer(def, extra) {
    const opts = Object.assign({ maxZoom: 21, attribution: def.attribution || '' }, extra);
    if (def.kind === 'wms') {
      return L.tileLayer.wms(def.url, Object.assign(opts, {
        layers: def.layers || '0', format: 'image/png', transparent: true, version: '1.3.0',
      }));
    }
    if (def.maxNativeZoom) opts.maxNativeZoom = def.maxNativeZoom;
    if (def.zoomOffset) opts.zoomOffset = def.zoomOffset;
    return L.tileLayer(def.url, opts);
  }

  // One canvas for every vector layer. With a second one (Leaflet makes its own for layers that name no
  // renderer, such as the drawing tools' lines) the top canvas covers the map and swallows the clicks meant
  // for waypoints, routes and tracks, so after any drawing or measuring, clicking items did nothing.
  const canvas = L.canvas({ tolerance: 7, padding: 0.4 });
  const map = L.map('map', { renderer: canvas, preferCanvas: true, worldCopyJump: true, maxZoom: 21, zoomSnap: 0.5 })
    .setView([settings.view.lat, settings.view.lon], settings.view.zoom);
  L.control.scale({ position: 'bottomright' }).addTo(map);
  map.attributionControl.setPrefix(false);

  const objLayer = L.layerGroup().addTo(map);
  const labelLayer = L.layerGroup().addTo(map);
  const drawLayer = L.layerGroup().addTo(map);
  const handleLayer = L.layerGroup().addTo(map);
  // Image overlays from KML / KMZ (view only: they are not part of the document and are not saved in the GPX)
  const overlays = Overlays.createManager(map, {
    loadText: (src, name) => window.api.overlayText(src, name),
    onChange: () => { if (state.tab === 'o') renderList(); },
  });
  const layerOf = new Map();

  let baseLayer = null;
  let tileErrors = [];
  const onTileError = () => {
    // A few failures are normal (requests cancelled while panning); only report a burst.
    const now = Date.now();
    tileErrors = tileErrors.filter((t) => now - t < 10000);
    tileErrors.push(now);
    if (tileErrors.length === 8) status('Map tiles are failing to load. Check the internet connection or try another map layer.');
  };

  function applyBasemap() {
    const def = allLayers().find((l) => l.id === settings.basemap) || BUILTIN_LAYERS.find((l) => l.id === 'noaa');
    settings.basemap = def.id;
    if (baseLayer) map.removeLayer(baseLayer);
    baseLayer = makeLayer(def, { zIndex: 1 }).on('tileerror', onTileError).addTo(map);
    saveSettings();
  }

  function fillBasemapSelect() {
    const sel = $('#basemap');
    sel.textContent = '';
    for (const l of allLayers()) sel.append(h('option', { value: l.id }, l.name));
    sel.value = settings.basemap;
  }

  // ------------------------------------------------------------------ drawing the document on the map

  function bindObject(layer, key, name) {
    layer.on('click', (e) => {
      if (state.tool !== 'select') return; // while drawing, clicks fall through to the map
      L.DomEvent.stopPropagation(e);
      const oe = e.originalEvent;
      // a waypoint lying on (or next to) a route or track wins over the line underneath it
      const w = key[0] !== 'w' && e.containerPoint ? snapWaypoint(e.containerPoint) : null;
      select(w ? keyOf('w', w) : key, addKey(oe) || oe.shiftKey);
    });
    layer.on('contextmenu', (e) => {
      if (state.tool !== 'select') return;
      L.DomEvent.stop(e);
      const w = key[0] !== 'w' && e.containerPoint ? snapWaypoint(e.containerPoint) : null;
      openCtxMenu(w ? keyOf('w', w) : key, e.originalEvent.clientX, e.originalEvent.clientY);
    });
    // The hover name of a waypoint only shows while its label is hidden (decluttered or turned off).
    // Set before bindTooltip, which registers this method as its mouseover handler.
    if (key[0] === 'w') {
      layer._openTooltip = function (e) { if (!labelPos.has(key)) L.Layer.prototype._openTooltip.call(this, e); };
    }
    layer.bindTooltip(escHtml(name || '(unnamed)'), { sticky: true, className: 'wl' });
    objLayer.addLayer(layer);
    layerOf.set(key, layer);
  }

  // ------------------------------------------------------------------ waypoint symbol icons

  // Each distinct <sym> name gets its own colour and shape (see symbols.js). symIcons is rebuilt from the
  // document whenever the map or list is drawn, so new and edited symbols are picked up.
  let symIcons = Symbols.assign([]);
  const updateSymIcons = () => { symIcons = Symbols.assign(state.waypoints.map((w) => w.sym)); };
  const symStyle = (w) => Symbols.style(symIcons.iconOf(w.sym));
  const WPT_R = 5, WPT_R_SEL = 7;
  const symSvgCache = new Map();
  function setSymIcon(el, sym) { // fills el with the icon for a symbol name
    const i = symIcons.iconOf(sym);
    if (!symSvgCache.has(i)) symSvgCache.set(i, Symbols.svg(i, 14));
    el.innerHTML = symSvgCache.get(i); // markup built by symbols.js from its own constants, no user text
    el.title = (sym || '').trim() ? 'Symbol: ' + sym.trim() : 'No symbol';
    return el;
  }
  const symIcon = (sym) => setSymIcon(h('span', { class: 'sym' }), sym);

  // A circle marker drawn as the waypoint's symbol shape on the shared canvas.
  L.Canvas.include({
    _updateSymbol(layer) {
      if (!this._drawing || layer._empty()) return;
      const p = layer._point, ctx = this._ctx, r = Math.max(layer._radius, 1);
      const pts = Symbols.outline(layer.options.shape);
      ctx.beginPath();
      if (!pts) ctx.arc(p.x, p.y, r, 0, Math.PI * 2, false);
      else {
        pts.forEach(([x, y], i) => (i ? ctx.lineTo(p.x + x * r, p.y + y * r) : ctx.moveTo(p.x + x * r, p.y + y * r)));
        ctx.closePath();
      }
      ctx.lineJoin = 'round';
      this._fillStroke(ctx, layer);
    },
  });
  const SymbolMarker = L.CircleMarker.extend({
    _reach() { return Symbols.reach(this.options.shape); },
    _updatePath() { this._renderer._updateSymbol(this); },
    _updateBounds() {
      const r = this._radius * this._reach() + this.options.weight, w = this._clickTolerance();
      this._pxBounds = L.bounds(this._point.subtract([r + w, r + w]), this._point.add([r + w, r + w]));
    },
    _containsPoint(p) { return p.distanceTo(this._point) <= this._radius * this._reach() + this._clickTolerance(); },
  });

  // A route's or track's own line colour (gpxx:DisplayColor), or '' to draw it in the default colour.
  const lineHex = (o) => GPX.colorHex(GPX.lineColor(o));

  function renderMap() {
    updateSymIcons();
    objLayer.clearLayers();
    layerOf.clear();
    for (const t of state.tracks) {
      const k = keyOf('t', t), s = state.sel.has(k);
      const ll = t.segments.map((seg) => seg.map((p) => [p.lat, p.lon]));
      const c = s ? COLORS.sel : lineHex(t) || (t.polygon ? COLORS.p : COLORS.t);
      bindObject(t.polygon
        ? L.polygon(ll, { renderer: canvas, color: c, weight: s ? 3.5 : 2.5, fillColor: c, fillOpacity: 0.18 })
        : L.polyline(ll, { renderer: canvas, color: c, weight: s ? 4 : 2.5 }), k, t.name);
    }
    for (const r of state.routes) {
      const k = keyOf('r', r), s = state.sel.has(k);
      bindObject(L.polyline(r.points.map((p) => [p.lat, p.lon]),
        { renderer: canvas, color: s ? COLORS.sel : lineHex(r) || COLORS.r, weight: s ? 4 : 3 }), k, r.name);
    }
    for (const w of state.waypoints) {
      const k = keyOf('w', w), s = state.sel.has(k);
      const st = symStyle(w);
      bindObject(new SymbolMarker([w.lat, w.lon], {
        renderer: canvas, radius: s ? WPT_R_SEL : WPT_R, color: '#111', weight: 1.5, shape: st.shape,
        fillColor: s ? COLORS.sel : st.color, fillOpacity: 1,
      }), k, w.name);
    }
    renderLabels();
    buildHandles();
  }

  // Label box sizes are estimated from the text width (canvas measureText, cached) rather than read back
  // from the DOM, so that thousands of candidate labels can be weighed without any layout work.
  const LABEL_FONT = '11px "Segoe UI", system-ui, sans-serif';
  const labelSize = (() => {
    const ctx = document.createElement('canvas').getContext('2d');
    const cache = new Map();
    let height = 0;
    return (text, bold) => {
      if (!height) { // one real tooltip tells the line height and padding of the .wl style
        const probe = h('div', { class: 'leaflet-tooltip wl', style: 'position:absolute;visibility:hidden' }, 'Xg');
        map.getContainer().append(probe);
        height = probe.offsetHeight || 15;
        probe.remove();
      }
      const k = (bold ? 'b' : 'n') + text;
      if (!cache.has(k)) {
        if (cache.size > 50000) cache.clear();
        ctx.font = (bold ? '600 ' : '') + LABEL_FONT;
        cache.set(k, Math.ceil(ctx.measureText(text).width) + 8); // + .wl horizontal padding
      }
      return { w: cache.get(k), h: height };
    };
  })();
  let labelPos = new Map(); // key -> position of each label shown last time, so labels stay put
  const MAX_LABEL_CANDIDATES = 20000;

  // Decluttered labels: a label is shown only where it fits without overlapping another label, a waypoint
  // or the map edge, so zoomed out only some appear and more appear as the map is zoomed in. Selected
  // features are labelled first, then routes, tracks and waypoints. See labels.js.
  function renderLabels() {
    labelLayer.clearLayers();
    const size = map.getSize();
    const b = map.getBounds().pad(0.05);
    const px = (p) => map.latLngToContainerPoint([p.lat, p.lon]);
    const inView = state.waypoints.filter((w) => b.contains([w.lat, w.lon]));
    const obstacles = inView.map((w) => {
      const p = px(w);
      return { x: p.x, y: p.y, r: (state.sel.has(keyOf('w', w)) ? WPT_R_SEL : WPT_R) * Symbols.reach(symStyle(w).shape) + 1.5 }; // marker + outline
    });
    // Labels take clicks, so keep them off the drag handles of the selected route / track.
    const f = single();
    if (f && f.type !== 'w' && state.tool === 'select') {
      for (const pts of linesOf(f)) {
        pts.forEach((p, i) => {
          if (!b.contains([p.lat, p.lon])) return;
          const q = px(p);
          obstacles.push({ x: q.x, y: q.y, r: 7 });
          const n = pts[i + 1];
          if (n) { const m = px({ lat: (p.lat + n.lat) / 2, lon: (p.lon + n.lon) / 2 }); obstacles.push({ x: m.x, y: m.y, r: 6 }); }
        });
        if (obstacles.length > MAX_LABEL_CANDIDATES) break;
      }
    }
    const cands = [];
    const add = (key, p, name, cls, bold, gap) => {
      const s = labelSize(name, bold), q = px(p);
      cands.push({ key, x: q.x, y: q.y, w: s.w, h: s.h, gap, name, cls, first: state.sel.has(key), at: p });
    };
    // A route or track is labelled at its start, or failing that its middle or end, whichever is in view.
    const lineLabels = (type, items, pointsOf, cls) => {
      for (const o of items) {
        if (!o.name) continue;
        const pts = pointsOf(o);
        const at = [pts[0], pts[pts.length >> 1], pts[pts.length - 1]].find((p) => p && b.contains([p.lat, p.lon]));
        if (at) add(keyOf(type, o), at, o.name, cls, true, 6);
      }
    };
    if (settings.labels.r) lineLabels('r', state.routes, (r) => r.points, 'lr');
    if (settings.labels.t) lineLabels('t', state.tracks, (t) => [].concat(...t.segments), 'lt');
    if (settings.labels.w) {
      for (const w of inView) {
        if (!w.name) continue;
        const k = keyOf('w', w);
        add(k, w, w.name, 'lw', false, (state.sel.has(k) ? WPT_R_SEL : WPT_R) * Symbols.reach(symStyle(w).shape) + 2); // clear of the marker
        if (cands.length >= MAX_LABEL_CANDIDATES) break; // far too dense to read anyway; zoom in
      }
    }
    // Selected features go first; place() then keeps labels already on screen ahead of new ones.
    const ordered = cands.filter((c) => c.first).concat(cands.filter((c) => !c.first));
    const placed = Labels.place(ordered.map((c) => ({ key: c.key, x: c.x, y: c.y, w: c.w, h: c.h, gap: c.gap })),
      { width: size.x, height: size.y, obstacles, previous: labelPos, first: ordered.filter((c) => c.first).length });
    const byKey = new Map(cands.map((c) => [c.key, c]));
    labelPos = new Map();
    for (const pl of placed) {
      const c = byKey.get(pl.key);
      labelPos.set(pl.key, pl.pos);
      if (pl.key[0] === 'w') { const ly = layerOf.get(pl.key); if (ly && ly.isTooltipOpen()) ly.closeTooltip(); }
      // direction 'center' puts the tooltip's middle at anchor + offset; aim it at the chosen box's middle
      const tip = L.tooltip({ permanent: true, direction: 'center', offset: [pl.x + c.w / 2 - c.x, pl.y + c.h / 2 - c.y], className: 'wl pick ' + c.cls })
        .setLatLng([c.at.lat, c.at.lon]).setContent(escHtml(c.name)).addTo(labelLayer);
      // Clicking a label selects its feature, as clicking the feature does (labels only take clicks in
      // Select mode, see styles.css; while drawing, clicks go through them to the map).
      L.DomEvent.on(tip.getElement(), 'click', (e) => {
        L.DomEvent.stop(e);
        if (state.tool !== 'select' || map.dragging.moved()) return;
        select(c.key, addKey(e) || e.shiftKey);
      });
      L.DomEvent.on(tip.getElement(), 'dblclick', L.DomEvent.stop);
      L.DomEvent.on(tip.getElement(), 'contextmenu', (e) => {
        L.DomEvent.stop(e);
        if (state.tool === 'select') openCtxMenu(c.key, e.clientX, e.clientY);
      });
    }
  }

  function setLabels(change) {
    Object.assign(settings.labels, change);
    saveSettings();
    const L3 = settings.labels;
    $('#labelsOn').checked = L3.w || L3.r || L3.t;
    $('#labelsOn').indeterminate = $('#labelsOn').checked && !(L3.w && L3.r && L3.t);
    window.api.setLabels(L3);
    renderLabels();
    const names = { w: 'Waypoint', r: 'Route', t: 'Track' };
    status('Labels: ' + 'wrt'.split('').map((t) => names[t] + ' ' + (L3[t] ? 'on' : 'off')).join(', '));
  }
  const toggleLabels = (t) => setLabels({ [t]: !settings.labels[t] });
  const toggleAllLabels = () => { const on = !(settings.labels.w || settings.labels.r || settings.labels.t); setLabels({ w: on, r: on, t: on }); };

  // Draggable handles for whatever single object is selected.
  let dragging = false;

  function handle(lat, lon, cls, size, z) {
    return L.marker([lat, lon], {
      draggable: true, zIndexOffset: z, bubblingMouseEvents: false,
      icon: L.divIcon({ className: cls, iconSize: [size, size] }),
    });
  }

  function buildHandles() {
    handleLayer.clearLayers();
    const f = single();
    if (!f || state.tool !== 'select') return;

    // Waypoints are deliberately not draggable on the map, so a stray click-and-drag can never
    // move one. Their position is changed only by editing Latitude / Longitude in the side panel.
    if (f.type === 'w') return;

    const lines = linesOf(f);
    const layer = layerOf.get(f.key);
    const syncLine = () => {
      const ll = lines.map((pts) => pts.map((p) => [p.lat, p.lon]));
      layer.setLatLngs(f.type === 'r' ? ll[0] : ll);
      updateMeasure(); // live length / area while a handle is dragged
    };
    const b = map.getBounds().pad(0.15);
    const vis = [];
    lines.forEach((pts, si) => pts.forEach((p, i) => { if (b.contains([p.lat, p.lon])) vis.push({ pts, si, i, p }); }));
    if (vis.length > MAX_HANDLES) {
      status(vis.length.toLocaleString() + ' points in view - zoom in to edit individual points');
      return;
    }

    for (const v of vis) {
      const isSel = state.vertex && state.vertex.si === v.si && state.vertex.i === v.i;
      const cls = 'vh' + (isSel ? ' sel' : v.i === 0 && v.si === 0 ? ' first' : '');
      const m = handle(v.p.lat, v.p.lon, cls, 11, 900).addTo(handleLayer);
      if (f.type === 'r' && v.p.name) m.bindTooltip(escHtml(v.p.name), { className: 'wl', direction: 'top', offset: [0, -6] });
      m.on('dragstart', () => { dragging = true; checkpoint(); });
      m.on('drag', () => { const ll = m.getLatLng(); v.p.lat = ll.lat; v.p.lon = ll.lng; syncLine(); });
      m.on('dragend', () => {
        const ll = m.getLatLng().wrap();
        v.p.lat = ll.lat; v.p.lon = ll.lng;
        dragging = false;
        state.vertex = { si: v.si, i: v.i };
        refresh();
      });
      m.on('click', () => { state.vertex = { si: v.si, i: v.i }; renderProps(); buildHandles(); updateMeasure(); });
      m.on('contextmenu', () => deleteVertex(f, v.si, v.i));
    }

    if (vis.length > 250) return;
    for (const v of vis) {
      const q = v.pts[v.i + 1] || (f.obj.polygon && v.pts.length > 2 ? v.pts[0] : null); // a polygon's last edge closes the ring
      if (!q) continue;
      const m = handle((v.p.lat + q.lat) / 2, (v.p.lon + q.lon) / 2, 'mh', 9, 800).addTo(handleLayer);
      m.bindTooltip('Drag to insert a point', { className: 'wl' });
      let np = null;
      m.on('dragstart', () => {
        dragging = true;
        checkpoint();
        const ll = m.getLatLng();
        np = { lat: ll.lat, lon: ll.lng, ele: null, time: '', name: '', cmt: '', desc: '', sym: '', type: '', ext: '' };
        if (f.type === 'r') { np.name = uniquePointName(f.obj); np.sym = v.p.sym || 'Waypoint'; }
        v.pts.splice(v.i + 1, 0, np);
      });
      m.on('drag', () => { const ll = m.getLatLng(); np.lat = ll.lat; np.lon = ll.lng; syncLine(); });
      m.on('dragend', () => {
        const ll = m.getLatLng().wrap();
        np.lat = ll.lat; np.lon = ll.lng;
        dragging = false;
        state.vertex = { si: v.si, i: v.i + 1 };
        refresh();
      });
    }
  }

  function uniquePointName(route) {
    const names = new Set(route.points.map((p) => p.name));
    const first = route.points.find((p) => /\d+$/.test(p.name || ''));
    const prefix = first ? first.name.replace(/\d+$/, '') : GPX.defaultPrefix(route.name);
    let n = route.points.length + 1;
    let name;
    do { name = prefix + String(n++).padStart(3, '0'); } while (names.has(name));
    return name;
  }

  function deleteVertex(f, si, i) {
    const lines = linesOf(f);
    const total = lines.reduce((n, pts) => n + pts.length, 0);
    const kind = f.obj.polygon ? 'polygon' : TYPE_LABEL[f.type];
    if (total <= (f.obj.polygon ? 3 : 2)) return status('A ' + kind + ' needs at least ' + (f.obj.polygon ? 'three' : 'two') + ' points. Delete the whole ' + kind + ' instead.');
    checkpoint();
    lines[si].splice(i, 1);
    if (f.type === 't') f.obj.segments = f.obj.segments.filter((s) => s.length);
    state.vertex = null;
    refresh();
    status('Point deleted');
  }

  // ------------------------------------------------------------------ selection

  function select(key, additive) {
    if (additive) {
      if (state.sel.has(key)) state.sel.delete(key); else state.sel.add(key);
    } else {
      state.sel = new Set([key]);
    }
    state.anchor = key;
    state.vertex = null;
    state.tab = key[0];
    const fo = key[0] === 'w' && state.sel.has(key) && folderByName((find(key) || { obj: {} }).obj.folder);
    if (fo) fo.open = true; // so its row can be seen
    refresh();
    const row = $('#list .row.sel');
    if (row) row.scrollIntoView({ block: 'nearest' });
  }

  function clearSelection() {
    if (!state.sel.size && !state.vertex) return;
    state.sel.clear();
    state.vertex = null;
    refresh();
  }

  // ------------------------------------------------------------------ right-click menu on map items

  const TYPE_NAME = { w: 'Waypoint', r: 'Route', t: 'Track' };
  let ctxMenu = null;

  function closeCtxMenu() {
    if (!ctxMenu) return;
    ctxMenu.remove();
    ctxMenu = null;
  }

  /** A menu at x, y (page coordinates). items: [label, hint, fn, cls] */
  function showMenu(title, items, x, y) {
    closeCtxMenu();
    const item = ([label, hint, fn, cls]) => h('button', {
      class: 'ctx-item' + (cls ? ' ' + cls : ''), role: 'menuitem',
      onclick: () => { closeCtxMenu(); fn(); },
    }, h('span', {}, label), h('span', { class: 'ctx-hint' }, keyText(hint || '')));
    ctxMenu = h('div', { id: 'ctxmenu', role: 'menu', oncontextmenu: (e) => e.preventDefault() },
      h('div', { class: 'ctx-title' }, title), items.map(item));
    document.body.append(ctxMenu);
    const r = ctxMenu.getBoundingClientRect(); // keep it on screen
    ctxMenu.style.left = Math.max(0, Math.min(x, innerWidth - r.width - 4)) + 'px';
    ctxMenu.style.top = Math.max(0, Math.min(y, innerHeight - r.height - 4)) + 'px';
    ctxMenu.querySelector('button').focus();
  }

  /** Copy / Edit / Zoom To / Move to Folder / convert / Delete for the item under the cursor (on the map or in the list). */
  function openCtxMenu(key, x, y) {
    closeCtxMenu();
    if (state.tool !== 'select' || !find(key)) return;
    if (!state.sel.has(key)) select(key); // an item outside the selection is selected on its own first
    const n = state.sel.size, f = single();
    const title = f ? TYPE_NAME[f.type] + ': ' + (f.obj.name || '(unnamed)') : plural(n, 'item') + ' selected';
    showMenu(title, [
      ['Copy', 'Ctrl+C', cmdCopy],
      ['Edit', 'Enter', focusProps],
      ['Zoom To', '', () => zoomTo(selected())],
      selected('w').length ? ['Move to Folder…', 'Ctrl+M', cmdMoveToFolder] : null,
      selected('w').length > 1 ? ['Change Symbol…', '', cmdChangeSymbol] : null,
      selected('t').length || selected('r').length ? ['Change Colour…', '', cmdChangeColor] : null,
      selected('t').length ? ['Track → Route…', '', cmdTrackToRoute] : null,
      selected('r').length ? ['Route → Track', '', cmdRouteToTrack] : null,
      ['Delete', 'Del', cmdDelete, 'danger'],
    ].filter(Boolean), x, y);
  }

  function openFolderMenu(name, x, y) {
    if (!folderByName(name)) return;
    const n = inFolder(name).length;
    showMenu('Folder: ' + name + ' (' + plural(n, 'waypoint') + ')', [
      ['Export Folder…', '', () => exportFolder(name)],
      ['Select Waypoints', 'Click', () => selectFolder(name)],
      ['Zoom To', '', () => zoomTo(inFolder(name).map((w) => ({ type: 'w', obj: w })))],
      ['Rename', 'Dbl-click', () => editFolderName(name)],
      ['Delete Folder…', '', () => deleteFolder(name), 'danger'],
    ], x, y);
  }

  // Close it on a click elsewhere, Esc, or when the map moves; arrow keys walk the items.
  document.addEventListener('mousedown', (e) => { if (ctxMenu && !ctxMenu.contains(e.target)) closeCtxMenu(); }, true);
  document.addEventListener('keydown', (e) => {
    if (!ctxMenu) return;
    if (e.key === 'Escape') { closeCtxMenu(); e.preventDefault(); e.stopPropagation(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = [...ctxMenu.querySelectorAll('button')];
      const i = items.indexOf(document.activeElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
      e.preventDefault(); e.stopPropagation();
    }
  }, true);
  window.addEventListener('blur', closeCtxMenu);
  window.addEventListener('resize', closeCtxMenu);

  /** Edit: bring the properties panel into focus and flash its outline, so it is clear where to edit. */
  function focusProps() {
    const box = $('#props');
    box.scrollTop = 0;
    box.classList.remove('flash');
    void box.offsetWidth; // restart the animation
    box.classList.add('flash');
    const inp = box.querySelector('.field input:not([readonly]), .field textarea:not([readonly]), .field select');
    if (inp) {
      inp.focus();
      if (inp.setSelectionRange && inp.type !== 'number') inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  }

  // Copy and paste of items as GPX text: the copy is GPX 1.1, so it can also be pasted into a text editor or
  // another GPX program, and GPX copied from elsewhere pastes in as new items. In text fields the normal
  // text copy / paste applies.
  const inTextField = () => /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '');
  let copyRequested = false;
  function cmdCopy() {
    if (!state.sel.size) return status('Nothing selected');
    copyRequested = true;
    try { document.execCommand('copy'); } finally { copyRequested = false; } // goes through the copy handler below
  }
  document.addEventListener('copy', (e) => {
    if (!copyRequested && (inTextField() || String(window.getSelection()))) return;
    const items = selected();
    if (!items.length || modalOpen) return;
    const of = (t) => items.filter((f) => f.type === t).map((f) => f.obj);
    e.clipboardData.setData('text/plain', GPX.serialize({ waypoints: of('w'), routes: of('r'), tracks: of('t') }));
    e.preventDefault();
    status('Copied ' + (items.length === 1 ? '"' + (items[0].obj.name || '(unnamed)') + '"' : plural(items.length, 'item')) +
      ' to the clipboard as GPX. Ctrl+V pastes a copy.');
  });
  document.addEventListener('paste', (e) => {
    if (inTextField() || modalOpen) return;
    const text = e.clipboardData.getData('text/plain');
    if (!/<gpx[\s>]/.test(text)) return status('The clipboard does not hold GPX waypoints, routes or tracks');
    e.preventDefault();
    let d;
    try { d = GPX.parse(text); } catch (err) { return status('Could not paste: ' + err.message); }
    const n = d.waypoints.length + d.routes.length + d.tracks.length;
    if (!n) return status('Nothing to paste');
    checkpoint();
    state.waypoints.push(...d.waypoints); state.routes.push(...d.routes); state.tracks.push(...d.tracks);
    addFolders(d.folders);
    state.sel = new Set([].concat(d.waypoints.map((o) => keyOf('w', o)), d.routes.map((o) => keyOf('r', o)), d.tracks.map((o) => keyOf('t', o))));
    state.tab = d.waypoints.length ? 'w' : d.routes.length ? 'r' : 't';
    state.vertex = null;
    refresh();
    status('Pasted ' + plural(n, 'item') + ' (Ctrl+Z to undo)');
  });

  function boundsOf(items) {
    const b = L.latLngBounds([]);
    for (const f of items) {
      if (f.type === 'w') b.extend([f.obj.lat, f.obj.lon]);
      else linesOf(f).forEach((pts) => pts.forEach((p) => b.extend([p.lat, p.lon])));
    }
    return b;
  }

  function zoomTo(items) {
    const b = boundsOf(items);
    if (!b.isValid()) return;
    if (b.getNorthEast().equals(b.getSouthWest())) map.setView(b.getCenter(), Math.max(map.getZoom(), 14));
    else map.fitBounds(b, { padding: [40, 40], maxZoom: 17 });
  }

  const allItems = () => [].concat(
    state.waypoints.map((o) => ({ type: 'w', obj: o })),
    state.routes.map((o) => ({ type: 'r', obj: o })),
    state.tracks.map((o) => ({ type: 't', obj: o })));

  // ------------------------------------------------------------------ list panel

  function listInfo(type, o) {
    if (type === 'w') return o.sym || '';
    if (type === 'r') return o.points.length + ' pts · ' + nm(GPX.routeLength(o));
    if (o.polygon) return o.segments[0].length + ' pts \u00B7 ' + areaShort(GPX.ringArea(o.segments[0]));
    return GPX.trackPointCount(o).toLocaleString() + ' pts \u00B7 ' + nm(GPX.trackLength(o));
  }

  function visibleList() {
    if (state.tab === 'o') return [];
    const q = state.filter.trim().toLowerCase();
    const arr = state[TYPES[state.tab]];
    return q ? arr.filter((o) => (o.name || '').toLowerCase().includes(q)) : arr;
  }

  function renderList() {
    for (const t of 'wrt') $('#cnt-' + t).textContent = state[TYPES[t]].length.toLocaleString();
    $('#cnt-o').textContent = overlays.list().length;
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
    $('#listbar').classList.toggle('hidden', state.tab !== 'w');
    const list = $('#list');
    list.textContent = '';
    if (state.tab === 'w') return renderWaypointList(list);
    if (state.tab === 'o') return renderOverlayList(list);
    const items = visibleList();
    if (!items.length) {
      list.append(h('div', { class: 'empty' }, state.filter ? 'Nothing matches the filter.' :
        'No ' + TYPES[state.tab] + ' yet. Open or import a GPX file, or use the New menu.'));
      return;
    }
    const frag = document.createDocumentFragment();
    items.slice(0, MAX_LIST_ROWS).forEach((o) => {
      const key = keyOf(state.tab, o);
      const hex = lineHex(o);
      frag.append(h('div', { class: 'row' + (state.sel.has(key) ? ' sel' : ''), 'data-key': key },
        h('span', { class: 'lc' + (hex ? '' : ' none'), style: hex ? 'background:' + hex : '' }),
        h('span', { class: 'nm' }, o.name || '(unnamed)'),
        h('span', { class: 'info' }, listInfo(state.tab, o))));
    });
    if (items.length > MAX_LIST_ROWS) frag.append(tooManyRows(items.length));
    list.append(frag);
  }

  // ---------------------------------------------------------------- image overlays

  const selOverlay = () => overlays.list().find((o) => o.id === state.ovSel) || null;
  const ovInfo = (ov) => (ov.images === 1 && !ov.links ? '1 image' : ov.links ? plural(ov.links, 'linked file') + (ov.images ? ', ' + plural(ov.images, 'image') : '')
    : plural(ov.images, 'tile')) + (ov.missing ? ' \u00B7 ' + ov.missing + ' missing' : '');

  function renderOverlayList(list) {
    const all = overlays.list().reverse(); // the top one first, as it is drawn
    const stop = (e) => e.stopPropagation();
    list.append(h('div', { class: 'ovbar' }, h('button', { onclick: (e) => { stop(e); cmdAddOverlay(); } }, 'Add Overlay\u2026'),
      h('span', { class: 'ctx-hint' }, 'KML / KMZ images, view only')));
    if (!all.length) {
      list.append(h('div', { class: 'empty' }, 'No image overlays. Open, import or drag in a KML / KMZ file with ground overlays ' +
        '(a single image or a tiled super-overlay, such as a side-scan mosaic) to show it under your waypoints. Overlays are not saved in the GPX.'));
      return;
    }
    for (const ov of all) {
      const cb = h('input', { type: 'checkbox', title: 'Show or hide' });
      cb.checked = ov.visible;
      cb.addEventListener('click', stop);
      cb.addEventListener('change', () => { overlays.setVisible(ov, cb.checked); renderProps(); });
      const row = h('div', { class: 'row orow' + (state.ovSel === ov.id ? ' sel' : ''), 'data-ov': ov.id, title: ov.file },
        cb, h('span', { class: 'nm' }, ov.name), h('span', { class: 'info' }, ovInfo(ov)));
      row.addEventListener('click', (e) => { stop(e); state.ovSel = ov.id; renderList(); renderProps(); });
      row.addEventListener('dblclick', (e) => { stop(e); zoomToOverlay(ov); });
      row.addEventListener('contextmenu', (e) => {
        stop(e); e.preventDefault();
        state.ovSel = ov.id; renderList(); renderProps();
        showMenu('Overlay: ' + ov.name, [
          ['Zoom To', '', () => zoomToOverlay(ov)],
          [ov.visible ? 'Hide' : 'Show', '', () => { overlays.setVisible(ov, !ov.visible); refreshOverlays(); }],
          ['Remove', '', () => removeOverlay(ov), 'danger'],
        ], e.clientX, e.clientY);
      });
      list.append(row);
    }
  }

  function refreshOverlays() { renderList(); renderProps(); }

  function zoomToOverlay(ov) {
    const b = overlays.bounds(ov);
    if (b && b.isValid()) map.fitBounds(b, { padding: [20, 20] });
  }

  function removeOverlay(ov) {
    overlays.remove(ov);
    if (state.ovSel === ov.id) state.ovSel = null;
    refreshOverlays();
    status('Removed the overlay "' + ov.name + '"');
  }

  function renderOverlayProps(box) {
    const ov = selOverlay();
    if (!ov) {
      box.append(h('div', { class: 'empty' }, overlays.list().length ? 'Click an overlay to set its opacity, zoom to it or remove it. ' +
        'The checkbox shows or hides it.' : 'Image overlays show under the waypoints, routes and tracks.'));
      return;
    }
    const range = h('input', { type: 'range', min: '0', max: '100', step: '5' });
    range.value = String(Math.round(ov.opacity * 100));
    const pct = h('span', { class: 'ctx-hint' }, range.value + '%');
    range.addEventListener('input', () => { overlays.setOpacity(ov, range.value / 100); pct.textContent = range.value + '%'; });
    const all = overlays.list(), i = all.indexOf(ov);
    box.append(h('h3', {}, 'Image overlay'),
      h('div', { class: 'field' }, h('label', {}, 'Name'), h('div', { class: 'ro' }, ov.name)),
      ov.file ? h('div', { class: 'field' }, h('label', {}, 'File'), h('div', { class: 'ro path' }, ov.file)) : null,
      h('div', { class: 'field' }, h('label', {}, 'Opacity'), h('div', { class: 'opac' }, range, pct)),
      h('div', { class: 'stats' }, ovInfo(ov) + (ov.visible ? '' : ' \u00B7 hidden')),
      h('div', { class: 'btnrow' },
        h('button', { onclick: () => zoomToOverlay(ov) }, 'Zoom to'),
        h('button', { onclick: () => { overlays.setVisible(ov, !ov.visible); refreshOverlays(); } }, ov.visible ? 'Hide' : 'Show'),
        all.length > 1 ? h('button', { disabled: i === all.length - 1, title: 'Draw it over the overlay above it in the list',
          onclick: () => { overlays.move(ov, 1); refreshOverlays(); } }, 'Up') : null,
        all.length > 1 ? h('button', { disabled: i === 0, onclick: () => { overlays.move(ov, -1); refreshOverlays(); } }, 'Down') : null,
        h('button', { class: 'danger', onclick: () => removeOverlay(ov) }, 'Remove')));
  }

  /** Adds the image overlays of KML / KMZ file records; returns the overlays added. */
  function addOverlays(files, problems) {
    const added = [];
    for (const f of files) {
      if (f.error || f.format !== 'kml' || !f.source) continue;
      const open = overlays.list().find((o) => o.file && o.file.toLowerCase() === String(f.path).toLowerCase());
      if (open) { // the same file again: show the one already open
        if (!open.visible) overlays.setVisible(open, true);
        added.push(open);
        continue;
      }
      try {
        const ov = overlays.add(f);
        if (ov) added.push(ov);
      } catch (e) {
        if (problems) problems.push(f.name + ': ' + e.message);
      }
    }
    if (added.length) state.ovSel = added[added.length - 1].id;
    return added;
  }

  // Files that hold nothing but image overlays (no waypoints, routes or tracks) need not touch the document.
  function overlayOnly(files) {
    return files.length > 0 && files.every((f) => {
      if (f.error || f.format !== 'kml') return false;
      try {
        const d = Formats.readKml(f.text);
        if (d.waypoints.length || d.routes.length || d.tracks.length) return false;
        const p = Overlays.parse(f.text, '', '');
        return p.images + p.links > 0;
      } catch (e) { return false; }
    });
  }

  async function cmdAddOverlay() {
    const files = (await window.api.openDialog(true)).filter((f) => f.error || f.format === 'kml');
    if (!files.length) return;
    const problems = [];
    const added = addOverlays(files, problems);
    for (const f of files) if (f.error) problems.push(f.name + ': ' + f.error);
    for (const f of files) if (!f.error && !problems.some((p) => p.startsWith(f.name + ':')) && !added.some((o) => o.file === f.path)) problems.push(f.name + ': no image overlays in it');
    showAdded(added);
    if (problems.length) await alertBox('Some files have no overlays', problems.join('\n'));
  }

  function showAdded(added) {
    if (!added.length) return;
    state.tab = 'o';
    refresh();
    const b = added.map((o) => overlays.bounds(o)).filter(Boolean).reduce((a, x) => a.extend(x), L.latLngBounds([]));
    // after a zoom animation that is still running, which would otherwise end at its own target and undo this
    const fit = () => map.fitBounds(b, { padding: [20, 20], animate: false });
    if (b.isValid()) { if (map._animatingZoom) map.once('zoomend', fit); else fit(); }
    status('Added ' + (added.length === 1 ? 'the image overlay "' + added[0].name + '" (' + ovInfo(added[0]) + ')' : plural(added.length, 'image overlay')) +
      '. Overlays are view only and not saved in the GPX.');
  }

  const tooManyRows = (n) => h('div', { class: 'empty' }, 'Showing the first ' + MAX_LIST_ROWS.toLocaleString() + ' of ' +
    n.toLocaleString() + '. Use the filter to narrow the list.');

  // ------------------------------------------------------------------ waypoint folders and sorting

  // Folders group waypoints in the list. A waypoint is in at most one folder (waypoint.folder holds its
  // name, '' for none); state.folders keeps the folders in list order, empty ones too. Both are saved in
  // the GPX file as GPX Pro extensions, see gpx.js.
  const folderByName = (n) => state.folders.find((f) => f.name === n);
  const inFolder = (n) => state.waypoints.filter((w) => (w.folder || '') === n);
  function addFolders(names) {
    for (const n of names) if (n && !folderByName(n)) state.folders.push({ name: n, open: true });
  }
  function uniqueFolderName(base, except) {
    const taken = (n) => state.folders.some((f) => f !== except && f.name.toLowerCase() === n.toLowerCase());
    if (!taken(base)) return base;
    for (let i = 2; ; i++) if (!taken(base + ' ' + i)) return base + ' ' + i;
  }
  const FOLDER_SVG = '<svg width="15" height="13" viewBox="0 0 15 13" aria-hidden="true"><path d="M1 2.5A1.5 1.5 0 0 1 2.5 1h3l1.5 1.5h5.5A1.5 1.5 0 0 1 14 4v6.5a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 1 10.5z" fill="#d9a441" stroke="#8a6420"/></svg>';
  const folderIcon = () => { const el = h('span', { class: 'ficon' }); el.innerHTML = FOLDER_SVG; return el; };

  const SORTS = { manual: 'Manual order', name: 'Name', sym: 'Symbol', time: 'Time', ele: 'Elevation', lat: 'Latitude', lon: 'Longitude' };
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  /** The waypoints in the list's order. Manual order is the document order, which drag and drop changes. */
  function sortWaypoints(arr) {
    const { by, desc } = settings.wptSort;
    if (by === 'manual' || !SORTS[by]) return arr;
    const val = { name: (w) => w.name, sym: (w) => w.sym, time: (w) => w.time, ele: (w) => w.ele, lat: (w) => w.lat, lon: (w) => w.lon }[by];
    const missing = (v) => v === null || v === undefined || v === '' || (typeof v === 'number' && !isFinite(v));
    const byName = (a, b) => collator.compare(a.name || '', b.name || '');
    return arr.slice().sort((a, b) => {
      const x = val(a), y = val(b);
      if (missing(x) || missing(y)) return missing(x) - missing(y) || byName(a, b); // blanks last either way
      const c = typeof x === 'number' ? x - y : collator.compare(x, y);
      return (desc ? -c : c) || byName(a, b);
    });
  }

  /** Waypoints by folder as shown: [{ folder (null: not in a folder), items }], filtered and sorted. */
  function waypointGroups() {
    const q = state.filter.trim().toLowerCase();
    const of = new Map(state.folders.map((f) => [f.name, []]));
    const loose = [];
    for (const w of state.waypoints) {
      if (q && !(w.name || '').toLowerCase().includes(q)) continue;
      (of.get(w.folder) || loose).push(w);
    }
    return state.folders.filter((f) => !q || of.get(f.name).length)
      .map((f) => ({ folder: f, items: sortWaypoints(of.get(f.name)) }))
      .concat([{ folder: null, items: sortWaypoints(loose) }]);
  }

  function renderWaypointList(list) {
    $('#wptSort').value = settings.wptSort.by;
    $('#wptSortDir').textContent = settings.wptSort.desc ? '↓' : '↑';
    $('#wptSortDir').disabled = settings.wptSort.by === 'manual';
    const groups = waypointGroups();
    const shown = groups.reduce((n, g) => n + g.items.length, 0);
    if (!shown && !groups.some((g) => g.folder)) {
      list.append(h('div', { class: 'empty' }, state.filter ? 'Nothing matches the filter.' :
        'No waypoints yet. Open or import a GPX file, or use the New menu.'));
      return;
    }
    const counts = new Map();
    for (const w of state.waypoints) counts.set(w.folder || '', (counts.get(w.folder || '') || 0) + 1);
    const frag = document.createDocumentFragment();
    let rows = 0;
    for (const g of groups) {
      const f = g.folder, open = !f || f.open || !!state.filter.trim();
      if (f) {
        frag.append(h('div', { class: 'frow' + (open ? ' open' : ''), 'data-folder': f.name, title: f.name },
          h('span', { class: 'caret', title: open ? 'Collapse' : 'Expand' }, open ? '▾' : '▸'),
          folderIcon(), h('span', { class: 'nm' }, f.name),
          h('span', { class: 'info' }, (counts.get(f.name) || 0).toLocaleString())));
      }
      if (!open) continue;
      for (const w of g.items) {
        if (rows++ >= MAX_LIST_ROWS) break;
        const key = keyOf('w', w);
        frag.append(h('div', { class: 'row' + (f ? ' in' : '') + (state.sel.has(key) ? ' sel' : ''), 'data-key': key, draggable: 'true' },
          symIcon(w.sym), h('span', { class: 'nm' }, w.name || '(unnamed)'), h('span', { class: 'info' }, listInfo('w', w))));
      }
    }
    if (rows > MAX_LIST_ROWS) frag.append(tooManyRows(shown));
    if (state.folders.length) frag.append(h('div', { class: 'droptail' }, 'Drop here to take waypoints out of their folder'));
    list.append(frag);
  }

  const listRow = (sel) => [...$('#list').querySelectorAll(sel)];
  const folderRow = (n) => listRow('.frow').find((r) => r.dataset.folder === n);

  function cmdNewFolder() {
    if (state.tool !== 'select') setTool('select');
    state.tab = 'w';
    state.filter = ''; $('#filter').value = ''; // the new, empty folder must be visible to be named
    checkpoint();
    const name = uniqueFolderName('New Folder');
    state.folders.unshift({ name, open: true });
    renderList();
    editFolderName(name);
    status('Type a name for the folder and press Enter');
  }

  /** Name a folder in place: its name becomes a text box with the name selected. */
  function editFolderName(name) {
    const row = folderRow(name);
    if (!row) return;
    row.scrollIntoView({ block: 'nearest' });
    const inp = h('input', { type: 'text', class: 'fname', spellcheck: 'false' });
    inp.value = name;
    row.querySelector('.nm').replaceWith(inp);
    row.draggable = false;
    inp.focus();
    inp.select();
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      const v = inp.value.trim();
      if (save && v && v !== name) renameFolder(name, v); else renderList();
    };
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    inp.addEventListener('blur', () => finish(true));
    for (const ev of ['click', 'dblclick', 'mousedown', 'contextmenu']) inp.addEventListener(ev, (e) => e.stopPropagation());
  }

  function renameFolder(from, to) {
    const f = folderByName(from);
    if (!f) return;
    const name = uniqueFolderName(to, f);
    checkpoint();
    f.name = name;
    for (const w of state.waypoints) if (w.folder === from) w.folder = name;
    refresh();
    status('Folder renamed to "' + name + '"' + (name !== to ? ' (a folder called "' + to + '" already exists)' : ''));
  }

  async function deleteFolder(name) {
    const ws = inFolder(name);
    let dropWaypoints = false;
    if (ws.length) {
      const r = await dialog({
        title: 'Delete folder', ok: 'Delete folder',
        text: '"' + name + '" holds ' + plural(ws.length, 'waypoint') + '.',
        fields: [{ id: 'what', label: 'Its waypoints', type: 'select', value: 'keep',
          options: [['keep', 'Keep them, out of any folder'], ['delete', 'Delete them too']] }],
      });
      if (!r) return;
      dropWaypoints = r.what === 'delete';
    }
    checkpoint();
    state.folders = state.folders.filter((f) => f.name !== name);
    if (dropWaypoints) state.waypoints = state.waypoints.filter((w) => w.folder !== name);
    else ws.forEach((w) => { w.folder = ''; });
    state.sel = new Set([...state.sel].filter(find));
    refresh();
    status('Deleted folder "' + name + '"' + (ws.length ? (dropWaypoints ? ' and ' : ', keeping ') + plural(ws.length, 'waypoint') : '') + ' (Ctrl+Z to undo)');
  }

  function selectFolder(name, additive) {
    const keys = inFolder(name).map((w) => keyOf('w', w));
    if (!additive) state.sel = new Set();
    keys.forEach((k) => state.sel.add(k));
    state.vertex = null;
    state.tab = 'w';
    refresh();
    status(keys.length ? 'Selected the ' + plural(keys.length, 'waypoint') + ' in "' + name + '"' : 'Folder "' + name + '" is empty');
  }

  async function exportFolder(name) {
    const ws = sortWaypoints(inFolder(name)); // in the order the list shows them
    if (!ws.length) return status('Folder "' + name + '" is empty');
    const target = await window.api.saveDialog(name.replace(/[\\/:*?"<>|]/g, '_') + '.gpx');
    if (!target) return;
    if (await writeGpx(target, { waypoints: ws, routes: [], tracks: [], folders: [name] })) {
      status('Exported ' + plural(ws.length, 'waypoint') + ' from "' + name + '" to ' + target);
    }
  }

  /**
   * Move waypoints into a folder ('' for none), creating it if needed. at: { obj, after } puts them
   * next to that waypoint in the document order (manual drag and drop); otherwise they go after the
   * folder's last waypoint.
   */
  function moveToFolder(ws, name, at) {
    if (!at) ws = ws.filter((w) => (w.folder || '') !== name);
    if (!ws.length) return status('Already in ' + (name ? '"' + name + '"' : 'no folder'));
    checkpoint();
    if (name && !folderByName(name)) state.folders.unshift({ name, open: true });
    const moving = new Set(ws);
    ws = state.waypoints.filter((w) => moving.has(w)); // keep their order
    const rest = state.waypoints.filter((w) => !moving.has(w));
    for (const w of ws) w.folder = name;
    let i;
    if (at) i = rest.indexOf(at.obj) + (at.after ? 1 : 0);
    else { i = rest.length; for (let j = rest.length - 1; j >= 0; j--) if ((rest[j].folder || '') === name) { i = j + 1; break; } }
    rest.splice(i, 0, ...ws);
    state.waypoints = rest;
    if (name) folderByName(name).open = true;
    refresh();
    status('Moved ' + plural(ws.length, 'waypoint') + (name ? ' to "' + name + '"' : ' out of their folder') + ' (Ctrl+Z to undo)');
  }

  /** Asks for a folder. Resolves to a folder name ('' for none), { create: name }, or null. */
  function pickFolder(n) {
    return new Promise((resolve) => {
      const box = $('#modal-box');
      box.textContent = '';
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        document.removeEventListener('keydown', onKey, true);
        $('#modal').classList.add('hidden');
        modalOpen = false;
        resolve(v);
      };
      const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); } };
      const opt = (label, value, icon) => h('button', { class: 'fpick', onclick: () => finish(value) }, icon ? folderIcon() : null, h('span', {}, label));
      const nameInp = h('input', { type: 'text', placeholder: 'New folder name', spellcheck: 'false' });
      const create = () => { const v = nameInp.value.trim(); if (v) finish({ create: v }); else nameInp.focus(); };
      nameInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); create(); } });
      box.append(h('h2', {}, 'Move to folder'),
        h('p', {}, 'Move ' + plural(n, 'waypoint') + ' to:'),
        h('div', { class: 'fpicklist' }, state.folders.map((f) => opt(f.name, f.name, true)), opt('No folder', '', false)),
        h('div', { class: 'fnew' }, nameInp, h('button', { onclick: create }, 'Create folder')),
        h('div', { class: 'actions' }, h('button', { onclick: () => finish(null) }, 'Cancel')));
      document.addEventListener('keydown', onKey, true);
      modalOpen = true;
      $('#modal').classList.remove('hidden');
      (state.folders.length ? box.querySelector('.fpick') : nameInp).focus();
    });
  }

  async function cmdMoveToFolder() {
    const ws = selected('w').map((f) => f.obj);
    if (!ws.length) return status('Select the waypoints to move first');
    const r = await pickFolder(ws.length);
    if (r === null) return;
    let name = r;
    if (typeof r === 'object') { // a new folder; one of the same name is used if it exists
      const same = state.folders.find((f) => f.name.toLowerCase() === r.create.toLowerCase());
      name = same ? same.name : r.create;
    }
    moveToFolder(ws, name);
  }

  /** Asks for a symbol: one already used in the document, or any name typed. Resolves to the name or null. */
  function pickSymbol(n, current) {
    return new Promise((resolve) => {
      const box = $('#modal-box');
      box.textContent = '';
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        document.removeEventListener('keydown', onKey, true);
        $('#modal').classList.add('hidden');
        modalOpen = false;
        resolve(v);
      };
      const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); } };
      const counts = new Map();
      for (const w of state.waypoints) { const s = (w.sym || '').trim(); counts.set(s, (counts.get(s) || 0) + 1); }
      const used = [...counts.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
      const opt = (s) => h('button', { class: 'fpick', onclick: () => finish(s) }, symIcon(s), h('span', {}, s),
        h('span', { class: 'ctx-hint' }, String(counts.get(s))));
      const icon = symIcon(current);
      const inp = h('input', { type: 'text', list: 'symbols', placeholder: 'Symbol name', spellcheck: 'false' });
      inp.value = current || '';
      inp.addEventListener('input', () => setSymIcon(icon, inp.value));
      const apply = () => finish(inp.value.trim());
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); apply(); } });
      box.append(h('h2', {}, 'Change symbol'),
        h('p', {}, 'Set the symbol of ' + plural(n, 'waypoint') + (used.length ? '. Pick one used in this file, or type a name:' : '. Type a name:')),
        used.length ? h('div', { class: 'fpicklist' }, used.map(opt)) : null,
        h('div', { class: 'fnew symfield' }, icon, inp, h('button', { onclick: apply }, 'Apply')),
        h('div', { class: 'actions' }, h('button', { onclick: () => finish(null) }, 'Cancel')));
      document.addEventListener('keydown', onKey, true);
      modalOpen = true;
      $('#modal').classList.remove('hidden');
      inp.focus();
      inp.select();
    });
  }

  async function cmdChangeSymbol() {
    const ws = selected('w').map((f) => f.obj);
    if (!ws.length) return status('Select the waypoints first');
    const same = ws.every((w) => (w.sym || '') === (ws[0].sym || ''));
    const sym = await pickSymbol(ws.length, same ? ws[0].sym : '');
    if (sym === null) return;
    checkpoint();
    for (const w of ws) w.sym = sym;
    refresh();
    status('Set the symbol of ' + plural(ws.length, 'waypoint') + ' to ' + (sym ? '"' + sym + '"' : 'none') + ' (Ctrl+Z to undo)');
  }

  function pickColor(n, current) {
    return new Promise((resolve) => {
      const box = $('#modal-box');
      box.textContent = '';
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        document.removeEventListener('keydown', onKey, true);
        $('#modal').classList.add('hidden');
        modalOpen = false;
        resolve(v);
      };
      const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); } };
      box.append(h('h2', {}, 'Change colour'),
        h('p', {}, 'Set the line colour of ' + n + '. These are the colours Garmin chartplotters and BaseCamp show:'),
        colorSwatches(current, finish),
        h('div', { class: 'actions' }, h('button', { onclick: () => finish(null) }, 'Cancel')));
      document.addEventListener('keydown', onKey, true);
      modalOpen = true;
      $('#modal').classList.remove('hidden');
    });
  }

  async function cmdChangeColor() {
    const items = [...selected('t'), ...selected('r')];
    if (!items.length) return status('Select the tracks or routes first');
    const nt = items.filter((f) => f.type === 't').length, nr = items.length - nt;
    const what = [nt ? plural(nt, 'track') : '', nr ? plural(nr, 'route') : ''].filter(Boolean).join(' and ');
    const first = GPX.lineColor(items[0].obj);
    const same = items.every((f) => GPX.lineColor(f.obj) === first);
    const c = await pickColor(what, same ? first : null);
    if (c === null) return;
    checkpoint();
    for (const f of items) GPX.setLineColor(f.obj, c, f.type === 'r' ? 'Route' : 'Track');
    refresh();
    status('Set the colour of ' + what + ' to ' + (c ? c.replace(/([a-z])([A-Z])/g, '$1 $2') : 'the default') + ' (Ctrl+Z to undo)');
  }

  // Drag and drop in the waypoint list: drag a waypoint (or the selection it belongs to) onto a folder to
  // move it there, onto the space at the bottom to take it out of its folder, or between waypoints to
  // reorder them (in manual order; sorted, a drop on a waypoint moves into that waypoint's folder).
  const DRAG_TYPE = 'application/x-gpxpro-waypoints';
  let dragWpts = null, dragRefresh = false;

  function dropTarget(e) {
    const fr = e.target.closest('.frow');
    if (fr) return { folder: fr.dataset.folder, el: fr };
    const row = e.target.closest('.row[data-key]');
    if (row) {
      const w = find(row.dataset.key).obj, folder = w.folder || '';
      if (settings.wptSort.by !== 'manual') return { folder, el: folder ? folderRow(folder) : $('#list .droptail') };
      const r = row.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
      return { folder, el: row, at: { obj: w, after }, side: after ? 'after' : 'before' };
    }
    return { folder: '', el: $('#list .droptail') };
  }
  function clearDropMarks() {
    listRow('.drop-into, .drop-before, .drop-after').forEach((el) => el.classList.remove('drop-into', 'drop-before', 'drop-after'));
  }
  function endDrag() {
    clearDropMarks();
    $('#list').classList.remove('dragging');
    dragWpts = null;
    if (dragRefresh) { dragRefresh = false; refresh(); }
  }

  $('#list').addEventListener('dragstart', (e) => {
    const row = e.target.closest && e.target.closest('.row[data-key^="w:"]');
    if (!row) return;
    const key = row.dataset.key;
    if (!state.sel.has(key)) {
      // select just this one; the list is redrawn once the drag ends, so the dragged row stays put
      state.sel = new Set([key]); state.anchor = key; state.vertex = null;
      listRow('.row.sel').forEach((r) => r.classList.remove('sel'));
      row.classList.add('sel');
      dragRefresh = true;
    }
    dragWpts = selected('w').map((f) => f.obj);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(DRAG_TYPE, String(dragWpts.length));
    if (dragWpts.length > 1) {
      const ghost = h('div', { class: 'dragghost' }, plural(dragWpts.length, 'waypoint'));
      document.body.append(ghost);
      e.dataTransfer.setDragImage(ghost, -12, -8);
      setTimeout(() => ghost.remove());
    }
    $('#list').classList.add('dragging');
  });
  $('#list').addEventListener('dragover', (e) => {
    if (!dragWpts) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    const t = dropTarget(e);
    clearDropMarks();
    if (t.el) t.el.classList.add(t.side ? 'drop-' + t.side : 'drop-into');
  });
  $('#list').addEventListener('drop', (e) => {
    if (!dragWpts) return;
    e.preventDefault();
    e.stopPropagation();
    const ws = dragWpts, t = dropTarget(e);
    dragRefresh = false;
    endDrag(); // the source row may be redrawn away, and dragend is not seen then
    if (t.at && ws.includes(t.at.obj)) return refresh(); // dropped onto itself
    moveToFolder(ws, t.folder, t.at);
  });
  $('#list').addEventListener('dragend', endDrag);

  function onListClick(e) {
    const fr = e.target.closest('.frow');
    if (fr) {
      const f = folderByName(fr.dataset.folder);
      if (!f) return;
      if (e.target.closest('.caret')) { f.open = !f.open; renderList(); return; }
      return selectFolder(f.name, addKey(e) || e.shiftKey);
    }
    const row = e.target.closest('.row');
    if (!row) return;
    const key = row.dataset.key;
    if (e.shiftKey && state.anchor && state.anchor[0] === state.tab) {
      const keys = listRow('.row[data-key]').map((r) => r.dataset.key); // in the order shown
      const a = keys.indexOf(state.anchor), b = keys.indexOf(key);
      if (a >= 0 && b >= 0) {
        if (!addKey(e)) state.sel.clear();
        const step = a <= b ? 1 : -1;
        for (let i = a; i !== b + step; i += step) state.sel.add(keys[i]);
        state.vertex = null;
        refresh();
        return;
      }
    }
    select(key, addKey(e));
    const f = find(key);
    if (f && state.sel.has(key) && !addKey(e)) {
      const b = boundsOf([f]);
      if (!map.getBounds().intersects(b)) zoomTo([f]);
    }
  }

  // ------------------------------------------------------------------ properties panel

  function field(label, value, onChange, o = {}) {
    const inp = o.area ? h('textarea', { rows: 2 }) : h('input', { type: 'text', list: o.list });
    inp.value = value === null || value === undefined ? '' : value;
    if (o.readonly) inp.readOnly = true;
    else inp.addEventListener('change', () => onChange(inp.value, inp));
    return h('div', { class: 'field' }, h('label', {}, label), inp);
  }

  /** Apply a property edit without rebuilding the panel (keeps keyboard focus). */
  function edit(fn) {
    checkpoint();
    fn();
    renderMap();
    renderList();
  }

  const textField = (label, obj, prop, o) => field(label, obj[prop], (v) => edit(() => { obj[prop] = v.trim(); }), o);

  // The waypoint Symbol field, with the symbol's icon beside it (previewed while typing).
  function symField(o) {
    const f = textField('Symbol', o, 'sym', { list: 'symbols' });
    const inp = f.querySelector('input'), icon = symIcon(o.sym);
    const wrap = h('div', { class: 'symfield' });
    inp.replaceWith(wrap);
    wrap.append(icon, inp);
    inp.addEventListener('input', () => setSymIcon(icon, inp.value));
    inp.addEventListener('change', () => setSymIcon(icon, o.sym)); // after the edit, with this document's icons
    return f;
  }

  // A row of Garmin's line colours; the first swatch puts the line back to GPX Pro's default colour.
  function colorSwatches(current, onPick) {
    const names = ['', ...Object.keys(GPX.LINE_COLORS)];
    return h('div', { class: 'swatches' }, names.map((n) => h('button', {
      class: 'swatch' + (n ? '' : ' none') + (n === current ? ' on' : ''),
      style: n ? 'background:' + GPX.LINE_COLORS[n] : '',
      title: n ? n.replace(/([a-z])([A-Z])/g, '$1 $2') : 'Default colour', 'data-color': n,
      onclick: () => onPick(n),
    })));
  }

  function colorField(o, kind) {
    const cur = GPX.lineColor(o);
    const known = !cur || GPX.LINE_COLORS[cur];
    return h('div', { class: 'field' }, h('label', {}, 'Colour'),
      h('div', {}, colorSwatches(known ? cur : null, (n) => {
        edit(() => GPX.setLineColor(o, n, kind));
        renderProps();
      }), known ? null : h('div', { class: 'hint' }, 'Colour from another program: ' + cur)));
  }

  function folderField(o) {
    const sel = h('select', {}, h('option', { value: '' }, '(none)'), state.folders.map((f) => h('option', { value: f.name }, f.name)));
    sel.value = o.folder || '';
    sel.addEventListener('change', () => moveToFolder([o], sel.value));
    return h('div', { class: 'field' }, h('label', {}, 'Folder'), sel);
  }

  function coordField(label, obj, isLat, after) {
    const prop = isLat ? 'lat' : 'lon';
    const fmt = () => (isLat ? fmtLat(obj.lat) : fmtLon(obj.lon));
    return field(label, fmt(), (v, inp) => {
      const x = GPX.parseCoord(v, isLat);
      if (isNaN(x)) { inp.classList.add('bad'); status('Could not read that ' + (isLat ? 'latitude' : 'longitude')); return; }
      inp.classList.remove('bad');
      edit(() => { obj[prop] = x; });
      inp.value = fmt();
      if (after) after();
    });
  }

  function eleField(obj) {
    return field('Elev (m)', obj.ele === null || obj.ele === undefined ? '' : obj.ele, (v, inp) => {
      const x = v.trim() === '' ? null : Number(v);
      if (x !== null && !isFinite(x)) { inp.classList.add('bad'); return; }
      inp.classList.remove('bad');
      edit(() => { obj.ele = x; });
    });
  }

  const btn = (label, cmd, cls) => h('button', { class: cls || '', onclick: () => run(cmd) }, label);

  function renderProps() {
    const panel = $('#props');
    panel.textContent = '';
    // like panel.append, but skips null / false (DOM append would show them as the text "null")
    const box = { append: (...kids) => panel.append(...kids.flat().filter((c) => c !== null && c !== undefined && c !== false)) };
    if (state.tab === 'o') return renderOverlayProps(box);
    const f = single();
    if (!f) {
      if (state.sel.size > 1) {
        const n = { w: 0, r: 0, t: 0 };
        for (const k of state.sel) n[k[0]]++;
        box.append(h('h3', {}, state.sel.size + ' items selected'),
          h('div', { class: 'stats' }, plural(n.w, 'waypoint') + ', ' + plural(n.r, 'route') + ', ' + plural(n.t, 'track')),
          h('div', { class: 'btnrow' },
            btn('Zoom to', 'zoomsel'), btn('Export…', 'export'),
            n.t || n.r ? btn('Colour…', 'change-color') : null,
            n.t ? btn('Tracks → Routes…', 'trk2rte') : null,
            n.r ? btn('Routes → Tracks', 'rte2trk') : null,
            n.w > 1 ? btn('Waypoints → Route', 'wpt2rte') : null,
            btn('Delete', 'delete', 'danger')));
      } else {
        box.append(h('div', { class: 'empty' },
          keyText('Click an item on the map or in the list to edit it. Ctrl-click or Shift-click selects several.')));
      }
      return;
    }
    const o = f.obj;

    if (f.type === 'w') {
      box.append(h('h3', {}, 'Waypoint'),
        textField('Name', o, 'name'),
        coordField('Latitude', o, true), coordField('Longitude', o, false),
        symField(o), // the most used fields first, so a short panel still shows them
        folderField(o),
        eleField(o),
        textField('Comment', o, 'cmt'),
        textField('Description', o, 'desc', { area: true }),
        textField('Type', o, 'type'),
        o.time ? field('Time', o.time, null, { readonly: true }) : null,
        h('div', { class: 'btnrow' }, btn('Zoom to', 'zoomsel'), btn('Delete', 'delete', 'danger')));
      return;
    }

    const isRoute = f.type === 'r';
    const isPoly = !!o.polygon;
    const lines = linesOf(f);
    box.append(h('h3', {}, isRoute ? 'Route' : isPoly ? 'Polygon' : 'Track'),
      textField('Name', o, 'name'),
      colorField(o, isRoute ? 'Route' : 'Track'),
      textField('Description', o, 'desc', { area: true }));

    if (isRoute) {
      box.append(h('div', { class: 'stats' }, plural(o.points.length, 'route point') + ' · ' + nm(GPX.routeLength(o))));
      box.append(h('div', { class: 'btnrow' },
        btn('Zoom to', 'zoomsel'), btn('Reverse', 'reverse'), btn('→ Track', 'rte2trk'),
        btn('→ Waypoints', 'rte2wpt'), btn('Rename points…', 'renumber'), btn('Delete', 'delete', 'danger')));
    } else if (isPoly) {
      const ring = o.segments[0];
      box.append(h('div', { class: 'stats' },
        h('div', {}, 'Area: ' + areaText(GPX.ringArea(ring))),
        h('div', {}, 'Perimeter: ' + lengthText(GPX.ringPerimeter(ring)) + ' \u00B7 ' + plural(ring.length, 'point'))));
      box.append(h('div', { class: 'btnrow' },
        btn('Zoom to', 'zoomsel'), btn('Outline → Route…', 'trk2rte'), btn('Delete', 'delete', 'danger')));
    } else {
      const flat = [].concat(...o.segments);
      const t0 = (flat.find((p) => p.time) || {}).time;
      const t1 = ([...flat].reverse().find((p) => p.time) || {}).time;
      box.append(h('div', { class: 'stats' },
        plural(o.segments.length, 'segment') + ' · ' + plural(flat.length, 'point') + ' · ' + nm(GPX.trackLength(o)),
        t0 ? h('div', {}, t0 + (t1 && t1 !== t0 ? '  to  ' + t1 : '')) : null));
      box.append(h('div', { class: 'btnrow' },
        btn('Zoom to', 'zoomsel'), btn('Reverse', 'reverse'), btn('→ Route…', 'trk2rte'), btn('Simplify…', 'simplify'),
        o.segments.length > 1 ? btn('Join segments', 'join') : null, btn('Delete', 'delete', 'danger')));
    }

    // Editor for the selected point
    const v = state.vertex;
    const vp = v && lines[v.si] && lines[v.si][v.i];
    if (vp) {
      const again = () => { renderProps(); };
      box.append(h('h3', {}, (isRoute ? 'Route point ' : isPoly ? 'Polygon point ' : 'Track point ') + (v.i + 1) + (lines.length > 1 ? ' (segment ' + (v.si + 1) + ')' : '')),
        isRoute ? textField('Name', vp, 'name') : null,
        coordField('Latitude', vp, true, again), coordField('Longitude', vp, false, again),
        isRoute ? textField('Symbol', vp, 'sym', { list: 'symbols' }) : null,
        isRoute ? textField('Comment', vp, 'cmt') : null,
        !isRoute && vp.time ? field('Time', vp.time, null, { readonly: true }) : null,
        h('div', { class: 'btnrow' }, h('button', { class: 'danger', onclick: () => deleteVertex(f, v.si, v.i) }, 'Delete point')));
    } else {
      box.append(h('div', { class: 'stats' },
        'Drag the square handles to move points, drag a round handle to insert one, right-click a handle to delete it.'));
    }

    if (isRoute) {
      const rows = o.points.slice(0, 1000).map((p, i) => {
        const prev = o.points[i - 1];
        const nameInp = h('input', { type: 'text' });
        nameInp.value = p.name || '';
        nameInp.addEventListener('change', () => edit(() => { p.name = nameInp.value.trim(); }));
        return h('tr', {
          class: v && v.i === i ? 'sel' : '',
          onclick: (e) => {
            if (e.target === nameInp) return;
            state.vertex = { si: 0, i };
            if (!map.getBounds().contains([p.lat, p.lon])) map.panTo([p.lat, p.lon]);
            renderProps();
            buildHandles();
          },
        },
          h('td', { class: 'num' }, i + 1),
          h('td', {}, nameInp),
          h('td', { class: 'num' }, prev ? (GPX.distance(prev, p) / NM).toFixed(2) : ''),
          h('td', { class: 'num' }, prev ? Math.round(GPX.bearing(prev, p)).toString().padStart(3, '0') + '°' : ''));
      });
      box.append(h('table', { class: 'pts' },
        h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Route point'), h('th', {}, 'Leg nm'), h('th', {}, 'Brg T'))),
        h('tbody', {}, rows)));
      if (o.points.length > 1000) box.append(h('div', { class: 'stats' }, 'Table shows the first 1,000 points.'));
    }
  }

  function refresh() {
    renderMap();
    renderList();
    renderProps();
    updateMeasure();
  }

  // ------------------------------------------------------------------ tools: create waypoints, routes, tracks

  let draw = null; // { type: 'r'|'t'|'l'|'p', pts, cursor, line, rubber }
  const DRAW_TOOLS = { route: 'r', track: 't', line: 'l', polygon: 'p' };
  const DRAW_LABEL = { r: 'route', t: 'track', l: 'line', p: 'polygon' };

  function setTool(tool) {
    if (draw) cancelDraw();
    if (grid) gridCancel();
    state.tool = tool;
    document.querySelectorAll('#toolbar [data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
    $('#map').classList.toggle('drawing', tool !== 'select');
    if (tool === 'select') map.doubleClickZoom.enable(); else map.doubleClickZoom.disable();
    if (tool !== 'select') setBoxMode(false); // Box Select belongs to the Select tool
    const dt = DRAW_TOOLS[tool];
    if (dt) {
      const color = COLORS[dt === 'l' ? 't' : dt];
      draw = {
        type: dt, pts: [], cursor: null,
        line: (dt === 'p'
          ? L.polygon([], { color, weight: 3, fillColor: color, fillOpacity: 0.2, interactive: false })
          : L.polyline([], { color, weight: 3, interactive: false })).addTo(drawLayer),
        rubber: L.polyline([], { color: '#fff', weight: 1.5, dashArray: '5,5', interactive: false }).addTo(drawLayer),
      };
      status('Click to add ' + DRAW_LABEL[dt] + ' points. Double-click or Enter to finish, Backspace removes the last point, Esc cancels.');
    } else if (tool === 'waypoint') {
      status('Click the map to add waypoints. Esc returns to Select.');
    } else if (tool === 'grid') {
      status('Click the map to set the base point of the survey grid. Esc returns to Select.');
    } else {
      status('Ready');
    }
    buildHandles();
    updateMeasure();
  }

  function cancelDraw() {
    drawLayer.clearLayers();
    draw = null;
    updateMeasure();
  }

  function drawStatus() {
    const size = draw.type === 'p' && draw.pts.length >= 3 ? areaShort(GPX.ringArea(draw.pts)) : nm(GPX.lineLength(draw.pts));
    status(plural(draw.pts.length, 'point') + ' · ' + size + ' - double-click or Enter to finish, Backspace removes last, Esc cancels');
  }

  function drawSync() {
    draw.line.setLatLngs(draw.pts.map((p) => [p.lat, p.lon]));
    drawStatus();
    updateMeasure();
  }

  function drawAdd(ll) {
    const last = draw.pts[draw.pts.length - 1];
    if (last && last.lat === ll.lat && last.lon === ll.lng) return;
    draw.pts.push({ lat: ll.lat, lon: ll.lng });
    drawSync();
  }

  function drawUndoPoint() {
    if (!draw || !draw.pts.length) return;
    draw.pts.pop();
    draw.rubber.setLatLngs([]);
    draw.cursor = null;
    drawSync();
  }

  function finishDraw() {
    if (!draw) return;
    const pts = draw.pts;
    // A double-click produces two clicks a pixel or two apart: drop the echo.
    if (pts.length >= 2) {
      const a = map.latLngToContainerPoint([pts[pts.length - 1].lat, pts[pts.length - 1].lon]);
      const b = map.latLngToContainerPoint([pts[pts.length - 2].lat, pts[pts.length - 2].lon]);
      if (a.distanceTo(b) < 5) pts.pop();
    }
    const type = draw.type;
    const need = type === 'p' ? 3 : 2;
    if (pts.length < need) {
      setTool('select');
      return status('Cancelled - a ' + DRAW_LABEL[type] + ' needs at least ' + (need === 3 ? 'three' : 'two') + ' points.');
    }
    checkpoint();
    const blank = (p) => ({ lat: p.lat, lon: p.lon, ele: null, time: '', name: '', cmt: '', desc: '', sym: '', type: '', ext: '' });
    const meta = (name, kind) => ({ id: GPX.uid(), name, cmt: '', desc: '', type: kind || '', number: '', ext: '' });
    let obj, size = nm(GPX.lineLength(pts));
    if (type === 'r') {
      const n = nextName(state.routes, 'Route');
      obj = Object.assign(meta('Route ' + n), { points: pts.map((p) => Object.assign(blank(p), { sym: 'Waypoint' })) });
      GPX.numberRoutePoints(obj, 'R' + n + '-');
      state.routes.push(obj);
    } else if (type === 'p') {
      obj = Object.assign(meta('Polygon ' + nextName(state.tracks, 'Polygon'), 'Polygon'), { polygon: true, segments: [pts.map(blank)] });
      state.tracks.push(obj);
      size = areaShort(GPX.ringArea(pts));
    } else {
      const base = type === 'l' ? 'Line' : 'Track';
      obj = Object.assign(meta(base + ' ' + nextName(state.tracks, base), type === 'l' ? 'Measure' : ''), { segments: [pts.map(blank)] });
      state.tracks.push(obj);
    }
    const kind = type === 'r' ? 'r' : 't';
    state.sel = new Set([keyOf(kind, obj)]);
    state.tab = kind;
    state.vertex = null;
    setTool('select');
    refresh();
    status('Created ' + obj.name + ' (' + plural(pts.length, 'point') + ', ' + size + ')');
  }

  // ------------------------------------------------------------------ live measurements

  const fmtN = (v, d) => v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const ACRE = 4046.8564224;
  const lengthText = (m) => fmtN(m / NM, 3) + ' nm · ' + fmtN(m, 1) + ' m · ' + fmtN(m / 0.3048, 0) + ' ft';
  const areaText = (a) => fmtN(a / ACRE, 3) + ' acres · ' + fmtN(a, 1) + ' m² · ' + fmtN(a / 0.09290304, 0) + ' ft² · ' +
    fmtN(a / 10000, 4) + ' ha · ' + fmtN(a / (NM * NM), 4) + ' sq nm';
  const areaShort = (a) => (a >= ACRE / 10 ? fmtN(a / ACRE, 2) + ' ac' : fmtN(a, 0) + ' m²');
  const legText = (a, b) => lengthText(GPX.distance(a, b)) + ' @ ' + Math.round(GPX.bearing(a, b)).toString().padStart(3, '0') + '°T';

  /** Rows for the measurement panel: what is being drawn, or the one selected route / track / polygon. */
  function measureRows() {
    if (draw) {
      if (!draw.pts.length) return null;
      const pts = draw.cursor ? draw.pts.concat([draw.cursor]) : draw.pts;
      const rows = [];
      if (draw.type === 'p') {
        rows.push(['Area', pts.length >= 3 ? areaText(GPX.ringArea(pts)) : 'add a third point']);
        rows.push(['Perimeter', lengthText(GPX.ringPerimeter(pts))]);
      } else {
        rows.push(['Length', lengthText(GPX.lineLength(pts))]);
      }
      if (pts.length >= 2) rows.push(['This leg', legText(pts[pts.length - 2], pts[pts.length - 1])]);
      return { title: 'New ' + DRAW_LABEL[draw.type] + ' · ' + plural(draw.pts.length, 'point'), rows };
    }
    const f = single();
    if (!f || f.type === 'w') return null;
    const o = f.obj, rows = [];
    if (o.polygon) {
      const ring = o.segments[0];
      rows.push(['Area', areaText(GPX.ringArea(ring))], ['Perimeter', lengthText(GPX.ringPerimeter(ring))]);
    } else {
      rows.push(['Length', lengthText(f.type === 'r' ? GPX.routeLength(o) : GPX.trackLength(o))]);
    }
    const v = state.vertex, pts = linesOf(f)[v ? v.si : 0];
    if (v && pts && pts[v.i]) {
      const prev = pts[v.i - 1] || (o.polygon ? pts[pts.length - 1] : null);
      const next = pts[v.i + 1] || (o.polygon ? pts[0] : null);
      if (prev && prev !== pts[v.i]) rows.push(['Leg in', legText(prev, pts[v.i])]);
      if (next && next !== pts[v.i]) rows.push(['Leg out', legText(pts[v.i], next)]);
    }
    return { title: (o.name || '(unnamed)') + ' · ' + plural(linesOf(f).reduce((n, l) => n + l.length, 0), 'point'), rows };
  }

  function renderMeasure() {
    const box = $('#measure');
    const m = measureRows();
    box.classList.toggle('hidden', !m);
    if (!m) return;
    box.textContent = '';
    box.append(h('div', { class: 'mtitle' }, m.title),
      h('table', {}, m.rows.map(([k, val]) => h('tr', {}, h('th', {}, k), h('td', {}, val)))));
  }

  // Called on every mouse move and handle drag; redraws at most once per frame.
  let measureQueued = false;
  function updateMeasure() {
    if (measureQueued) return;
    measureQueued = true;
    requestAnimationFrame(() => { measureQueued = false; renderMeasure(); });
  }

  function addWaypoint(lat, lon, name) {
    checkpoint();
    const w = { id: GPX.uid(), lat, lon, ele: null, time: new Date().toISOString(),
      name: name || 'WPT' + String(nextName(state.waypoints, 'WPT')).padStart(3, '0'),
      cmt: '', desc: '', sym: 'Waypoint', type: '', ext: '', folder: '' };
    state.waypoints.push(w);
    state.sel = new Set([keyOf('w', w)]);
    state.tab = 'w';
    state.vertex = null;
    refresh();
    return w;
  }

  // ------------------------------------------------------------------ box select and panning
  // A left-drag pans the map, as usual. Box Select (a toolbar button that stays down until clicked again)
  // turns a left-drag into a box that selects the waypoints inside it (Ctrl/Shift adds to the selection).
  // While it is on, the map still pans with a right- or middle-button drag, or a left-drag with Space held.
  const mapEl = $('#map');
  let boxMode = false, spaceDown = false, boxDrag = null, panDrag = null, eatClick = false, eatMenu = false;

  function setBoxMode(on) {
    on = !!on;
    if (on && state.tool !== 'select') setTool('select');
    if (on === boxMode) return;
    boxMode = on;
    $('#boxBtn').classList.toggle('active', on);
    mapEl.classList.toggle('boxmode', on);
    if (on) map.dragging.disable(); else map.dragging.enable();
    status(on ? 'Box Select: drag a box around waypoints to select them (Ctrl/Shift adds). Click Box Select again to pan with the mouse.'
      : 'Box Select off: drag to pan the map');
  }
  const onMapSurface = (t) => mapEl.contains(t) &&
    !t.closest('.leaflet-marker-pane, .leaflet-tooltip-pane, .leaflet-popup-pane, .leaflet-control-container');

  window.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || inTextField() || modalOpen) return;
    if (!spaceDown) { spaceDown = true; mapEl.classList.add('panready'); }
    if (mapEl.matches(':hover')) e.preventDefault(); // no button "click" by Space while panning
  });
  window.addEventListener('keyup', (e) => { if (e.code === 'Space') { spaceDown = false; mapEl.classList.remove('panready'); } });
  window.addEventListener('blur', () => { spaceDown = false; mapEl.classList.remove('panready'); });

  mapEl.addEventListener('mousedown', (e) => {
    if (boxDrag || panDrag || !onMapSurface(e.target)) return;
    const pan = e.button === 1 || e.button === 2 || (e.button === 0 && spaceDown);
    if (pan) {
      if (e.button === 0 && !boxMode) return; // Leaflet's own drag does it
      panDrag = { x: e.clientX, y: e.clientY, moved: false, button: e.button };
      if (e.button !== 2) e.preventDefault(); // middle: no autoscroll; left: no text selection
      e.stopPropagation();
      return;
    }
    if (e.button !== 0 || !boxMode || state.tool !== 'select') return;
    const p = map.mouseEventToContainerPoint(e);
    boxDrag = { start: p, end: p, el: null, add: addKey(e) || e.shiftKey };
    e.preventDefault(); // no text selection while dragging
  }, true);

  window.addEventListener('mousemove', (e) => {
    if (panDrag) {
      const dx = e.clientX - panDrag.x, dy = e.clientY - panDrag.y;
      if (!panDrag.moved) {
        if (Math.abs(dx) + Math.abs(dy) < 4) return;
        panDrag.moved = true;
        map._stop(); map.fire('movestart');
        mapEl.classList.add('panning');
        closeCtxMenu();
      }
      panDrag.x = e.clientX; panDrag.y = e.clientY;
      map._rawPanBy(L.point(-dx, -dy)); // as Leaflet's own drag does: tiles follow on 'move', the rest on 'moveend'
      map.fire('move');
      return;
    }
    if (!boxDrag) return;
    boxDrag.end = map.mouseEventToContainerPoint(e);
    const a = boxDrag.start, b = boxDrag.end;
    if (!boxDrag.el) {
      if (a.distanceTo(b) < 4) return; // still a click
      boxDrag.el = h('div', { class: 'selbox' });
      mapEl.append(boxDrag.el);
      closeCtxMenu();
    }
    Object.assign(boxDrag.el.style, { left: Math.min(a.x, b.x) + 'px', top: Math.min(a.y, b.y) + 'px',
      width: Math.abs(a.x - b.x) + 'px', height: Math.abs(a.y - b.y) + 'px' });
  });

  window.addEventListener('mouseup', (e) => {
    if (panDrag && e.button === panDrag.button) {
      if (panDrag.moved) {
        mapEl.classList.remove('panning');
        map.fire('moveend');
        if (panDrag.button === 2) eatMenu = true; else eatClick = true;
        setTimeout(() => { eatClick = eatMenu = false; }, 0);
      }
      panDrag = null;
      return;
    }
    if (!boxDrag || e.button !== 0) return;
    const bd = boxDrag;
    boxDrag = null;
    if (!bd.el) return; // a plain click; the map's click handler deals with it
    bd.el.remove();
    eatClick = true; // the click that ends the drag must not clear the selection
    setTimeout(() => { eatClick = false; }, 0);
    boxSelect(L.bounds(bd.start, bd.end), bd.add);
  });
  window.addEventListener('click', (e) => { if (eatClick) { eatClick = false; e.stopPropagation(); e.preventDefault(); } }, true);
  window.addEventListener('contextmenu', (e) => { if (eatMenu) { eatMenu = false; e.stopPropagation(); e.preventDefault(); } }, true);
  window.addEventListener('keydown', (e) => { // Esc drops a box in progress
    if (e.key !== 'Escape' || !boxDrag) return;
    if (boxDrag.el) boxDrag.el.remove();
    boxDrag = null;
    e.stopPropagation();
  }, true);

  /** Selects the waypoints drawn inside a box of container pixels. */
  function boxSelect(box, add) {
    const keys = state.waypoints.filter((w) => box.contains(map.latLngToContainerPoint([w.lat, w.lon]))).map((w) => keyOf('w', w));
    if (!keys.length && !add) { clearSelection(); return status('No waypoints in the box'); }
    state.sel = add ? new Set([...state.sel, ...keys]) : new Set(keys);
    if (keys.length) { state.anchor = keys[keys.length - 1]; state.tab = 'w'; }
    state.vertex = null;
    for (const k of keys) { const fo = folderByName(find(k).obj.folder); if (fo) fo.open = true; }
    refresh();
    const row = $('#list .row.sel');
    if (row) row.scrollIntoView({ block: 'nearest' });
    const nw = selected('w').length;
    status('Selected ' + plural(nw, 'waypoint') + (add ? ' (added ' + keys.length + ')' : '') +
      (nw > 1 ? '. Right-click one for Change Symbol, Move to Folder and more.' : ''));
  }

  // right-click just beside a waypoint dot opens its menu too
  map.on('contextmenu', (e) => {
    if (state.tool !== 'select' || !e.containerPoint) return;
    const w = snapWaypoint(e.containerPoint);
    if (w) openCtxMenu(keyOf('w', w), e.originalEvent.clientX, e.originalEvent.clientY);
  });
  map.on('movestart zoomstart', closeCtxMenu);

  map.on('click', (e) => {
    const ll = e.latlng.wrap();
    if (state.tool === 'select') {
      // a click that just misses a waypoint dot still picks it, so small dots are easy to hit
      const w = e.containerPoint && snapWaypoint(e.containerPoint);
      if (w) select(keyOf('w', w), addKey(e.originalEvent) || e.originalEvent.shiftKey);
      else if (!addKey(e.originalEvent)) clearSelection();
      return;
    }
    if (state.tool === 'waypoint') { const w = addWaypoint(ll.lat, ll.lng); status('Added ' + w.name); return; }
    if (state.tool === 'grid') { if (!grid && !gridBusy) gridStart(ll); return; }
    if (draw) {
      const snap = snapWaypoint(e.containerPoint);
      drawAdd(snap ? { lat: snap.lat, lng: snap.lon } : ll);
      if (snap) status($('#st-msg').textContent.replace(/ - .*/, '') + ' - snapped to ' + (snap.name || 'waypoint'));
    }
  });
  map.on('dblclick', () => { if (draw) finishDraw(); });
  map.on('mousemove', (e) => {
    const ll = e.latlng.wrap();
    $('#st-pos').textContent = fmtLat(ll.lat) + '   ' + fmtLon(ll.lng);
    if (draw && draw.pts.length) {
      const last = draw.pts[draw.pts.length - 1], first = draw.pts[0];
      draw.cursor = { lat: ll.lat, lon: ll.lng };
      const band = [[last.lat, last.lon], [ll.lat, ll.lng]];
      if (draw.type === 'p' && draw.pts.length >= 2) band.push([first.lat, first.lon]); // closing edge
      draw.rubber.setLatLngs(band);
      updateMeasure();
    }
  });
  map.on('mouseout', () => { if (draw && draw.cursor) { draw.cursor = null; draw.rubber.setLatLngs([]); updateMeasure(); } });
  map.on('moveend', () => {
    const c = map.getCenter();
    settings.view = { lat: c.lat, lon: c.lng, zoom: map.getZoom() };
    saveSettings();
    if (dragging) return;
    renderLabels();
    buildHandles();
  });

  // ------------------------------------------------------------------ survey grid tool (grid of points)

  const UNITS = { m: { f: 1, label: 'metres' }, ft: { f: 0.3048, label: 'feet' }, nm: { f: NM, label: 'nautical miles' } };
  const MAX_GRID_POINTS = 10000;
  const gridLayer = L.layerGroup().addTo(map);
  let grid = null;      // { base, cfg, name, geo, dots, outline, baseM, rotM }
  let gridBusy = false; // the settings dialog is open

  const normHeading = (h) => Math.round((((h % 360) + 360) % 360) * 100) / 100;
  const gridOpts = (cfg) => ({ spacing: cfg.spacing * UNITS[cfg.units].f, cols: cfg.cols, rows: cfg.rows, heading: cfg.heading, anchor: cfg.anchor });

  /** Ask for spacing and size in points. Returns { name, cfg } or null. Values are kept for next time. */
  async function gridDialog(name, cfg) {
    for (;;) {
      const r = await dialog({
        title: 'Survey grid',
        text: 'Makes a grid of points. "Up" runs along the heading and "across" runs to the right of it. ' +
          'You can rotate and move the grid on the map before creating it.',
        ok: 'Draw grid',
        fields: [
          { id: 'name', label: 'Name', type: 'text', value: name },
          { id: 'spacing', label: 'Point spacing', type: 'number', value: cfg.spacing, min: 0, step: 'any' },
          { id: 'units', label: 'Spacing units', type: 'select', value: cfg.units, options: Object.entries(UNITS).map(([k, u]) => [k, u.label]) },
          { id: 'cols', label: 'Width (points across)', type: 'number', value: cfg.cols, min: 1, step: 1 },
          { id: 'rows', label: 'Height (points up)', type: 'number', value: cfg.rows, min: 1, step: 1 },
          { id: 'heading', label: 'Heading (°T)', type: 'number', value: cfg.heading, step: 'any' },
          { id: 'anchor', label: 'Base point is the', type: 'select', value: cfg.anchor,
            options: [['corner', 'First corner point'], ['center', 'Centre of the grid']] },
          { id: 'sym', label: 'Point symbol', type: 'text', value: cfg.sym, list: 'symbols' },
        ],
      });
      if (!r) return null;
      const next = { units: r.units, spacing: r.spacing, cols: Math.floor(r.cols), rows: Math.floor(r.rows),
        heading: normHeading(r.heading || 0), anchor: r.anchor, sym: r.sym.trim() };
      let problem = '';
      if (!(next.spacing > 0)) problem = 'Point spacing must be greater than zero.';
      else if (!(next.cols >= 1) || !(next.rows >= 1)) problem = 'Width and height must each be at least 1 point.';
      else if (next.cols * next.rows > MAX_GRID_POINTS) {
        problem = 'That is ' + (next.cols * next.rows).toLocaleString() + ' points. The limit is ' + MAX_GRID_POINTS.toLocaleString() + '.';
      }
      if (!problem) return { name: r.name.trim() || name, cfg: next };
      await alertBox('Check the grid settings', problem);
      name = r.name; cfg = Object.assign({}, cfg, next);
    }
  }

  function gridBuildLayers() {
    gridLayer.clearLayers();
    grid.outline = L.polyline([], { color: '#35e0ff', weight: 1, dashArray: '4,4', interactive: false }).addTo(gridLayer);
    grid.dots = [];
    const n = grid.cfg.cols * grid.cfg.rows;
    for (let i = 0; i < n; i++) {
      grid.dots.push(L.circleMarker([0, 0], { renderer: canvas, radius: 3.5, color: '#06222a', weight: 1, fillColor: '#35e0ff', fillOpacity: 1, interactive: false }).addTo(gridLayer));
    }
    grid.baseM = handle(grid.base.lat, grid.base.lon, 'wh', 15, 1100).addTo(gridLayer);
    grid.baseM.bindTooltip('Base point - drag to move the grid', { className: 'wl' });
    grid.baseM.on('drag', () => { const p = grid.baseM.getLatLng().wrap(); grid.base = { lat: p.lat, lon: p.lng }; gridRender(grid.baseM); });
    grid.baseM.on('dragend', () => gridRender());

    grid.rotM = handle(grid.base.lat, grid.base.lon, 'rh', 15, 1100).addTo(gridLayer);
    grid.rotM.bindTooltip('Drag to rotate the grid', { className: 'wl' });
    grid.rotM.on('drag', () => {
      const p = grid.rotM.getLatLng();
      grid.cfg.heading = normHeading(GPX.bearing(grid.base, { lat: p.lat, lon: p.lng }));
      gridRender(grid.rotM);
    });
    grid.rotM.on('dragend', () => gridRender());
  }

  async function gridStart(ll) {
    gridBusy = true;
    const pin = L.circleMarker([ll.lat, ll.lng], { radius: 6, color: '#111', weight: 2, fillColor: COLORS.sel, fillOpacity: 1, interactive: false }).addTo(gridLayer);
    const r = await gridDialog('Grid ' + gridNumber(), settings.grid);
    gridBusy = false;
    gridLayer.removeLayer(pin);
    if (!r || state.tool !== 'grid') return status('Click the map to set the base point of the survey grid. Esc returns to Select.');
    grid = { base: { lat: ll.lat, lon: ll.lng }, cfg: r.cfg, name: r.name };
    gridBuildLayers();
    $('#gridbar').classList.remove('hidden');
    gridRender();
    const b = L.latLngBounds(grid.geo.points.map((p) => [p.lat, p.lon])).extend([grid.geo.handle.lat, grid.geo.handle.lon]);
    if (!map.getBounds().contains(b)) map.fitBounds(b, { padding: [90, 90] });
    status('Rotate with the buttons, the [ and ] keys, or by dragging the blue dot. Drag the yellow dot to move. Enter creates the points, Esc cancels.');
  }

  // "Grid 3" if waypoints named GRID1-... and GRID2-... already exist
  function gridNumber() {
    let max = 0;
    for (const w of state.waypoints) { const m = /^GRID(\d+)-/.exec(w.name || ''); if (m) max = Math.max(max, +m[1]); }
    return max + 1;
  }

  /** Redraw the preview. `held` is a handle being dragged, which must not be repositioned. */
  function gridRender(held) {
    const g = grid.geo = GPX.pointGrid(grid.base, gridOpts(grid.cfg));
    g.points.forEach((p, i) => grid.dots[i].setLatLng([p.lat, p.lon]));
    grid.outline.setLatLngs(g.corners.concat([g.corners[0]]).map((p) => [p.lat, p.lon]));
    if (held !== grid.baseM) grid.baseM.setLatLng([grid.base.lat, grid.base.lon]);
    if (held !== grid.rotM) grid.rotM.setLatLng([g.handle.lat, g.handle.lon]);
    const c = grid.cfg;
    const span = (n) => +((n - 1) * c.spacing).toFixed(3);
    $('#grid-info').textContent = grid.name + ': ' + c.cols + ' across × ' + c.rows + ' up = ' + plural(g.points.length, 'point') +
      ' · spacing ' + c.spacing + ' ' + c.units + ' · covers ' + span(c.cols) + ' × ' + span(c.rows) + ' ' + c.units;
    if (document.activeElement !== $('#grid-heading')) $('#grid-heading').value = c.heading;
    settings.grid = Object.assign({}, c);
    saveSettings();
  }

  function gridRotate(delta) {
    if (!grid) return;
    grid.cfg.heading = normHeading(grid.cfg.heading + delta);
    gridRender();
  }

  async function gridEdit() {
    if (!grid || gridBusy) return;
    gridBusy = true;
    const r = await gridDialog(grid.name, grid.cfg);
    gridBusy = false;
    if (!r || !grid) return;
    grid.cfg = r.cfg; grid.name = r.name;
    gridBuildLayers();
    gridRender();
  }

  function gridCancel() {
    gridLayer.clearLayers();
    $('#gridbar').classList.add('hidden');
    grid = null;
  }

  // Row letters A..Z, AA.. (rows run up the heading); column numbers run across.
  function rowLetters(i) {
    let s = '';
    for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
    return s;
  }

  function gridCommit() {
    if (!grid) return;
    const { geo, name, cfg } = grid;
    const short = name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'GRID';
    const w = Math.max(2, String(cfg.cols).length);
    const desc = name + ': spacing ' + cfg.spacing + ' ' + cfg.units + ', heading ' + cfg.heading + '°T';
    checkpoint();
    const made = geo.points.map((p) => ({
      id: GPX.uid(), lat: p.lat, lon: p.lon, ele: null, time: '',
      name: short + '-' + rowLetters(p.row) + String(p.col + 1).padStart(w, '0'),
      cmt: '', desc, sym: cfg.sym || 'Waypoint', type: 'Survey grid', ext: '',
    }));
    state.waypoints.push(...made);
    setTool('select'); // also removes the preview
    selectNew('w', made);
    status('Created ' + plural(made.length, 'grid point') + ' (' + made[0].name + ' to ' + made[made.length - 1].name +
      '). Use New > Route (F3) to trace them - clicks snap to the points.');
  }

  /** Nearest waypoint within a few pixels of a click, for tracing routes and tracks over points. */
  function snapWaypoint(containerPoint) {
    let best = null, bestD = 10;
    const b = map.getBounds();
    for (const w of state.waypoints) {
      if (!b.contains([w.lat, w.lon])) continue;
      const d = map.latLngToContainerPoint([w.lat, w.lon]).distanceTo(containerPoint);
      if (d < bestD) { bestD = d; best = w; }
    }
    return best;
  }

  // ------------------------------------------------------------------ files: open, import, save, export

  const isEmptyDoc = () => !state.waypoints.length && !state.routes.length && !state.tracks.length;

  /** GPX directly; the other formats are decoded by formats.js and passed through GPX so the items are alike. */
  function readAny(f) {
    if (!f.format || f.format === 'gpx') return GPX.parse(f.text);
    const d = Formats.read(f);
    const g = GPX.parse(GPX.serialize(d));
    g.skipped += d.skipped;
    return g;
  }
  const isGpxPath = (p) => /\.gpx$/i.test(p || '');

  async function loadFiles(files, replace) {
    if (!files.length) return;
    const add = { waypoints: [], routes: [], tracks: [], folders: [] };
    const problems = [];
    let skipped = 0;
    for (const f of files) {
      if (f.error) { problems.push(f.name + ': ' + f.error); continue; }
      try {
        const d = readAny(f);
        add.waypoints.push(...d.waypoints);
        add.routes.push(...d.routes);
        add.tracks.push(...d.tracks);
        add.folders.push(...d.folders);
        skipped += d.skipped;
      } catch (e) {
        problems.push(f.name + ': ' + e.message);
      }
    }
    const ovAdded = addOverlays(files, problems);
    const loaded = files.length - problems.length;
    const vectors = add.waypoints.length + add.routes.length + add.tracks.length;
    if (ovAdded.length && !vectors) { // only image overlays: the document stays as it is
      showAdded(ovAdded);
    } else if (loaded) {
      if (replace) {
        state.waypoints = add.waypoints; state.routes = add.routes; state.tracks = add.tracks;
        state.folders = [];
        addFolders(add.folders);
        // Save writes GPX, so a document opened from another format is saved as a new .gpx file
        state.file = isGpxPath(files[0].path) ? files[0].path : null;
        state.saveName = isGpxPath(files[0].path) ? '' : files[0].name.replace(/\.[^.]*$/, '').replace(/\.gpx$/i, '') + '.gpx'; // "x.gpx.adm" saves as x.gpx
        undoStack.length = 0; redoStack.length = 0;
        setDirty(false);
      } else {
        checkpoint();
        state.waypoints.push(...add.waypoints); state.routes.push(...add.routes); state.tracks.push(...add.tracks);
        addFolders(add.folders); // folders of the same name are merged
      }
      state.sel.clear();
      state.vertex = null;
      state.tab = add.waypoints.length ? 'w' : add.routes.length ? 'r' : add.tracks.length ? 't' : state.tab;
      refresh();
      zoomTo([].concat(
        add.waypoints.map((o) => ({ type: 'w', obj: o })),
        add.routes.map((o) => ({ type: 'r', obj: o })),
        add.tracks.map((o) => ({ type: 't', obj: o }))));
      status((replace ? 'Opened ' : 'Imported ') + plural(add.waypoints.length, 'waypoint') + ', ' +
        plural(add.routes.length, 'route') + ', ' + plural(add.tracks.length, 'track') +
        (loaded > 1 ? ' from ' + loaded + ' files' : ' from ' + files.find((f) => !f.error).name) +
        (skipped ? ' (' + plural(skipped, 'point') + ' with invalid coordinates skipped)' : '') +
        (ovAdded.length ? ', and ' + plural(ovAdded.length, 'image overlay') + ' (Overlays tab)' : ''));
    }
    if (problems.length) await alertBox('Some files could not be read', problems.join('\n'));
  }

  // Files from the command line, a second launch, or drag and drop.
  function receiveFiles(files) {
    if (!files.length) return;
    return loadFiles(files, isEmptyDoc() && !state.dirty && files.length === 1);
  }

  async function confirmDiscard() {
    return !state.dirty || confirmBox('Unsaved changes', 'The current document has unsaved changes. Discard them?', 'Discard');
  }

  async function cmdNew() {
    if (!(await confirmDiscard())) return;
    state.waypoints = []; state.routes = []; state.tracks = []; state.folders = [];
    state.sel.clear(); state.vertex = null; state.file = null; state.saveName = '';
    undoStack.length = 0; redoStack.length = 0;
    setDirty(false);
    refresh();
    status('New document');
  }

  async function cmdOpen() {
    const files = await window.api.openDialog(false);
    if (!files.length) return;
    if (overlayOnly(files)) return loadFiles(files, false); // adds the overlay, keeps the document
    if (!(await confirmDiscard())) return;
    await loadFiles(files, true);
  }

  async function cmdImport() {
    await loadFiles(await window.api.openDialog(true), false);
  }

  async function writeGpx(filePath, data) {
    const r = await window.api.writeFile(filePath, GPX.serialize(data, { creator: 'GPX Pro' }));
    if (!r.ok) await alertBox('Could not save', r.error);
    return r.ok;
  }

  async function cmdSave(saveAs) {
    let target = state.file;
    if (!target || saveAs) {
      target = await window.api.saveDialog(state.file || state.saveName || 'untitled.gpx', 'gpx');
      if (!target) return;
    }
    if (await writeGpx(target, { waypoints: state.waypoints, routes: state.routes, tracks: state.tracks, folders: state.folders.map((f) => f.name) })) {
      state.file = target;
      state.saveName = '';
      setDirty(false);
      status('Saved ' + target);
    }
  }

  async function cmdExport() {
    if (isEmptyDoc()) return status('Nothing to export yet');
    const nSel = state.sel.size;
    const r = await dialog({
      title: 'Export',
      text: 'Writes the items to a new file. The open document is not changed.',
      ok: 'Export…',
      fields: [
        { id: 'format', label: 'Format', type: 'select', value: settings.exportFormat || 'gpx',
          options: [['gpx', 'GPX 1.1 (.gpx)'], ['kml', 'Google Earth KML (.kml)'], ['kmz', 'Google Earth KMZ (.kmz)']] },
        { id: 'scope', label: 'Export', type: 'select', value: nSel ? 'sel' : 'all',
          options: [['all', 'Everything'], ['sel', 'Selected items only (' + nSel + ')']] },
        { id: 'w', label: 'Include waypoints', type: 'check', value: true },
        { id: 'r', label: 'Include routes', type: 'check', value: true },
        { id: 't', label: 'Include tracks', type: 'check', value: true },
      ],
    });
    if (!r) return;
    const pick = (t) => (!r[t] ? [] : state[TYPES[t]].filter((o) => r.scope === 'all' || state.sel.has(keyOf(t, o))));
    const data = { waypoints: pick('w'), routes: pick('r'), tracks: pick('t') };
    const total = data.waypoints.length + data.routes.length + data.tracks.length;
    if (!total) return alertBox('Nothing to export', 'No items match those choices.');
    settings.exportFormat = r.format;
    saveSettings();
    let base = 'export';
    if (total === 1) base = ((data.waypoints[0] || data.routes[0] || data.tracks[0]).name || 'export').replace(/[\\/:*?"<>|]/g, '_');
    const target = await window.api.saveDialog(base + '.' + r.format, r.format);
    if (!target) return;
    let ok;
    if (r.format === 'gpx') ok = await writeGpx(target, data);
    else {
      data.folders = state.folders.map((f) => f.name);
      const res = await window.api.writeFile(target, Formats.writeKml(data, { name: base }), r.format);
      if (!res.ok) await alertBox('Could not export', res.error);
      ok = res.ok;
    }
    if (ok) {
      status('Exported ' + plural(data.waypoints.length, 'waypoint') + ', ' + plural(data.routes.length, 'route') + ', ' +
        plural(data.tracks.length, 'track') + ' to ' + target);
    }
  }

  // ------------------------------------------------------------------ edit and convert commands

  function cmdDelete() {
    const f = single();
    if (f && f.type !== 'w' && state.vertex) return deleteVertex(f, state.vertex.si, state.vertex.i);
    if (!state.sel.size) return status('Nothing selected');
    checkpoint();
    const n = state.sel.size;
    for (const t of 'wrt') state[TYPES[t]] = state[TYPES[t]].filter((o) => !state.sel.has(keyOf(t, o)));
    state.sel.clear();
    state.vertex = null;
    refresh();
    status('Deleted ' + plural(n, 'item') + ' (Ctrl+Z to undo)');
  }

  function selectNew(type, objs) {
    state.sel = new Set(objs.map((o) => keyOf(type, o)));
    state.tab = type;
    state.vertex = null;
    refresh();
  }

  async function cmdTrackToRoute() {
    const tracks = selected('t');
    if (!tracks.length) return status('Select one or more tracks first');
    const biggest = Math.max(...tracks.map((f) => GPX.trackPointCount(f.obj)));
    const r = await dialog({
      title: 'Convert track to route',
      text: tracks.length === 1
        ? '"' + (tracks[0].obj.name || '(unnamed)') + '" has ' + plural(biggest, 'point') + '.'
        : tracks.length + ' tracks selected; the largest has ' + plural(biggest, 'point') + '.',
      ok: 'Convert',
      fields: [
        { id: 'max', label: 'Max route points', type: 'number', value: 250, min: 0, step: 1 },
        { id: 'tol', label: 'Simplify tolerance (m)', type: 'number', value: 0, min: 0, step: 1 },
        { id: 'prefix', label: 'Point name prefix', type: 'text', value: '' },
        { id: 'sym', label: 'Point symbol', type: 'text', value: 'Waypoint', list: 'symbols' },
        { id: 'keep', label: 'Keep the original track', type: 'check', value: true },
      ],
    });
    if (!r) return;
    checkpoint();
    // a polygon becomes a route around its outline, returning to the start
    const closed = (t) => (t.polygon ? Object.assign({}, t, { segments: [t.segments[0].concat([t.segments[0][0]])] }) : t);
    const made = tracks.map((f) => GPX.trackToRoute(closed(f.obj), {
      maxPoints: Math.max(0, Math.floor(r.max || 0)), toleranceM: Math.max(0, r.tol || 0),
      prefix: r.prefix.trim() ? r.prefix.trim() : undefined, sym: r.sym.trim(),
    }));
    state.routes.push(...made);
    if (!r.keep) state.tracks = state.tracks.filter((t) => !tracks.some((f) => f.obj === t));
    selectNew('r', made);
    status('Created ' + plural(made.length, 'route') + ' with ' +
      plural(made.reduce((n, x) => n + x.points.length, 0), 'route point') + (r.keep ? '. Original tracks kept.' : '.'));
  }

  function cmdRouteToTrack() {
    const routes = selected('r');
    if (!routes.length) return status('Select one or more routes first');
    checkpoint();
    const made = routes.map((f) => GPX.routeToTrack(f.obj));
    state.tracks.push(...made);
    selectNew('t', made);
    status('Created ' + plural(made.length, 'track') + '. Original routes kept.');
  }

  function cmdWaypointsToRoute() {
    const w = selected('w');
    if (w.length < 2) return status('Select two or more waypoints first (the route follows the order you selected them)');
    checkpoint();
    const route = GPX.waypointsToRoute(w.map((f) => f.obj), 'Route ' + nextName(state.routes, 'Route'));
    state.routes.push(route);
    selectNew('r', [route]);
    status('Created ' + route.name + ' through ' + w.length + ' waypoints');
  }

  function cmdRouteToWaypoints() {
    const routes = selected('r');
    if (!routes.length) return status('Select one or more routes first');
    checkpoint();
    const made = [].concat(...routes.map((f) => GPX.routeToWaypoints(f.obj)));
    state.waypoints.push(...made);
    selectNew('w', made);
    status('Created ' + plural(made.length, 'waypoint'));
  }

  function cmdReverse() {
    const items = selected().filter((f) => f.type !== 'w');
    if (!items.length) return status('Select a route or track first');
    checkpoint();
    for (const f of items) {
      if (f.type === 'r') f.obj.points.reverse();
      else {
        f.obj.segments.reverse().forEach((s) => s.reverse());
        f.obj.segments.forEach((s) => s.forEach((p) => { p.time = ''; })); // times would run backwards
      }
    }
    state.vertex = null;
    refresh();
    status('Reversed ' + plural(items.length, 'item'));
  }

  async function cmdSimplify() {
    const tracks = selected('t');
    if (!tracks.length) return status('Select one or more tracks first');
    const r = await dialog({
      title: 'Simplify track',
      text: 'Removes points that lie within the tolerance of a straight line between their neighbours.',
      ok: 'Simplify',
      fields: [{ id: 'tol', label: 'Tolerance (m)', type: 'number', value: 5, min: 0, step: 1 }],
    });
    if (!r || !(r.tol > 0)) return;
    checkpoint();
    let before = 0, after = 0;
    for (const f of tracks) {
      before += GPX.trackPointCount(f.obj);
      f.obj.segments = f.obj.segments.map((s) => GPX.simplify(s, r.tol, 0));
      after += GPX.trackPointCount(f.obj);
    }
    state.vertex = null;
    refresh();
    status('Simplified: ' + before.toLocaleString() + ' → ' + after.toLocaleString() + ' points');
  }

  function cmdJoin() {
    const tracks = selected('t').filter((f) => f.obj.segments.length > 1);
    if (!tracks.length) return status('Select a track with more than one segment first');
    checkpoint();
    for (const f of tracks) f.obj.segments = [[].concat(...f.obj.segments)];
    state.vertex = null;
    refresh();
    status('Joined segments of ' + plural(tracks.length, 'track'));
  }

  async function cmdRenumber() {
    const routes = selected('r');
    if (!routes.length) return status('Select a route first');
    const r = await dialog({
      title: 'Rename route points',
      text: 'Names every point in order: PREFIX001, PREFIX002 … Leave the prefix blank to build it from each route name.',
      ok: 'Rename',
      fields: [{ id: 'prefix', label: 'Prefix', type: 'text', value: routes.length === 1 ? GPX.defaultPrefix(routes[0].obj.name) : '' }],
    });
    if (!r) return;
    checkpoint();
    for (const f of routes) GPX.numberRoutePoints(f.obj, r.prefix.trim() || GPX.defaultPrefix(f.obj.name));
    refresh();
    status('Route points renamed');
  }

  async function cmdWaypointFromCoords() {
    const c = map.getCenter().wrap();
    for (;;) {
      const r = await dialog({
        title: 'New waypoint from coordinates',
        text: 'Any common format works: 30 23.610 N, N30° 23\' 36.6", -87.2169 …',
        ok: 'Add',
        fields: [
          { id: 'name', label: 'Name', type: 'text', value: '' },
          { id: 'lat', label: 'Latitude', type: 'text', value: fmtLat(c.lat) },
          { id: 'lon', label: 'Longitude', type: 'text', value: fmtLon(c.lng) },
        ],
      });
      if (!r) return;
      const lat = GPX.parseCoord(r.lat, true), lon = GPX.parseCoord(r.lon, false);
      if (isNaN(lat) || isNaN(lon)) { await alertBox('Could not read those coordinates', 'Check the latitude and longitude and try again.'); continue; }
      const w = addWaypoint(lat, lon, r.name.trim());
      zoomTo([{ type: 'w', obj: w }]);
      return status('Added ' + w.name);
    }
  }

  async function cmdAddLayer() {
    const r = await dialog({
      title: 'Custom map layer',
      text: 'XYZ tiles use a URL like https://example.com/tiles/{z}/{x}/{y}.png. For WMS give the service URL and layer names.\n' +
        'Reusing an existing custom name replaces that layer; a blank URL removes it.',
      ok: 'Save',
      fields: [
        { id: 'name', label: 'Name', type: 'text', value: '' },
        { id: 'kind', label: 'Type', type: 'select', value: 'xyz', options: [['xyz', 'XYZ tiles'], ['wms', 'WMS']] },
        { id: 'url', label: 'URL', type: 'text', value: '' },
        { id: 'layers', label: 'WMS layers', type: 'text', value: '' },
      ],
    });
    if (!r || !r.name.trim()) return;
    const name = r.name.trim();
    settings.customLayers = settings.customLayers.filter((l) => l.name !== name);
    if (r.url.trim()) {
      const def = { id: 'custom-' + Date.now(), name, kind: r.kind, url: r.url.trim(), layers: r.layers.trim() };
      settings.customLayers.push(def);
      settings.basemap = def.id;
    }
    fillBasemapSelect();
    applyBasemap();
    fillBasemapSelect();
  }

  function cmdHelp() {
    return alertBox('Quick help', [
      'FILES  Open replaces the document; Import merges more files into it. Besides GPX, both read Google Earth KML / KMZ, Garmin chartplotter ADM, Lowrance / Simrad USR and Humminbird HWR / HT files (waypoints, routes and tracks; depths are kept). You can also drag files onto the window. Save always writes GPX: a document opened from another format is saved as a new .gpx file. Export writes everything or just the selection as GPX, KML or KMZ, and lets you choose waypoints, routes and/or tracks.',
      'OVERLAYS  A KML / KMZ file with image overlays (a single image such as a side-scan picture, or a tiled super-overlay mosaic from Global Mapper, SonarTRX, DeepView and others) is shown under your waypoints and listed on the Overlays tab. Only the tiles the view needs are read, so large mosaics open at once. Use the checkbox to show or hide one, click it to set its opacity, change the order or remove it, and double-click it to zoom to it. Overlays are view only: they are not part of the document and are not saved in the GPX. A KML / KMZ with only overlays does not replace the open document.',
      keyText('CREATE  New menu: Waypoint (F2): click the map. Route (F3) / Track (F4): click each point, double-click or Enter to finish. Waypoint from Coordinates types one in; Waypoint Folder (Ctrl+Shift+N) adds a folder. Esc or F1 returns to Select. (File > New starts a new document.)'),
      'MEASURE  Measure Line and Measure Area: click the points, double-click or Enter to finish. The panel at the bottom of the map shows length, or area and perimeter, live while you draw and while you drag handles afterwards. Lines are saved as tracks and polygons as closed tracks, so they are listed under Tracks and go into GPX files like everything else.',
      'SURVEY GRID  Tools > Survey Grid (F5): click the base point, enter the point spacing and the width and height in points, then rotate the preview with the buttons, the [ and ] keys (Shift for 0.1°) or by dragging the blue dot. Drag the yellow dot to move it. Create points adds them as waypoints. Then use New > Route (F3) and click the points in order; clicks snap to them.',
      keyText('EDIT  Click an item on the map, its name label or its row in the list to select it, then edit its fields in the left panel. A click just beside a waypoint dot also picks it. To select many waypoints at once click Box Select (F8) on the toolbar and drag a box around them (hold Ctrl or Shift to add to the selection); the button stays down until you click it again, and while it is down the map pans with a right- or middle-button drag, or a drag with Space held. Right-click an item on the map or in the list for Copy, Edit, Zoom To, Move to Folder, Change Symbol (several waypoints), Change Colour (tracks and routes), Track → Route / Route → Track and Delete; Edit (or Enter) jumps to the properties panel. Copy puts the item on the clipboard as GPX; Ctrl+V on the map pastes a copy, also GPX copied from another program. Waypoints cannot be dragged on the map; move one by typing new coordinates in its Latitude and Longitude fields. For routes and tracks drag a square handle to move a point, drag a round handle to insert one, right-click a handle to delete it.'),
      keyText('LABELS  View menu: turn waypoint, route and track name labels on or off separately (Ctrl+1, Ctrl+2, Ctrl+3). Ctrl+L or the Labels box in the toolbar switches them all. Labels are placed around their points so that they never overlap; where points are crowded only some are labelled, and more appear as you zoom in. Selected items are always labelled first.'),
      'SYMBOLS  Each waypoint symbol name in the document gets its own colour and shape, on the map, in the list and beside the Symbol field, so waypoints with the same symbol look alike. The icon does not picture what the symbol means; the same name always gets the same icon. Waypoints with no symbol, or the symbol Waypoint, are red dots. The symbol text in the file is not changed.',
      keyText('FOLDERS  New Folder (above the waypoint list, or Ctrl+Shift+N) adds a folder and lets you type its name. Drag waypoints onto a folder to move them in, or to the space at the bottom of the list to take them out; Ctrl/Shift-click first to drag several. Or right-click the selection > Move to Folder (Ctrl+M) to pick a folder or make a new one. Click a folder to select its waypoints, click its arrow to open or close it, double-click to rename. Right-click a folder to export just its waypoints, rename or delete it. Folders are saved in the GPX file; other programs ignore them.'),
      'SORT  The Sort list orders waypoints by name, symbol, time, elevation, latitude or longitude, and the arrow button reverses it. In Manual order you can drag waypoints up and down to reorder them; that order is the order in the saved file.',
      keyText('SELECT  Ctrl-click adds to the selection; Shift-click in the list selects a range. Del deletes. Ctrl+Z / Ctrl+Y undo and redo.'),
      'CONVERT  Convert menu, or right-click a track or route. Track → Route writes a navigable route: every route point gets a unique name and a symbol, and long tracks can be thinned to a maximum point count. Route → Track does the reverse.',
    ].join('\n\n'));
  }

  const COMMANDS = {
    new: cmdNew, open: cmdOpen, import: cmdImport, save: () => cmdSave(false), saveas: () => cmdSave(true), export: cmdExport,
    undo, redo, delete: cmdDelete, 'new-folder': cmdNewFolder, 'move-to-folder': cmdMoveToFolder, 'change-symbol': cmdChangeSymbol, 'change-color': cmdChangeColor,
    selectall: () => { state.sel = new Set(visibleList().map((o) => keyOf(state.tab, o))); state.vertex = null; refresh(); },
    'tool-select': () => setTool('select'), 'tool-box': () => setBoxMode(!boxMode), 'tool-waypoint': () => setTool('waypoint'),
    'tool-route': () => setTool('route'), 'tool-track': () => setTool('track'), 'tool-grid': () => setTool('grid'),
    'tool-line': () => setTool('line'), 'tool-polygon': () => setTool('polygon'),
    'wpt-coords': cmdWaypointFromCoords,
    trk2rte: cmdTrackToRoute, rte2trk: cmdRouteToTrack, wpt2rte: cmdWaypointsToRoute, rte2wpt: cmdRouteToWaypoints,
    reverse: cmdReverse, simplify: cmdSimplify, join: cmdJoin, renumber: cmdRenumber,
    zoomall: () => zoomTo(allItems()), zoomsel: () => zoomTo(selected()),
    addlayer: cmdAddLayer, help: cmdHelp,
    'labels-w': () => toggleLabels('w'), 'labels-r': () => toggleLabels('r'), 'labels-t': () => toggleLabels('t'), 'labels-all': toggleAllLabels,
  };

  function run(name) {
    if (modalOpen) return;
    const inField = /^(INPUT|TEXTAREA)$/.test((document.activeElement || {}).tagName || '');
    if (inField && (name === 'undo' || name === 'redo')) return document.execCommand(name);
    const fn = COMMANDS[name];
    if (fn) Promise.resolve(fn()).catch((e) => { console.error(e); status('Error: ' + e.message); });
  }

  // ------------------------------------------------------------------ wiring

  $('#toolbar').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-cmd]');
    if (b) run(b.dataset.cmd);
  });
  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (b) { state.tab = b.dataset.tab; renderList(); }
  });
  $('#list').addEventListener('click', onListClick);
  $('#list').addEventListener('dblclick', (e) => {
    const fr = e.target.closest('.frow');
    if (fr) { if (!e.target.closest('.caret')) editFolderName(fr.dataset.folder); return; }
    const row = e.target.closest('.row');
    if (row) zoomTo([find(row.dataset.key)].filter(Boolean));
  });
  $('#list').addEventListener('contextmenu', (e) => {
    const fr = e.target.closest('.frow'), row = e.target.closest('.row[data-key]');
    if (!fr && !row) return;
    e.preventDefault();
    if (fr) openFolderMenu(fr.dataset.folder, e.clientX, e.clientY);
    else openCtxMenu(row.dataset.key, e.clientX, e.clientY);
  });
  $('#newFolder').addEventListener('click', cmdNewFolder);

  // The divider between the list and the properties panel: drag it (or use the arrow keys on it) to give
  // the list more or less room; the height is remembered. Double-click returns to the default split.
  const LIST_MIN = 90, PROPS_MIN = 70; // LIST_MIN matches #list's min-height
  function setListHeight(px, save) {
    const side = $('#sidebar'), list = $('#list');
    if (px === null) {
      side.classList.remove('sized');
      list.style.height = '';
    } else {
      const top = list.getBoundingClientRect().top - side.getBoundingClientRect().top;
      const max = side.clientHeight - top - $('#splitter').offsetHeight - PROPS_MIN;
      px = Math.round(Math.max(LIST_MIN, Math.min(px, max)));
      side.classList.add('sized');
      list.style.height = px + 'px';
    }
    if (save) { settings.listHeight = px; saveSettings(); }
  }
  $('#splitter').addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const sp = e.currentTarget, y0 = e.clientY, h0 = $('#list').getBoundingClientRect().height;
    try { sp.setPointerCapture(e.pointerId); } catch (err) { /* the window listeners below do the work */ }
    sp.classList.add('dragging');
    document.body.classList.add('resizing');
    const move = (ev) => setListHeight(h0 + ev.clientY - y0, false);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      sp.classList.remove('dragging');
      document.body.classList.remove('resizing');
      setListHeight($('#list').getBoundingClientRect().height, true);
      map.invalidateSize();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
  $('#splitter').addEventListener('dblclick', () => setListHeight(null, true));
  $('#splitter').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    e.stopPropagation();
    setListHeight($('#list').getBoundingClientRect().height + (e.key === 'ArrowDown' ? 1 : -1) * (e.shiftKey ? 100 : 20), true);
  });
  if (typeof settings.listHeight === 'number') requestAnimationFrame(() => setListHeight(settings.listHeight, false));
  window.addEventListener('resize', () => { if (typeof settings.listHeight === 'number') setListHeight(settings.listHeight, false); }); // clamped to fit
  $('#wptSort').append(...Object.entries(SORTS).map(([v, l]) => h('option', { value: v }, l)));
  $('#wptSort').addEventListener('change', (e) => { settings.wptSort.by = e.target.value; saveSettings(); renderList(); });
  $('#wptSortDir').addEventListener('click', () => { settings.wptSort.desc = !settings.wptSort.desc; saveSettings(); renderList(); });
  $('#filter').addEventListener('input', (e) => { state.filter = e.target.value; renderList(); });

  $('#basemap').addEventListener('change', (e) => { settings.basemap = e.target.value; applyBasemap(); });
  $('#labelsOn').addEventListener('change', (e) => setLabels({ w: e.target.checked, r: e.target.checked, t: e.target.checked }));
  $('#coordFmt').addEventListener('change', (e) => { settings.coordFmt = e.target.value; saveSettings(); renderProps(); });

  document.addEventListener('keydown', (e) => {
    if (modalOpen) return;
    const inField = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
    if (e.key === 'Escape') {
      if (inField) return e.target.blur();
      if (state.tool !== 'select') setTool('select'); else clearSelection();
      return;
    }
    if (inField) return;
    if (e.key === 'Delete') { e.preventDefault(); run('delete'); }
    else if (e.key === 'Enter' && draw) { e.preventDefault(); finishDraw(); }
    else if (e.key === 'Enter' && grid) { e.preventDefault(); gridCommit(); }
    else if (e.key === 'Enter' && state.tool === 'select' && state.sel.size && e.target.tagName !== 'BUTTON') { e.preventDefault(); focusProps(); }
    else if (grid && (e.code === 'BracketLeft' || e.code === 'BracketRight')) {
      e.preventDefault();
      gridRotate((e.code === 'BracketLeft' ? -1 : 1) * (e.shiftKey ? 0.1 : 1));
    }
    else if (e.key === 'Backspace' && draw) { e.preventDefault(); drawUndoPoint(); }
    else if (e.key === 'Backspace' && isMac && state.sel.size) { e.preventDefault(); run('delete'); }
  });

  const SUPPORTED = /\.(gpx|kml|kmz|adm|usr|hwr|ht)$/i;
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', async (e) => {
    e.preventDefault();
    if (dragWpts) return endDrag(); // a waypoint dragged out of the list
    const paths = [...e.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter((p) => SUPPORTED.test(p));
    if (!paths.length) return status('Drop GPX, KML, KMZ, ADM, USR, HWR or HT files to import them');
    receiveFiles(await window.api.readFiles(paths));
  });

  $('#gridbar').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.rot) gridRotate(+b.dataset.rot);
    else if (b.id === 'grid-settings') gridEdit();
    else if (b.id === 'grid-cancel') setTool('select');
    else if (b.id === 'grid-create') gridCommit();
  });
  $('#grid-heading').addEventListener('change', (e) => {
    if (!grid || !isFinite(+e.target.value)) return;
    grid.cfg.heading = normHeading(+e.target.value);
    e.target.blur();
    gridRender();
  });

  window.api.onMenu(run);
  window.api.onOpenFiles(receiveFiles);

  // ------------------------------------------------------------------ start

  $('#symbols').append(...SYMBOLS.map((s) => h('option', { value: s })));
  $('#coordFmt').value = settings.coordFmt;
  fillBasemapSelect();
  applyBasemap();
  setLabels({});
  setTool('select');
  refresh();
  setDirty(false);
  window.api.ready().then(receiveFiles);

  // Used by the automated smoke test.
  window.__app = { state, run, settings, refresh, overlays, getGrid: () => grid, loadFiles, map, select, setTool, addWaypoint, finishDraw, drawAdd: (lat, lon) => drawAdd({ lat, lng: lon }) };
})();
