// End-to-end smoke test of the real app window.
// Usage: electron test/smoke.js <sample.gpx> <output-dir>
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const outDir = path.resolve(process.argv[process.argv.length - 1]);

// Run in a throwaway profile, so the test neither reads nor overwrites the settings of an installed GPX Pro.
const os = require('os');
// appData too, so main.js finds no old GPX Workbench settings to migrate.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'gpx-pro-smoke-'));
app.setPath('appData', profile);
app.setPath('userData', path.join(profile, 'GPX Pro'));
// Chromium pauses animation frames in windows it thinks are hidden or covered (e.g. a test started from a
// background terminal). Leaflet animations, label fades and the measure panel all wait on animation frames.
for (const s of ['disable-backgrounding-occluded-windows', 'disable-renderer-backgrounding', 'disable-background-timer-throttling']) {
  app.commandLine.appendSwitch(s);
}

require(path.join(__dirname, '..', 'main.js'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const STEPS = `(async () => {
  const A = window.__app, S = A.state, log = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const check = (name, cond) => { log.push((cond ? 'ok   ' : 'FAIL ') + name); };
  const okDialog = async () => { await sleep(50); document.querySelector('#modal-box .ok').click(); await sleep(50); };
  for (let i = 0; i < 50 && !S.waypoints.length; i++) await sleep(100);

  check('command-line file opened as the document', S.waypoints.length === 3 && S.routes.length === 1 && S.tracks.length === 1 && /sample\\.gpx$/.test(S.file) && !S.dirty);
  check('the NOAA nautical chart is the default map', document.querySelector('#basemap').value === 'noaa');
  check('new waypoint / route / track are not toolbar buttons any more', ['waypoint', 'route', 'track'].every((t) => !document.querySelector('#toolbar [data-tool="' + t + '"]')));
  check('survey grid and track / route conversion are not toolbar buttons either', ['tool-grid', 'trk2rte', 'rte2trk'].every((c) => !document.querySelector('#toolbar [data-cmd="' + c + '"]')));

  // selecting waypoints on the map: a click on the dot, just beside it, or on its name label
  A.run('zoomall'); await sleep(900);
  const mapClick = (cp) => A.map.fire('click', { latlng: A.map.containerPointToLatLng(cp), containerPoint: cp, originalEvent: {} });
  const opened = (w) => S.sel.size === 1 && S.sel.has('w:' + w.id) && /Waypoint/.test(document.querySelector('#props h3').textContent) &&
    document.querySelector('#props .field input').value === w.name && document.querySelector('#list .row.sel .nm').textContent === w.name;
  mapClick(A.map.latLngToContainerPoint([S.waypoints[1].lat, S.waypoints[1].lon]).add([5, -4])); await sleep(50);
  check('a click just beside a waypoint selects it and opens it in the panel', opened(S.waypoints[1]));
  check('the panel shows no stray "null" for a waypoint without a time', !S.waypoints[1].time && !/null/.test(document.querySelector('#props').textContent));
  // each symbol name gets its own marker icon: Reef A and Ledge C are both "Fishing Area", Wreck B is "Wreck"
  const rowIcon = (w) => (document.querySelector('#list .row[data-key="w:' + w.id + '"] .sym') || {}).innerHTML;
  const marker = (w) => { let m; A.map.eachLayer((l) => { if (l.options && l.options.shape && l.getLatLng().equals([w.lat, w.lon])) m = l; }); return m; };
  const [m0, m1, m2] = S.waypoints.map(marker);
  check('waypoints sharing a symbol share an icon, other symbols get another', !!(m0 && m1 && m2) && rowIcon(S.waypoints[0]) && rowIcon(S.waypoints[0]) === rowIcon(S.waypoints[2]) &&
    rowIcon(S.waypoints[0]) !== rowIcon(S.waypoints[1]) && m0.options.shape === m2.options.shape && m0.options.fillColor === m2.options.fillColor &&
    !(m0.options.shape === 'circle' && m0.options.fillColor === '#ff4040') && m1.options.fillColor === '#ffe14a' && !!document.querySelector('#props .symfield .sym svg'));
  const symInp = document.querySelector('#props .symfield input');
  symInp.value = 'Fishing Area'; symInp.dispatchEvent(new Event('change')); await sleep(50);
  check('changing a symbol changes the icon in the list and the panel', rowIcon(S.waypoints[1]) === rowIcon(S.waypoints[0]) &&
    document.querySelector('#props .symfield .sym').innerHTML === rowIcon(S.waypoints[0]));
  A.run('undo'); await sleep(50);
  mapClick(L.point(5, 5)); await sleep(450); // let the redrawn labels' old copies fade out
  check('a click on empty map clears the selection', S.sel.size === 0);
  check('undo restores the symbol and its icon', S.waypoints[1].sym === 'Wreck' && rowIcon(S.waypoints[1]) !== rowIcon(S.waypoints[0]));
  const lbl = [...document.querySelectorAll('.leaflet-tooltip.lw')].find((el) => el.textContent === S.waypoints[2].name);
  if (lbl) lbl.dispatchEvent(new MouseEvent('click', { bubbles: true })); await sleep(50);
  check('a click on a waypoint label selects the waypoint', !!lbl && opened(S.waypoints[2]) && getComputedStyle(lbl).pointerEvents === 'auto');
  A.setTool('route'); await sleep(50);
  check('labels let clicks through to the map while drawing', getComputedStyle(document.querySelector('.leaflet-tooltip.wl')).pointerEvents === 'none');
  A.setTool('select');
  check('positions show degrees and minutes to three decimals', /^[NS] \\d\\d° \\d\\d\\.\\d{3}'$/.test(document.querySelectorAll('#props .field input')[1].value));
  check('the chart overlay controls are gone', !document.querySelector('#overlayOn') && !document.querySelector('#overlayOpacity'));
  check('text fields and dropdowns have a light background', ['#props .field input', '#coordFmt', '#basemap', '#filter']
    .every((s) => /^rgb\\((24[0-9]|25[0-5]), (24[0-9]|25[0-5]), (24[0-9]|25[0-5])\\)$/.test(getComputedStyle(document.querySelector(s)).backgroundColor)));

  // right-click menu: Copy, Edit, Delete
  const menuAt = (w) => {
    const cp = A.map.latLngToContainerPoint([w.lat, w.lon]).add([3, 2]), r = A.map.getContainer().getBoundingClientRect();
    const x = r.left + cp.x, y = r.top + cp.y; // a real right-click event on whatever is under that point
    document.elementFromPoint(x, y).dispatchEvent(new MouseEvent('contextmenu', { clientX: x, clientY: y, button: 2, bubbles: true, cancelable: true }));
    return document.querySelector('#ctxmenu');
  };
  const menuItem = (label) => [...document.querySelectorAll('#ctxmenu .ctx-item')].find((b) => b.firstChild.textContent === label);
  let cm = menuAt(S.waypoints[0]);
  check('right-clicking a waypoint selects it and opens Copy / Edit / Zoom To / Move to Folder / Delete', !!cm && S.sel.size === 1 && S.sel.has('w:' + S.waypoints[0].id) &&
    [...cm.querySelectorAll('.ctx-item')].map((b) => b.firstChild.textContent).join() === 'Copy,Edit,Zoom To,Move to Folder…,Delete' && cm.textContent.includes(S.waypoints[0].name));
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  check('Esc closes the menu and keeps the selection', !document.querySelector('#ctxmenu') && S.sel.size === 1);
  const tRow = document.querySelector('#list .row[data-key="w:' + S.waypoints[2].id + '"]');
  A.map.setView([0, 0], 3, { animate: false });
  tRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 200 })); await sleep(30);
  const zItem = menuItem('Zoom To');
  if (zItem) zItem.click(); await sleep(400);
  check('right-clicking a list row offers Zoom To, which zooms to the item', !!zItem && S.sel.has('w:' + S.waypoints[2].id) &&
    A.map.getZoom() >= 14 && A.map.getBounds().contains([S.waypoints[2].lat, S.waypoints[2].lon]));
  A.run('zoomall'); await sleep(900);
  menuAt(S.waypoints[0]); menuItem('Edit').click(); await sleep(50);
  check('Edit moves the focus to the properties panel and flashes it', !document.querySelector('#ctxmenu') &&
    document.activeElement === document.querySelector('#props .field input') && document.querySelector('#props').classList.contains('flash'));
  document.activeElement.blur();
  const dt = new DataTransfer();
  document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
  const copied = dt.getData('text/plain');
  check('Copy puts the item on the clipboard as GPX', /<gpx /.test(copied) && (copied.match(/<wpt /g) || []).length === 1 && copied.includes(S.waypoints[0].name));
  const nW0 = S.waypoints.length, pdt = new DataTransfer(); pdt.setData('text/plain', copied);
  document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: pdt, bubbles: true, cancelable: true })); await sleep(50);
  const pasted = S.waypoints[S.waypoints.length - 1];
  check('Paste adds a selected copy', S.waypoints.length === nW0 + 1 && pasted.name === S.waypoints[0].name && pasted.id !== S.waypoints[0].id && S.sel.has('w:' + pasted.id));
  A.run('undo'); await sleep(50);
  menuAt(S.waypoints[0]); menuItem('Delete').click(); await sleep(50);
  check('Delete removes the item', S.waypoints.length === nW0 - 1 && !document.querySelector('#ctxmenu'));
  A.run('undo'); await sleep(50);
  check('undo brings it back', S.waypoints.length === nW0);

  A.select('t:' + S.tracks[0].id);
  A.run('trk2rte'); await okDialog();
  check('track -> route adds a route with 7 named points', S.routes.length === 2 && S.routes[1].points.length === 7 && S.routes[1].points[6].name === 'SURVE-007' && S.tracks.length === 1);
  check('new route is selected and document is dirty', S.sel.has('r:' + S.routes[1].id) && S.dirty);

  A.select('r:' + S.routes[0].id);
  A.run('rte2trk'); await sleep(50);
  check('route -> track adds a one-segment track', S.tracks.length === 2 && S.tracks[1].segments.length === 1 && S.tracks[1].segments[0].length === 4);

  A.setTool('route'); A.drawAdd(30.05, -87.6); A.drawAdd(30.06, -87.5); A.drawAdd(30.05, -87.4); A.finishDraw();
  check('drawing a route creates named route points', S.routes.length === 3 && S.routes[2].points.map((p) => p.name).join() === 'R1-001,R1-002,R1-003' && S.tool === 'select');
  A.map.fitBounds([[30.04, -87.62], [30.07, -87.38]], { animate: false }); await sleep(300);
  check('vertex handles shown for the selected route', document.querySelectorAll('.vh').length === 3 && document.querySelectorAll('.mh').length === 2);

  A.setTool('track'); A.drawAdd(30.0, -87.6); A.drawAdd(30.01, -87.5); A.finishDraw();
  check('drawing a track', S.tracks.length === 3 && S.tracks[2].name === 'Track 1');

  A.addWaypoint(30.2, -87.2);
  check('new waypoint gets an automatic name', S.waypoints.length === 4 && S.waypoints[3].name === 'WPT001');
  const nameInput = document.querySelector('#props .field input');
  nameInput.value = 'Renamed Spot'; nameInput.dispatchEvent(new Event('change'));
  check('editing the name field updates the waypoint and list', S.waypoints[3].name === 'Renamed Spot' && document.querySelector('#list .row.sel .nm').textContent === 'Renamed Spot');
  const latInput = document.querySelectorAll('#props .field input')[1];
  latInput.value = '30 30.000 N'; latInput.dispatchEvent(new Event('change'));
  check('typing a latitude in degrees-minutes moves the waypoint', Math.abs(S.waypoints[3].lat - 30.5) < 1e-9);

  A.run('undo'); A.run('undo'); A.run('undo'); await sleep(50);
  check('undo x3 removes the waypoint', S.waypoints.length === 3);
  A.run('redo'); await sleep(50);
  check('redo restores it', S.waypoints.length === 4);

  A.select('w:' + S.waypoints[0].id); A.select('w:' + S.waypoints[1].id, true);
  A.run('delete'); await sleep(50);
  check('delete removes the multi-selection', S.waypoints.length === 2);
  A.run('undo'); await sleep(50);

  A.select('w:' + S.waypoints[0].id); A.select('w:' + S.waypoints[1].id, true); A.select('w:' + S.waypoints[2].id, true);
  A.run('wpt2rte'); await sleep(50);
  check('waypoints -> route keeps waypoint names', S.routes.length === 4 && S.routes[3].points[2].name === 'Sample Ledge C');

  // labels per feature type (removed labels take a moment to fade out, hence the waits)
  A.run('zoomall'); await sleep(900);
  const nLab = (c) => document.querySelectorAll('.leaflet-tooltip.' + c).length;
  for (const t of 'wrt') if (!A.settings.labels[t]) A.run('labels-' + t);
  await sleep(450);
  check('waypoint, route and track labels all shown', nLab('lw') === S.waypoints.length && nLab('lr') === S.routes.length && nLab('lt') === S.tracks.length);
  A.run('labels-w'); await sleep(450);
  check('waypoint labels hidden on their own', nLab('lw') === 0 && nLab('lr') === S.routes.length && nLab('lt') === S.tracks.length);
  A.run('labels-r'); A.run('labels-t'); await sleep(450);
  check('route and track labels hidden', nLab('lr') === 0 && nLab('lt') === 0 && !document.querySelector('#labelsOn').checked);
  A.run('labels-all'); await sleep(450);
  check('show all restores every label', nLab('lw') === S.waypoints.length && nLab('lr') === S.routes.length && nLab('lt') === S.tracks.length && document.querySelector('#labelsOn').checked);
  A.run('labels-w'); // grid points below stay unlabelled

  // survey grid: click base point, 50 m spacing, 6 across x 4 up, heading 0, then rotate and create
  const set = (i, v) => { const el = document.querySelectorAll('#modal-box .field input, #modal-box .field select')[i]; el.value = v; };
  A.setTool('grid');
  A.map.fire('click', { latlng: L.latLng(30.0, -87.0), originalEvent: {} });
  await sleep(50);
  set(1, 50); set(2, 'm'); set(3, 6); set(4, 4); set(5, 0); set(6, 'corner'); set(7, 'Waypoint');
  await okDialog(); await sleep(100);
  let G = A.getGrid();
  check('grid preview appears with 24 points and the rotate panel', !!G && G.geo.points.length === 24 && G.dots.length === 24 && !document.querySelector('#gridbar').classList.contains('hidden'));
  document.querySelector('#gridbar [data-rot="5"]').click();
  document.querySelector('#gridbar [data-rot="1"]').click();
  document.querySelector('#gridbar [data-rot="-0.1"]').click();
  check('rotate buttons turn the grid clockwise / counterclockwise', G.cfg.heading === 5.9 && Math.abs(GPX.bearing(G.geo.points[0], G.geo.points[6]) - 5.9) < 0.01);
  document.dispatchEvent(new KeyboardEvent('keydown', { code: 'BracketLeft', key: '[', bubbles: true }));
  check('[ key rotates counterclockwise 1 degree', G.cfg.heading === 4.9);
  const hd = document.querySelector('#grid-heading'); hd.value = '45'; hd.dispatchEvent(new Event('change'));
  check('typed heading is applied', G.cfg.heading === 45 && document.querySelector('#grid-info').textContent.includes('24 points'));
  const nW = S.waypoints.length;
  document.querySelector('#grid-create').click(); await sleep(100);
  const gw = S.waypoints.slice(nW);
  check('create adds 24 named waypoints on heading 045 at 50 m', gw.length === 24 && gw[0].name === 'GRID1-A01' && gw[23].name === 'GRID1-D06' &&
    Math.abs(gw[0].lat - 30) < 1e-9 && Math.abs(GPX.bearing(gw[0], gw[6]) - 45) < 0.01 && Math.abs(GPX.distance(gw[0], gw[1]) - 50) < 0.01 &&
    Math.abs(GPX.bearing(gw[0], gw[1]) - 135) < 0.01 && S.sel.size === 24 && S.tool === 'select' && A.getGrid() === null);

  // trace it: clicks near grid points snap onto them
  A.map.fitBounds(gw.map((p) => [p.lat, p.lon]), { animate: false, padding: [80, 80] }); await sleep(300);
  A.setTool('route');
  const nR = S.routes.length;
  for (const k of [0, 5, 11, 6]) {
    const cp = A.map.latLngToContainerPoint([gw[k].lat, gw[k].lon]).add([4, -3]);
    A.map.fire('click', { latlng: A.map.containerPointToLatLng(cp), containerPoint: cp, originalEvent: {} });
  }
  A.finishDraw();
  const tr = S.routes[S.routes.length - 1];
  check('traced route snaps exactly onto the grid points', S.routes.length === nR + 1 && tr.points.length === 4 &&
    [0, 5, 11, 6].every((k, i) => tr.points[i].lat === gw[k].lat && tr.points[i].lon === gw[k].lon));
  A.run('undo'); A.run('undo'); await sleep(50);
  check('undo removes the route and the grid points', S.routes.length === nR && S.waypoints.length === nW);
  A.run('redo'); A.run('redo'); await sleep(50);

  // label decluttering on the 24 grid points: few labels zoomed out, more zoomed in, never overlapping
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); A.run('labels-w'); await sleep(50);
  const gridLabels = () => [...document.querySelectorAll('.leaflet-tooltip.lw')].filter((el) => /^GRID1-/.test(el.textContent));
  const rectsClean = () => {
    const rs = [...document.querySelectorAll('.leaflet-tooltip.wl')].map((el) => el.getBoundingClientRect());
    return rs.every((a, i) => rs.slice(i + 1).every((b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top));
  };
  const gc = L.latLngBounds(gw.map((p) => [p.lat, p.lon])).getCenter();
  const counts = [];
  let clean = true;
  for (const z of [13, 15, 16, 17, 18]) { // the whole grid stays on screen up to zoom 18
    A.map.setView(gc, z, { animate: false }); await sleep(450); // let removed labels fade out
    counts.push(gridLabels().length); clean = clean && rectsClean();
  }
  check('waypoint labels thin out zoomed out and fill in zoomed in (' + counts.join(' ') + ')',
    counts[0] <= 6 && counts.every((n, i) => i === 0 || n >= counts[i - 1]) && counts[counts.length - 1] === 24);
  check('label boxes on screen never overlap', clean);
  A.run('labels-w'); await sleep(50);

  // measure tools: polygon with live area, line with live length
  const mtext = () => document.querySelector('#measure').classList.contains('hidden') ? '' : document.querySelector('#measure').textContent;
  const sq = (() => { const a = { lat: 29.9, lon: -87.0 }, b = GPX.destination(a, 20, 1000), d = GPX.destination(a, 110, 1000); return [a, b, GPX.destination(b, GPX.bearing(a, d), 1000), d]; })();
  A.map.fitBounds(sq.map((p) => [p.lat, p.lon]), { animate: false, padding: [150, 150] }); await sleep(300);
  A.run('labels-w');
  A.setTool('polygon');
  A.drawAdd(sq[0].lat, sq[0].lon); A.drawAdd(sq[1].lat, sq[1].lon); await sleep(80);
  check('polygon tool: panel asks for a third point', /Area/.test(mtext()) && /third point/.test(mtext()) && /Perimeter/.test(mtext()));
  A.drawAdd(sq[2].lat, sq[2].lon); await sleep(80);
  check('polygon tool: area appears with three points (half the square)', /123\\.5\\d\\d acres/.test(mtext()));
  A.map.fire('mousemove', { latlng: L.latLng(sq[3].lat, sq[3].lon) }); await sleep(80);
  check('polygon tool: area follows the cursor in real time', /247\\.1\\d\\d acres/.test(mtext()) && /New polygon/.test(mtext()));
  A.drawAdd(sq[3].lat, sq[3].lon); A.finishDraw(); await sleep(80);
  const pg = S.tracks[S.tracks.length - 1];
  check('polygon is created, selected and measured', pg.polygon === true && pg.name === 'Polygon 1' && pg.segments[0].length === 4 &&
    Math.abs(GPX.ringArea(pg.segments[0]) - 1e6) < 100 && /247\\.1\\d\\d acres/.test(mtext()) && /4,000\\.\\d m/.test(mtext()) &&
    document.querySelectorAll('.vh').length === 4 && document.querySelectorAll('.mh').length === 4 &&
    /Polygon/.test(document.querySelector('#props h3').textContent) && /ac$/.test(document.querySelector('#list .row.sel .info').textContent));
  // interactive edit: move a corner the way a handle drag does; the panel must follow
  Object.assign(pg.segments[0][2], GPX.destination(sq[2], GPX.bearing(sq[0], sq[2]), 500));
  A.refresh(); await sleep(80);
  check('measurement updates after a vertex is moved', /334\\.\\d{3} acres/.test(mtext()));
  const pxml = GPX.serialize({ tracks: [pg] });
  check('polygon saves to GPX as a closed track and reloads as a polygon', (pxml.match(/<trkpt /g) || []).length === 5 && GPX.parse(pxml).tracks[0].polygon === true && GPX.parse(pxml).tracks[0].segments[0].length === 4);
  A.select('t:' + pg.id);
  const nR2 = S.routes.length;
  A.run('trk2rte'); await okDialog();
  const pr = S.routes[S.routes.length - 1];
  check('polygon outline converts to a closed route', S.routes.length === nR2 + 1 && pr.points.length === 5 && pr.points[0].lat === pr.points[4].lat);

  A.setTool('line');
  A.drawAdd(sq[0].lat, sq[0].lon); A.drawAdd(sq[1].lat, sq[1].lon); await sleep(80);
  check('line tool: live length while drawing', /Length/.test(mtext()) && /1,000\\.0 m/.test(mtext()) && /0\\.540 nm/.test(mtext()) && /020/.test(mtext()));
  A.drawAdd(sq[2].lat, sq[2].lon); A.finishDraw(); await sleep(80);
  const ln = S.tracks[S.tracks.length - 1];
  check('drawing tools share the one map canvas, so they never cover the items and block clicks', document.querySelectorAll('.leaflet-overlay-pane canvas').length === 1);
  check('line is saved as a track and stays measured when selected', ln.name === 'Line 1' && !ln.polygon && ln.segments[0].length === 3 && /2,000\\.0 m/.test(mtext()));
  A.run('tool-select'); A.select('w:' + S.waypoints[0].id); await sleep(80);
  check('panel hides when nothing measurable is selected', mtext() === '');
  A.run('labels-w');

  // ---- waypoint folders, sorting, drag and drop
  A.run('tool-select'); A.run('labels-w');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const fw = ['FA3', 'FA1', 'FA2'].map((n, i) => A.addWaypoint(29.5 + i * 0.01, -87.1, n));
  const fkey = (w) => 'w:' + w.id;
  const rowOf = (w) => document.querySelector('#list .row[data-key="' + fkey(w) + '"]');
  const frowOf = (n) => [...document.querySelectorAll('#list .frow')].find((r) => r.dataset.folder === n);
  document.querySelector('#newFolder').click(); await sleep(50);
  const fin = document.querySelector('#list .frow input.fname');
  check('New Folder adds a folder at the top with its name selected for typing', !!fin && document.activeElement === fin &&
    fin.value === 'New Folder' && fin.selectionStart === 0 && fin.selectionEnd === fin.value.length && S.folders[0].name === 'New Folder' &&
    document.querySelector('#list .frow') === fin.closest('.frow'));
  fin.value = 'Reefs'; fin.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await sleep(50);
  check('typing a name and Enter names the folder', S.folders[0].name === 'Reefs' && !!frowOf('Reefs') && !document.querySelector('#list input.fname'));

  A.select(fkey(fw[0])); A.select(fkey(fw[1]), true); await sleep(30);
  A.run('move-to-folder'); await sleep(50);
  const picks = [...document.querySelectorAll('#modal-box .fpick')];
  check('Move to Folder lists the folders, "No folder" and a new-folder box', picks.map((b) => b.textContent).join() === S.folders.map((f) => f.name).concat(['No folder']).join() &&
    !!document.querySelector('#modal-box .fnew input'));
  picks.find((b) => b.textContent === 'Reefs').click(); await sleep(50);
  check('choosing a folder moves the selected waypoints into it', fw[0].folder === 'Reefs' && fw[1].folder === 'Reefs' && !fw[2].folder &&
    frowOf('Reefs').querySelector('.info').textContent === '2' && rowOf(fw[0]).classList.contains('in'));
  A.select(fkey(fw[2])); await sleep(30);
  A.run('move-to-folder'); await sleep(50);
  document.querySelector('#modal-box .fnew input').value = 'Wrecks';
  document.querySelector('#modal-box .fnew input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await sleep(50);
  check('Move to Folder can create a new folder', fw[2].folder === 'Wrecks' && !!frowOf('Wrecks') && document.querySelector('#modal').classList.contains('hidden'));
  const fsel = document.querySelector('#props select');
  check('the properties panel shows the folder', !!fsel && fsel.value === 'Wrecks');

  frowOf('Reefs').querySelector('.caret').click(); await sleep(30);
  check('a folder collapses to hide its waypoints', !rowOf(fw[0]) && !frowOf('Reefs').classList.contains('open'));
  A.select(fkey(fw[0])); await sleep(30);
  check('selecting a waypoint in a closed folder opens the folder', !!rowOf(fw[0]) && rowOf(fw[0]).classList.contains('sel'));
  frowOf('Reefs').dispatchEvent(new MouseEvent('click', { bubbles: true })); await sleep(30);
  check('clicking a folder selects its waypoints', S.sel.size === 2 && S.sel.has(fkey(fw[0])) && S.sel.has(fkey(fw[1])));

  const inReefs = () => { // names of the rows under the Reefs folder, in order
    const out = [];
    for (let r = frowOf('Reefs').nextElementSibling; r && r.classList.contains('row'); r = r.nextElementSibling) out.push(r.querySelector('.nm').textContent);
    return out.filter((n) => /^FA/.test(n));
  };
  check('manual order follows the document order', inReefs().join() === 'FA3,FA1');
  const sortSel = document.querySelector('#wptSort');
  sortSel.value = 'name'; sortSel.dispatchEvent(new Event('change')); await sleep(30);
  check('sorting by name orders the list', inReefs().join() === 'FA1,FA3');
  document.querySelector('#wptSortDir').click(); await sleep(30);
  check('the direction button reverses the order', inReefs().join() === 'FA3,FA1' && A.settings.wptSort.desc === true);
  document.querySelector('#wptSortDir').click();
  sortSel.value = 'sym'; sortSel.dispatchEvent(new Event('change')); await sleep(30);
  check('the sort menu offers symbol, time, elevation and position', [...sortSel.options].map((o) => o.value).join() === 'manual,name,sym,time,ele,lat,lon');
  sortSel.value = 'manual'; sortSel.dispatchEvent(new Event('change')); await sleep(30);

  // drag and drop with real drag events
  const drag = (src, dst, where) => {
    const dt = new DataTransfer();
    const r = dst.getBoundingClientRect(), y = where === 'top' ? r.top + 2 : where === 'bottom' ? r.bottom - 2 : r.top + r.height / 2;
    src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 20, clientY: y }));
    const marked = dst.className;
    dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 20, clientY: y }));
    return marked;
  };
  A.select(fkey(fw[1])); await sleep(30);
  let mk = drag(rowOf(fw[1]), rowOf(fw[0]), 'top'); await sleep(50);
  check('dragging a waypoint above another reorders them (with a drop line)', inReefs().join() === 'FA1,FA3' && /drop-before/.test(mk));
  mk = drag(rowOf(fw[2]), frowOf('Reefs')); await sleep(50);
  check('dragging a waypoint onto a folder moves it in (the folder lights up)', fw[2].folder === 'Reefs' && /drop-into/.test(mk) &&
    frowOf('Wrecks').querySelector('.info').textContent === '0');
  A.select(fkey(fw[0])); A.select(fkey(fw[2]), true); await sleep(30);
  mk = drag(rowOf(fw[0]), document.querySelector('#list .droptail')); await sleep(50);
  check('dragging the selection to the bottom takes it out of its folder', !fw[0].folder && !fw[2].folder && fw[1].folder === 'Reefs' && /drop-into/.test(mk));
  A.run('undo'); await sleep(30);
  const cur = (w) => S.waypoints.find((x) => x.id === w.id); // undo restores copies
  check('undo puts them back in the folder', cur(fw[0]).folder === 'Reefs' && cur(fw[2]).folder === 'Reefs');

  frowOf('Reefs').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 200 })); await sleep(30);
  const fm = document.querySelector('#ctxmenu');
  check('right-clicking a folder offers Export, Select, Zoom, Rename and Delete', !!fm &&
    [...fm.querySelectorAll('.ctx-item')].map((b) => b.firstChild.textContent).join() === 'Export Folder…,Select Waypoints,Zoom To,Rename,Delete Folder…');
  [...fm.querySelectorAll('.ctx-item')][0].click();
  for (let i = 0; i < 30 && !/Exported/.test(document.querySelector('#st-msg').textContent); i++) await sleep(100);
  check('Export Folder writes just that folder', /Exported 3 waypoints from "Reefs"/.test(document.querySelector('#st-msg').textContent));

  frowOf('Wrecks').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await sleep(30);
  const rin = document.querySelector('#list .frow input.fname');
  rin.value = 'Reefs'; rin.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await sleep(30);
  check('renaming to a taken name keeps folder names unique', !!frowOf('Reefs 2') && S.folders.filter((f) => f.name === 'Reefs').length === 1);

  const fx = GPX.parse(GPX.serialize({ waypoints: S.waypoints, routes: [], tracks: [], folders: S.folders.map((f) => f.name) }));
  check('folders, empty ones too, survive saving and reopening', fx.folders.join() === S.folders.map((f) => f.name).join() &&
    fx.waypoints.filter((w) => w.folder === 'Reefs').length === 3);
  A.run('labels-w');

  const xml = GPX.serialize(S);
  const back = GPX.parse(xml);
  check('document serializes and re-parses with the same counts', back.waypoints.length === S.waypoints.length && back.routes.length === S.routes.length && back.tracks.length === S.tracks.length);
  const res = await window.api.writeFile(${JSON.stringify(path.join(outDir, 'smoke-out.gpx'))}, xml);
  check('file written through the app bridge', res.ok);

  // leave the polygon selected on screen for the screenshot
  A.select('t:' + S.tracks.find((t) => t.polygon).id);
  A.run('zoomsel'); await sleep(1800);
  return log;
})()`;

app.whenReady().then(async () => {
  await sleep(300);
  const win = BrowserWindow.getAllWindows()[0];
  const errors = [];
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2 && !/ERR_|Failed to load resource/.test(message)) errors.push(message);
  });
  if (win.webContents.isLoading()) await new Promise((r) => win.webContents.once('did-finish-load', r));
  let failed = false;
  try {
    fs.rmSync(path.join(outDir, 'Reefs.gpx'), { force: true });
    require('electron').dialog.showSaveDialog = async (_w, o) => ({ canceled: false, filePath: path.join(outDir, path.basename(o.defaultPath || 'out.gpx')) });
    const log = await win.webContents.executeJavaScript(STEPS);
    log.forEach((l) => console.log('  ' + l));
    failed = log.some((l) => l.startsWith('FAIL'));
    const written = fs.readFileSync(path.join(outDir, 'smoke-out.gpx'), 'utf8');
    console.log('  ' + (written.includes('<rtept') && written.includes('<trkpt') ? 'ok   ' : 'FAIL ') + 'saved file contains route and track points');
    const fexp = fs.existsSync(path.join(outDir, 'Reefs.gpx')) ? fs.readFileSync(path.join(outDir, 'Reefs.gpx'), 'utf8') : '';
    const fexpOk = (fexp.match(/<wpt /g) || []).length === 3 && /<name>FA1<\/name>/.test(fexp) && !/<rte>|<trk>/.test(fexp) && /<gpxpro:folder>Reefs<\/gpxpro:folder>/.test(fexp);
    console.log('  ' + (fexpOk ? 'ok   ' : 'FAIL ') + 'the exported folder file holds its 3 waypoints and nothing else');
    failed = failed || !fexpOk;
    const { Menu } = require('electron');
    const item = (t) => Menu.getApplicationMenu().getMenuItemById('labels-' + t).checked;
    const menuOk = item('w') === false && item('r') === true && item('t') === true;
    console.log('  ' + (menuOk ? 'ok   ' : 'FAIL ') + 'View menu check marks follow the label settings');
    failed = failed || !menuOk;
    const menuItems = (label) => (Menu.getApplicationMenu().items.find((m) => m.label.replace('&', '') === label) || { submenu: { items: [] } }).submenu.items.map((i) => i.label);
    const createOk = ['Waypoint', 'Route', 'Track', 'Waypoint Folder'].every((l) => menuItems('New').includes(l)) && !menuItems('Tools').some((l) => /New/.test(l)) &&
      !Menu.getApplicationMenu().items.some((m) => /Create/.test(m.label)) && menuItems('Tools').includes('Survey Grid…');
    console.log('  ' + (createOk ? 'ok   ' : 'FAIL ') + 'the New menu holds Waypoint, Route, Track and Waypoint Folder; Survey Grid is in Tools');
    failed = failed || !createOk;

    // a real right-click (OS-level input events) on a route line opens the menu for that route
    const at = await win.webContents.executeJavaScript(`(async () => {
      const A = window.__app, S = A.state, r = S.routes[0];
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      A.select('r:' + r.id); A.run('zoomsel'); await new Promise((ok) => setTimeout(ok, 900));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); // unselected: no handles on the line
      const a = r.points[0], b = r.points[1], c = A.map.latLngToContainerPoint([(a.lat + b.lat) / 2, (a.lon + b.lon) / 2]);
      const box = A.map.getContainer().getBoundingClientRect();
      return { x: Math.round(box.left + c.x), y: Math.round(box.top + c.y), key: 'r:' + r.id };
    })()`);
    for (const [type, button] of [['mouseMove'], ['mouseDown', 'right'], ['mouseUp', 'right'], ['contextMenu', 'right']]) {
      win.webContents.sendInputEvent({ type, x: at.x, y: at.y, button, clickCount: 1 });
      await sleep(80);
    }
    await sleep(200);
    const rm = await win.webContents.executeJavaScript(`[...window.__app.state.sel].join() + '|' + ((document.querySelector('#ctxmenu') || {}).textContent || '')`);
    const routeOk = rm.startsWith(at.key + '|Route:') && /Copy.*Edit.*Zoom To.*Route → Track.*Delete/.test(rm) && !/Move to Folder|Track → Route/.test(rm);
    console.log('  ' + (routeOk ? 'ok   ' : 'FAIL ') + 'a right-click on a route line opens the menu for the route' + (routeOk ? '' : ' (got ' + rm + ', expected ' + at.key + ')'));
    failed = failed || !routeOk;

    // real hovering over a waypoint: its name pops up only while its label is hidden
    const wp = await win.webContents.executeJavaScript(`(async () => {
      const A = window.__app, S = A.state, w = S.waypoints[0];
      for (let i = 0; i < 2; i++) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); // close the menu, then clear the selection
      if (!A.settings.labels.w) A.run('labels-w');
      for (const t of 'rt') if (A.settings.labels[t]) A.run('labels-' + t); // no route label competing for the spot
      A.map.setView([w.lat, w.lon], 15, { animate: false }); await new Promise((ok) => setTimeout(ok, 900));
      const c = A.map.latLngToContainerPoint([w.lat, w.lon]), box = A.map.getContainer().getBoundingClientRect();
      return { x: Math.round(box.left + c.x), y: Math.round(box.top + c.y), name: w.name };
    })()`);
    const hoverTip = async () => {
      for (const [dx, dy] of [[60, 60], [0, 0]]) { win.webContents.sendInputEvent({ type: 'mouseMove', x: wp.x + dx, y: wp.y + dy }); await sleep(150); }
      return win.webContents.executeJavaScript(`(() => {
        const has = (sel) => [...document.querySelectorAll(sel)].some((t) => t.textContent === ${JSON.stringify(wp.name)});
        return { label: has('.leaflet-tooltip.lw'), hover: has('.leaflet-tooltip.wl:not(.pick)') };
      })()`);
    };
    const h1 = await hoverTip();
    await win.webContents.executeJavaScript(`window.__app.run('labels-w')`); await sleep(450);
    const h2 = await hoverTip();
    const hoverOk = h1.label && !h1.hover && !h2.label && h2.hover;
    console.log('  ' + (hoverOk ? 'ok   ' : 'FAIL ') + 'hovering a waypoint shows its name only while its label is hidden' + (hoverOk ? '' : ' (' + JSON.stringify([h1, h2]) + ')'));
    failed = failed || !hoverOk;

    // real mouse drag on the divider between the list and the properties panel
    const sp = await win.webContents.executeJavaScript(`(() => { const r = document.querySelector('#splitter').getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), h: document.querySelector('#list').getBoundingClientRect().height }; })()`);
    win.webContents.sendInputEvent({ type: 'mouseMove', x: sp.x, y: sp.y });
    win.webContents.sendInputEvent({ type: 'mouseDown', x: sp.x, y: sp.y, button: 'left', clickCount: 1 });
    for (let dy = 20; dy <= 160; dy += 20) { win.webContents.sendInputEvent({ type: 'mouseMove', x: sp.x, y: sp.y + dy, button: 'left' }); await sleep(30); }
    win.webContents.sendInputEvent({ type: 'mouseUp', x: sp.x, y: sp.y + 160, button: 'left', clickCount: 1 });
    await sleep(150);
    const sp2 = await win.webContents.executeJavaScript(`({ h: document.querySelector('#list').getBoundingClientRect().height, saved: window.__app.settings.listHeight,
      props: document.querySelector('#props').getBoundingClientRect().height })`);
    const splitOk = Math.abs(sp2.h - (sp.h + 160)) <= 2 && Math.abs(sp2.saved - sp2.h) <= 1 && sp2.props >= 70;
    console.log('  ' + (splitOk ? 'ok   ' : 'FAIL ') + 'dragging the divider makes the list taller and remembers it' + (splitOk ? '' : ' (' + JSON.stringify([sp, sp2]) + ')'));
    failed = failed || !splitOk;
    await win.webContents.executeJavaScript(`document.querySelector('#splitter').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await sleep(100);
    const sp3 = await win.webContents.executeJavaScript(`({ h: document.querySelector('#list').getBoundingClientRect().height, saved: window.__app.settings.listHeight })`);
    const resetOk = Math.abs(sp3.h - sp.h) <= 2 && sp3.saved === null;
    console.log('  ' + (resetOk ? 'ok   ' : 'FAIL ') + 'double-clicking the divider returns to the default split' + (resetOk ? '' : ' (' + JSON.stringify(sp3) + ')'));
    failed = failed || !resetOk;
    // real left-drag in Select mode draws a box that selects the waypoints inside it, and does not pan
    const bx = await win.webContents.executeJavaScript(`(async () => {
      const A = window.__app, S = A.state;
      for (let i = 0; i < 2; i++) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      for (const t of 'wrt') if (A.settings.labels[t]) A.run('labels-' + t); // nothing over the map to start the drag on
      A.setTool('select');
      A.map.fitBounds(S.waypoints.map((w) => [w.lat, w.lon]), { padding: [40, 40], animate: false }); await new Promise((ok) => setTimeout(ok, 900));
      const pt = (w) => A.map.latLngToContainerPoint([w.lat, w.lon]);
      const a = pt(S.waypoints[0]), b = pt(S.waypoints[1]);
      const r = { x0: Math.min(a.x, b.x) - 10, y0: Math.min(a.y, b.y) - 10, x1: Math.max(a.x, b.x) + 10, y1: Math.max(a.y, b.y) + 10 };
      const inside = S.waypoints.filter((w) => { const p = pt(w); return p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1; }).map((w) => 'w:' + w.id).sort();
      const box = A.map.getContainer().getBoundingClientRect(), c = A.map.getCenter();
      return { x0: Math.round(box.left + r.x0), y0: Math.round(box.top + r.y0), x1: Math.round(box.left + r.x1), y1: Math.round(box.top + r.y1),
        inside, center: [c.lat, c.lng], bl: box.left, bt: box.top };
    })()`);
    // without Box Select a left-drag pans, as it always did
    const lp = { x: Math.round(bx.bl + 120), y: Math.round(bx.bt + 160) };
    win.webContents.sendInputEvent({ type: 'mouseMove', x: lp.x, y: lp.y });
    win.webContents.sendInputEvent({ type: 'mouseDown', x: lp.x, y: lp.y, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 5; i++) { win.webContents.sendInputEvent({ type: 'mouseMove', x: lp.x + i * 10, y: lp.y + i * 8, button: 'left' }); await sleep(30); }
    win.webContents.sendInputEvent({ type: 'mouseUp', x: lp.x + 50, y: lp.y + 40, button: 'left', clickCount: 1 });
    await sleep(300);
    const lpan = await win.webContents.executeJavaScript(`(async () => { const A = window.__app, p = A.map.latLngToContainerPoint(${JSON.stringify(bx.center)}), s = A.map.getSize();
      const r = { dx: p.x - s.x / 2, dy: p.y - s.y / 2, box: !!document.querySelector('#map .selbox') };
      A.map.setView(${JSON.stringify(bx.center)}, A.map.getZoom(), { animate: false }); await new Promise((ok) => setTimeout(ok, 400));
      document.querySelector('#boxBtn').click();
      const c = A.map.getCenter(); r.center = [c.lat, c.lng];
      r.on = document.querySelector('#boxBtn').classList.contains('active') && document.querySelector('#map').classList.contains('boxmode') && !A.map.dragging.enabled();
      return r; })()`);
    // inertia may carry the map a little further in the drag direction when the events arrive late
    const lpanOk = lpan.dx >= 47 && lpan.dx <= 70 && lpan.dy >= 37 && lpan.dy <= 56 && !lpan.box && lpan.on;
    console.log('  ' + (lpanOk ? 'ok   ' : 'FAIL ') + 'a left-drag pans the map by default; the Box Select button turns box mode on' + (lpanOk ? '' : ' (' + JSON.stringify(lpan) + ')'));
    failed = failed || !lpanOk;

    win.webContents.sendInputEvent({ type: 'mouseMove', x: bx.x0, y: bx.y0 });
    win.webContents.sendInputEvent({ type: 'mouseDown', x: bx.x0, y: bx.y0, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 6; i++) { win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(bx.x0 + (bx.x1 - bx.x0) * i / 6), y: Math.round(bx.y0 + (bx.y1 - bx.y0) * i / 6), button: 'left' }); await sleep(30); }
    const midBox = await win.webContents.executeJavaScript(`!!document.querySelector('#map .selbox')`);
    win.webContents.sendInputEvent({ type: 'mouseUp', x: bx.x1, y: bx.y1, button: 'left', clickCount: 1 });
    await sleep(200);
    const bs = await win.webContents.executeJavaScript(`(() => { const A = window.__app, c = A.map.getCenter();
      return { sel: [...A.state.sel].sort(), box: !!document.querySelector('#map .selbox'), center: [c.lat, c.lng],
        rows: document.querySelectorAll('#list .row.sel').length }; })()`);
    const boxOk = midBox && !bs.box && bx.inside.length >= 2 && bs.sel.join() === bx.inside.join() && bs.rows === bx.inside.length &&
      Math.abs(bs.center[0] - lpan.center[0]) < 1e-9 && Math.abs(bs.center[1] - lpan.center[1]) < 1e-9;
    console.log('  ' + (boxOk ? 'ok   ' : 'FAIL ') + 'with Box Select on, dragging a box selects the waypoints inside it (' + bx.inside.length + ') without panning' + (boxOk ? '' : ' (' + JSON.stringify([midBox, bx, bs]) + ')'));
    failed = failed || !boxOk;

    // a real right-drag pans the map, without opening a menu or changing the selection
    const px = Math.round(bx.bl + 120), py = Math.round(bx.bt + 160); // clear of the zoom buttons
    win.webContents.sendInputEvent({ type: 'mouseMove', x: px, y: py });
    win.webContents.sendInputEvent({ type: 'mouseDown', x: px, y: py, button: 'right', clickCount: 1 });
    for (let i = 1; i <= 5; i++) { win.webContents.sendInputEvent({ type: 'mouseMove', x: px + i * 20, y: py + i * 12, button: 'right' }); await sleep(30); }
    win.webContents.sendInputEvent({ type: 'mouseUp', x: px + 100, y: py + 60, button: 'right', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'contextMenu', x: px + 100, y: py + 60, button: 'right', clickCount: 1 });
    await sleep(250);
    const pn = await win.webContents.executeJavaScript(`(() => { const A = window.__app, c = A.map.getCenter(), p = A.map.latLngToContainerPoint(${JSON.stringify(bx.center)});
      const s = A.map.getSize(); return { dx: p.x - s.x / 2, dy: p.y - s.y / 2, menu: !!document.querySelector('#ctxmenu'), sel: [...A.state.sel].sort().join() }; })()`);
    const panOk = Math.abs(pn.dx - 100) <= 2 && Math.abs(pn.dy - 60) <= 2 && !pn.menu && pn.sel === bx.inside.join();
    console.log('  ' + (panOk ? 'ok   ' : 'FAIL ') + 'dragging with the right button pans the map, no menu' + (panOk ? '' : ' (' + JSON.stringify(pn) + ')'));
    failed = failed || !panOk;

    // right-clicking one of several selected waypoints offers Change Symbol, which sets them all (undoable)
    const cw = await win.webContents.executeJavaScript(`(() => { const A = window.__app, S = A.state, w = S.waypoints.find((x) => A.state.sel.has('w:' + x.id));
      const c = A.map.latLngToContainerPoint([w.lat, w.lon]), box = A.map.getContainer().getBoundingClientRect();
      return { x: Math.round(box.left + c.x), y: Math.round(box.top + c.y), before: S.waypoints.map((x) => x.sym) }; })()`);
    for (const [type, button] of [['mouseMove'], ['mouseDown', 'right'], ['mouseUp', 'right'], ['contextMenu', 'right']]) {
      win.webContents.sendInputEvent({ type, x: cw.x, y: cw.y, button, clickCount: 1 });
      await sleep(80);
    }
    await sleep(150);
    const cs = await win.webContents.executeJavaScript(`(async () => {
      const A = window.__app, S = A.state, sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
      const items = [...document.querySelectorAll('#ctxmenu .ctx-item')].map((b) => b.firstChild.textContent);
      const item = [...document.querySelectorAll('#ctxmenu .ctx-item')].find((b) => b.firstChild.textContent === 'Change Symbol…');
      if (!item) return { items };
      item.click(); await sleep(50);
      const inp = document.querySelector('#modal-box input'), picks = document.querySelectorAll('#modal-box .fpick').length;
      inp.value = 'Fish Haven'; inp.dispatchEvent(new Event('input'));
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await sleep(50);
      const after = S.waypoints.map((w) => S.sel.has('w:' + w.id) ? w.sym === 'Fish Haven' : true).every(Boolean);
      const others = S.waypoints.filter((w) => !S.sel.has('w:' + w.id)).every((w) => w.sym !== 'Fish Haven');
      const n = S.sel.size, closed = document.querySelector('#modal').classList.contains('hidden');
      A.run('undo'); await sleep(50);
      return { items, picks, after, others, n, closed, undone: S.waypoints.map((w) => w.sym) };
    })()`);
    const symOk = cs.items.includes('Change Symbol…') && cs.picks >= 1 && cs.after && cs.others && cs.closed && cs.n === bx.inside.length &&
      JSON.stringify(cs.undone) === JSON.stringify(cw.before);
    const off = await win.webContents.executeJavaScript(`(() => { document.querySelector('#boxBtn').click();
      return !document.querySelector('#boxBtn').classList.contains('active') && window.__app.map.dragging.enabled(); })()`);
    console.log('  ' + (off ? 'ok   ' : 'FAIL ') + 'clicking Box Select again turns it off and left-drag pans again');
    failed = failed || !off;
    console.log('  ' + (symOk ? 'ok   ' : 'FAIL ') + 'right-click > Change Symbol sets the symbol of every selected waypoint, Ctrl+Z restores' + (symOk ? '' : ' (' + JSON.stringify(cs) + ')'));
    failed = failed || !symOk;
    // line colour: the swatches in a track's panel set it (map and list follow), Change Colour sets several, Ctrl+Z undoes
    const lc = await win.webContents.executeJavaScript(`(async () => {
      const A = window.__app, S = A.state, sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
      if (!S.tracks.length) return { none: true };
      const t = S.tracks[0];
      A.select('t:' + t.id); await sleep(50);
      const sw = document.querySelector('#props .swatch[data-color="Red"]');
      if (!sw) return { noSwatch: true };
      sw.click(); await sleep(50);
      const set = GPX.lineColor(t), on = !!document.querySelector('#props .swatch.on[data-color="Red"]');
      const gpx = GPX.serialize({ waypoints: [], routes: [], tracks: [t] });
      S.tab = 't'; A.refresh(); await sleep(50);
      const row = document.querySelector('#list .row[data-key="t:' + t.id + '"] .lc');
      const rowColor = row ? getComputedStyle(row).backgroundColor : '';
      A.run('undo'); await sleep(50);
      const undone = GPX.lineColor(S.tracks[0]);
      // several at once: every track and route
      S.sel.clear(); S.tracks.forEach((x) => S.sel.add('t:' + x.id)); S.routes.forEach((x) => S.sel.add('r:' + x.id)); A.refresh();
      A.run('change-color'); await sleep(50);
      const m = document.querySelector('#modal-box .swatch[data-color="DarkGreen"]');
      if (!m) return { noModal: true };
      m.click(); await sleep(50);
      const all = [...S.tracks, ...S.routes].every((x) => GPX.lineColor(x) === 'DarkGreen');
      const closed = document.querySelector('#modal').classList.contains('hidden');
      A.run('undo'); await sleep(50);
      const back = [...S.tracks, ...S.routes].every((x) => GPX.lineColor(x) === '');
      S.tab = 'w'; S.sel.clear(); A.refresh();
      return { set, on, garmin: gpx.includes('<gpxx:DisplayColor>Red</gpxx:DisplayColor>'), rowColor, undone, all, closed, back, n: S.tracks.length + S.routes.length };
    })()`);
    const lcOk = lc.none || (lc.set === 'Red' && lc.on && lc.garmin && lc.rowColor === 'rgb(255, 32, 32)' && lc.undone === '' && lc.all && lc.closed && lc.back);
    console.log('  ' + (lcOk ? 'ok   ' : 'FAIL ') + 'track colour swatch sets a Garmin DisplayColor (list follows), Change Colour sets ' + (lc.n || 0) + ' lines, Ctrl+Z restores' + (lcOk ? '' : ' (' + JSON.stringify(lc) + ')'));
    failed = failed || !lcOk;
    // third-party formats through the real file path: main reads (KMZ unzipped, HWR as bytes), the page decodes
    const zip = require(path.join(__dirname, '..', 'src', 'zip.js'));
    const kmzPath = path.join(outDir, 'spots.kmz'), hwrPath = path.join(outDir, 'data.hwr');
    fs.writeFileSync(kmzPath, zip.zipOne('doc.kml', '<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>' +
      '<Folder><name>KML Spots</name><Placemark><name>K1</name><Point><coordinates>-86.5,30.1</coordinates></Point></Placemark>' +
      '<Placemark><name>K2</name><Point><coordinates>-86.6,30.2</coordinates></Point></Placemark></Folder>' +
      '<Placemark><name>KPath</name><LineString><coordinates>-86.5,30.1 -86.6,30.2</coordinates></LineString></Placemark></Document></kml>'));
    const hb = Buffer.alloc(36);
    hb.writeUInt32BE(0x02020024, 0); hb[8] = 1; hb[9] = 3; hb.writeUInt16BE(2500, 10);
    hb.writeInt32BE(Math.round(-86.5 / 180 * 20038297), 16);
    hb.writeInt32BE(Math.round(6378388 * Math.log(Math.tan(Math.PI / 4 + Math.atan(0.9966349016452 ** 2 * Math.tan(30.1 * Math.PI / 180)) / 2))), 20);
    hb.write('HB SPOT', 24, 'latin1');
    fs.writeFileSync(hwrPath, hb);
    const imp = await win.webContents.executeJavaScript(`(async () => {
      const A = window.__app, S = A.state, n0 = S.waypoints.length, t0 = S.tracks.length;
      const files = await window.api.readFiles(${JSON.stringify([kmzPath, hwrPath])});
      await A.loadFiles(files, false);
      const by = (n) => S.waypoints.find((w) => w.name === n) || {};
      return { added: S.waypoints.length - n0, tracks: S.tracks.length - t0, k1: by('K1').folder, hb: [by('HB SPOT').lat, by('HB SPOT').sym, by('HB SPOT').ext],
        folders: S.folders.map((f) => f.name), msg: document.querySelector('#st-msg').textContent, dataType: Object.prototype.toString.call(files[1].data) };
    })()`);
    const impOk = imp.added === 3 && imp.tracks === 1 && imp.k1 === 'KML Spots' && imp.folders.includes('KML Spots') &&
      Math.abs(imp.hb[0] - 30.1) < 1e-5 && imp.hb[1] === 'Fish' && /Depth>25</.test(imp.hb[2]) && imp.dataType === '[object Uint8Array]';
    console.log('  ' + (impOk ? 'ok   ' : 'FAIL ') + 'importing a KMZ and a Humminbird HWR adds their waypoints, folder and path' + (impOk ? '' : ' (' + JSON.stringify(imp) + ')'));
    failed = failed || !impOk;

    // KMZ export: the page's KML is zipped by the main process
    const kmzOut = path.join(outDir, 'export-test.kmz');
    fs.rmSync(kmzOut, { force: true });
    const wr = await win.webContents.executeJavaScript(`window.api.writeFile(${JSON.stringify(kmzOut)},
      Formats.writeKml({ waypoints: window.__app.state.waypoints, routes: [], tracks: [] }, { name: 't' }), 'kmz')`);
    let kml = '';
    try { kml = zip.kmlFromKmz(fs.readFileSync(kmzOut)); } catch (e) { kml = 'ERR ' + e.message; }
    const expOk = wr.ok && /<name>KML Spots<\/name>/.test(kml) && /<name>HB SPOT<\/name>/.test(kml);
    console.log('  ' + (expOk ? 'ok   ' : 'FAIL ') + 'exporting KMZ writes a zip with doc.kml holding the waypoints and folders' + (expOk ? '' : ' (' + kml.slice(0, 200) + ')'));
    failed = failed || !expOk;

    // opening (not importing) a non-GPX file: Save must offer a new .gpx, not overwrite the KMZ
    const op = await win.webContents.executeJavaScript(`(async () => {
      const A = window.__app, S = A.state;
      S.dirty = false;
      await A.loadFiles(await window.api.readFiles(${JSON.stringify([kmzPath])}), true);
      return { file: S.file, saveName: S.saveName, n: S.waypoints.length };
    })()`);
    await sleep(100);
    const opOk = op.file === null && op.saveName === 'spots.gpx' && op.n === 2 && /^spots\.gpx - GPX Pro$/.test(win.getTitle());
    console.log('  ' + (opOk ? 'ok   ' : 'FAIL ') + 'a KMZ opened as the document is saved as a new spots.gpx' + (opOk ? '' : ' (' + JSON.stringify(op) + ' ' + win.getTitle() + ')'));
    failed = failed || !opOk;
    // image overlays: a tiled super-overlay KMZ (two levels) and a rotated image next to a plain KML
    const zlib = require('zlib');
    const png = (w, hgt, rgba) => {
      const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array(w).fill(Buffer.from(rgba)))]);
      const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]);
        const crc = Buffer.alloc(4); crc.writeUInt32BE(zip.crc32(td)); return Buffer.concat([len, td, crc]); };
      const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(hgt, 4); ihdr[8] = 8; ihdr[9] = 6;
      return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(hgt).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
    };
    const B = (n, s2, e, w) => '<north>' + n + '</north><south>' + s2 + '</south><east>' + e + '</east><west>' + w + '</west>';
    const reg = (b, min, max) => '<Region><LatLonAltBox>' + b + '</LatLonAltBox><Lod><minLodPixels>' + min + '</minLodPixels><maxLodPixels>' + max + '</maxLodPixels></Lod></Region>';
    const go = (href, b, order) => '<GroundOverlay><drawOrder>' + order + '</drawOrder><Icon><href>' + href + '</href></Icon><LatLonBox>' + b + '</LatLonBox></GroundOverlay>';
    const top = B(30.2, 30.0, -86.2, -86.4);
    let pk = '<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Test mosaic</name><Folder>' + reg(top, 64, 900) + go('t/L1.png', top, 1);
    const tiles = [{ name: 't/L1.png', data: png(64, 64, [255, 0, 0, 255]) }];
    for (const [i, [n, s2]] of [[30.2, 30.1], [30.1, 30.0]].entries()) {
      for (const [j, [e, w]] of [[-86.3, -86.4], [-86.2, -86.3]].entries()) {
        pk += '<Folder>' + reg(B(n, s2, e, w), 256, -1) + go('t/L2_' + i + j + '.png', B(n, s2, e, w), 2) + '</Folder>';
        tiles.push({ name: 't/L2_' + i + j + '.png', data: png(64, 64, [0, 200, 0, 255]) });
      }
    }
    pk += '</Folder></Document></kml>';
    const ovKmz = path.join(outDir, 'mosaic.kmz');
    fs.writeFileSync(ovKmz, zip.zipMany([{ name: 'doc.kml', data: pk }, ...tiles]));
    const ovDir = path.join(outDir, 'plainkml');
    fs.mkdirSync(path.join(ovDir, 'img'), { recursive: true });
    fs.writeFileSync(path.join(ovDir, 'img', 'side scan.png'), png(40, 20, [0, 0, 255, 255]));
    fs.writeFileSync(path.join(ovDir, 'image.kml'), '<kml xmlns="http://www.opengis.net/kml/2.2"><GroundOverlay><name>Rotated</name>' +
      '<Icon><href>img/side%20scan.png</href></Icon><LatLonBox>' + B(30.15, 30.05, -86.25, -86.35) + '<rotation>30</rotation></LatLonBox></GroundOverlay></kml>');
    const ov = await win.webContents.executeJavaScript(`(async () => {
      const A = window.__app, S = A.state, sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
      const before = { n: S.waypoints.length, file: S.file, title: document.title };
      await A.loadFiles(await window.api.readFiles(${JSON.stringify([ovKmz])}), true);
      await sleep(1200);
      // level of detail counts device pixels, so a Retina (2x) screen shows the fine tiles one zoom level sooner
      const dz = Math.ceil(Math.log2(window.devicePixelRatio || 1));
      if (dz > 0) { A.map.setZoom(A.map.getZoom() - dz, { animate: false }); await sleep(1200); }
      const imgs = () => [...document.querySelectorAll('.leaflet-pane img.ov-img')].map((i) => ({ src: decodeURIComponent(i.src).split('/').pop(), w: i.naturalWidth, ok: i.src.startsWith('gpxpro-ov://') }));
      const r = { kept: S.waypoints.length === before.n && S.file === before.file && document.title === before.title, tab: S.tab,
        count: document.querySelector('#cnt-o').textContent, rows: document.querySelectorAll('#list .orow').length, far: imgs() };
      A.map.setView([30.15, -86.35], A.map.getZoom() + 3, { animate: false });
      await sleep(3000);
      r.near = imgs();
      // opacity from the panel, then a plain KML with its image beside it (a rotated one)
      const range = document.querySelector('#props input[type=range]');
      range.value = '40'; range.dispatchEvent(new Event('input'));
      r.opacity = A.map.getPane('ov' + A.overlays.list()[0].id).style.opacity;
      await A.loadFiles(await window.api.readFiles(${JSON.stringify([path.join(ovDir, 'image.kml')])}), false);
      await sleep(1200);
      const q = [...document.querySelectorAll('.leaflet-pane img.ov-img')].find((i) => /side/.test(decodeURIComponent(i.src)));
      r.quad = q ? { w: q.naturalWidth, m: /matrix3d/.test(q.style.transform) } : null;
      r.n2 = A.overlays.list().length;
      // Remove from the panel
      document.querySelector('#list .orow').click(); await sleep(50);
      [...document.querySelectorAll('#props button')].find((b) => b.textContent === 'Remove').click(); await sleep(100);
      r.afterRemove = A.overlays.list().length + '/' + document.querySelector('#cnt-o').textContent;
      return r;
    })()`);
    const far = ov.far || [], near = ov.near || [];
    const ovOk = ov.kept && ov.tab === 'o' && ov.count === '1' && ov.rows === 1 &&
      far.some((i) => i.src === 'L1.png') && far.every((i) => i.w === 64 && i.ok) &&
      near.length >= 1 && near.every((i) => /^L2_/.test(i.src) && i.w === 64) && near.some((i) => i.src === 'L2_00.png') &&
      ov.opacity === '0.4' && ov.quad && ov.quad.w === 40 && ov.quad.m && ov.n2 === 2 && ov.afterRemove === '1/1';
    console.log('  ' + (ovOk ? 'ok   ' : 'FAIL ') + 'image overlays: a tiled KMZ shows its coarse tile, then the fine tiles when zoomed in; opacity, a rotated image beside a KML, Remove; the document is untouched' +
      (ovOk ? '' : ' (' + JSON.stringify(ov) + ')'));
    failed = failed || !ovOk;
    fs.writeFileSync(path.join(outDir, 'smoke.png'), (await win.webContents.capturePage()).toPNG());
  } catch (e) {
    console.log('  FAIL exception: ' + e.message);
    failed = true;
  }
  if (errors.length) { failed = true; console.log('  FAIL page errors:\n    ' + errors.join('\n    ')); }
  console.log(failed ? 'SMOKE TEST FAILED' : 'SMOKE TEST PASSED');
  app.exit(failed ? 1 : 0);
});
