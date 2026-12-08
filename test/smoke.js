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

  // selecting waypoints on the map: a click on the dot, just beside it, or on its name label
  A.run('zoomall'); await sleep(900);
  const mapClick = (cp) => A.map.fire('click', { latlng: A.map.containerPointToLatLng(cp), containerPoint: cp, originalEvent: {} });
  const opened = (w) => S.sel.size === 1 && S.sel.has('w:' + w.id) && /Waypoint/.test(document.querySelector('#props h3').textContent) &&
    document.querySelector('#props .field input').value === w.name && document.querySelector('#list .row.sel .nm').textContent === w.name;
  mapClick(A.map.latLngToContainerPoint([S.waypoints[1].lat, S.waypoints[1].lon]).add([5, -4])); await sleep(50);
  check('a click just beside a waypoint selects it and opens it in the panel', opened(S.waypoints[1]));
  check('the panel shows no stray "null" for a waypoint without a time', !S.waypoints[1].time && !/null/.test(document.querySelector('#props').textContent));
  mapClick(L.point(5, 5)); await sleep(50);
  check('a click on empty map clears the selection', S.sel.size === 0);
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
  check('right-clicking a waypoint selects it and opens Copy / Edit / Delete', !!cm && S.sel.size === 1 && S.sel.has('w:' + S.waypoints[0].id) &&
    [...cm.querySelectorAll('.ctx-item')].map((b) => b.firstChild.textContent).join() === 'Copy,Edit,Delete' && cm.textContent.includes(S.waypoints[0].name));
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  check('Esc closes the menu and keeps the selection', !document.querySelector('#ctxmenu') && S.sel.size === 1);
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
    const log = await win.webContents.executeJavaScript(STEPS);
    log.forEach((l) => console.log('  ' + l));
    failed = log.some((l) => l.startsWith('FAIL'));
    const written = fs.readFileSync(path.join(outDir, 'smoke-out.gpx'), 'utf8');
    console.log('  ' + (written.includes('<rtept') && written.includes('<trkpt') ? 'ok   ' : 'FAIL ') + 'saved file contains route and track points');
    const { Menu } = require('electron');
    const item = (t) => Menu.getApplicationMenu().getMenuItemById('labels-' + t).checked;
    const menuOk = item('w') === false && item('r') === true && item('t') === true;
    console.log('  ' + (menuOk ? 'ok   ' : 'FAIL ') + 'View menu check marks follow the label settings');
    failed = failed || !menuOk;
    const menuItems = (label) => (Menu.getApplicationMenu().items.find((m) => m.label.replace('&', '') === label) || { submenu: { items: [] } }).submenu.items.map((i) => i.label);
    const createOk = ['Waypoint', 'Route', 'Track'].every((l) => menuItems('Create New').includes(l)) && !menuItems('Tools').some((l) => /New/.test(l));
    console.log('  ' + (createOk ? 'ok   ' : 'FAIL ') + 'Create New menu holds Waypoint, Route and Track');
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
    const routeOk = rm.startsWith(at.key + '|Route:') && /Copy.*Edit.*Delete/.test(rm);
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
    fs.writeFileSync(path.join(outDir, 'smoke.png'), (await win.webContents.capturePage()).toPNG());
  } catch (e) {
    console.log('  FAIL exception: ' + e.message);
    failed = true;
  }
  if (errors.length) { failed = true; console.log('  FAIL page errors:\n    ' + errors.join('\n    ')); }
  console.log(failed ? 'SMOKE TEST FAILED' : 'SMOKE TEST PASSED');
  app.exit(failed ? 1 : 0);
});
