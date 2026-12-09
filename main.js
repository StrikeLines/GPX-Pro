// Electron main process: window, application menu, file dialogs and file I/O.
// GPX files (and the other supported formats, see FORMATS) passed on the command line are opened at startup:
//   "GPX Pro.exe" C:\path\one.gpx C:\path\two.gpx
const { app, BrowserWindow, Menu, dialog, ipcMain, shell, protocol, net } = require('electron');
const fs = require('fs');
const path = require('path');
const zip = require('./src/zip');

const isMac = process.platform === 'darwin';
let win = null;
let dirty = false;
let rendererReady = false;
let pendingFiles = [];

// The program was called "GPX Workbench" before 1.5.0. Its settings are kept in Local Storage inside the
// per-user data folder, which Electron names after the product. Electron creates the new folder itself at
// startup, so the test is whether GPX Pro has any Local Storage yet; if not, copy the old one across.
// This must run before the app is ready, i.e. before Chromium opens the profile.
(function migrateOldSettings() {
  try {
    const newStore = path.join(app.getPath('userData'), 'Local Storage');
    const oldStore = path.join(app.getPath('appData'), 'GPX Workbench', 'Local Storage');
    if (!fs.existsSync(newStore) && fs.existsSync(oldStore)) {
      fs.cpSync(oldStore, newStore, { recursive: true });
    }
  } catch (e) { /* not fatal: the program starts with default settings */ }
})();

// Readable file types. GPX and KML go to the page as text (KMZ is unzipped here); the binary chartplotter
// formats go as bytes and are decoded by src/formats.js in the page.
const FORMATS = { gpx: 'gpx', kml: 'kml', kmz: 'kml', adm: 'adm', usr: 'usr', hwr: 'hwr', ht: 'ht' };
const formatOf = (p) => FORMATS[path.extname(p).slice(1).toLowerCase()];
const gpxArgs = (argv) => argv.filter((a) => formatOf(a) && !a.startsWith('--')).map((a) => path.resolve(a));

// ---------------------------------------------------------------- image overlays (KML / KMZ)
// Every KML or KMZ that is read becomes an overlay source. Its images (and NetworkLinked KML files) are
// served to the page as gpxpro-ov://<source id>/<path inside the KMZ, or below the KML's folder>, read from
// disk only when the map shows them, so image pyramids of many hundreds of MB open at once.
const OV_SCHEME = 'gpxpro-ov';
protocol.registerSchemesAsPrivileged([{ scheme: OV_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const ovSources = new Map(); // id -> { kind: 'zip', file, entries } | { kind: 'dir', root } | { kind: 'mem', files: Map }
let ovNext = 1;
const OV_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp',
  tif: 'image/tiff', tiff: 'image/tiff', kml: 'application/vnd.google-earth.kml+xml' };

function addOvSource(src) {
  const id = 's' + ovNext++;
  ovSources.set(id, src);
  return id;
}

/** Bytes of `name` (a path inside the source, '/' separated) or null. Files outside a KML's folder are not served. */
async function ovRead(id, name) {
  const src = ovSources.get(id);
  if (!src || !OV_TYPES[path.extname(name).slice(1).toLowerCase()]) return null;
  if (src.kind === 'zip') {
    const e = src.entries.get(name) || [...src.entries.values()].find((x) => x.name.toLowerCase() === name.toLowerCase());
    return e ? zip.readEntry(src.file, e) : null;
  }
  if (src.kind === 'mem') return src.files.get(name) || null;
  const full = path.resolve(src.root, name);
  if (full !== src.root && !full.startsWith(src.root + path.sep)) return null;
  try { return await fs.promises.readFile(full); } catch (e) { return null; }
}

function serveOverlays() {
  protocol.handle(OV_SCHEME, async (req) => {
    try {
      const u = new URL(req.url);
      const name = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
      const data = await ovRead(u.hostname, name);
      if (!data) return new Response('Not found', { status: 404 });
      return new Response(data, { headers: { 'content-type': OV_TYPES[path.extname(name).slice(1).toLowerCase()] } });
    } catch (e) {
      return new Response(String(e.message), { status: 500 });
    }
  });
}

// Text of a KML that an overlay links to: inside its own source, or on the web (a .kmz there becomes a new source).
ipcMain.handle('overlay-text', async (_e, id, name) => {
  if (/^https?:\/\//i.test(name)) {
    const r = await net.fetch(name);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.readUInt32LE(0) === 0x04034b50) {
      const files = new Map(zip.unzip(buf).map((e) => [e.name, e.data]));
      const main = zip.mainKmlName(files);
      return { source: addOvSource({ kind: 'mem', files }), base: main, text: files.get(main).toString('utf8') };
    }
    return { text: buf.toString('utf8') };
  }
  if (/\.kmz$/i.test(name)) { // a KMZ next to the KML (folder sources only)
    const src = ovSources.get(id);
    if (!src || src.kind !== 'dir') throw new Error('Not found: ' + name);
    const file = path.resolve(src.root, name);
    if (!file.startsWith(src.root + path.sep)) throw new Error('Not found: ' + name);
    const entries = zip.indexZip(file), main = zip.mainKmlName(entries);
    return { source: addOvSource({ kind: 'zip', file, entries }), base: main, text: zip.readEntrySync(file, entries.get(main)).toString('utf8') };
  }
  const data = await ovRead(id, name);
  if (!data) throw new Error('Not found: ' + name);
  return { text: data.toString('utf8') };
});

function readFiles(paths) {
  return paths.map((p) => {
    const base = { path: p, name: path.basename(p), format: formatOf(p) || 'gpx' };
    try {
      if (/\.kmz$/i.test(p)) {
        const entries = zip.indexZip(p), main = zip.mainKmlName(entries);
        return Object.assign(base, { text: zip.readEntrySync(p, entries.get(main)).toString('utf8'),
          source: addOvSource({ kind: 'zip', file: p, entries }), base: main });
      }
      if (base.format === 'kml') {
        return Object.assign(base, { text: fs.readFileSync(p, 'utf8'), source: addOvSource({ kind: 'dir', root: path.dirname(path.resolve(p)) }),
          base: path.basename(p) });
      }
      if (base.format === 'gpx') return Object.assign(base, { text: fs.readFileSync(p, 'utf8') });
      return Object.assign(base, { data: new Uint8Array(fs.readFileSync(p)) });
    } catch (e) {
      return Object.assign(base, { error: e.message });
    }
  });
}

function sendFiles(paths) {
  if (!paths.length) return;
  if (win && rendererReady) win.webContents.send('open-files', readFiles(paths));
  else pendingFiles = pendingFiles.concat(paths);
}

const cmd = (name) => () => win && win.webContents.send('menu', name);

function buildMenu() {
  const about = () => dialog.showMessageBox(win, {
    type: 'info', title: 'About GPX Pro',
    message: 'GPX Pro ' + app.getVersion(),
    detail: 'GPX waypoint, route and track editor.\nElectron ' + process.versions.electron,
  });
  let template = [
    {
      label: '&File',
      submenu: [
        { label: 'New', accelerator: 'CmdOrCtrl+N', click: cmd('new') },
        { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: cmd('open') },
        { label: 'Import (merge)…', accelerator: 'CmdOrCtrl+I', click: cmd('import') },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: cmd('save') },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: cmd('saveas') },
        { label: 'Export…', accelerator: 'CmdOrCtrl+E', click: cmd('export') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit', label: 'Exit' },
      ],
    },
    {
      label: '&Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: cmd('undo') },
        { label: 'Redo', accelerator: isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y', click: cmd('redo') },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
        { type: 'separator' },
        { label: 'Select All in List', accelerator: 'CmdOrCtrl+Shift+A', click: cmd('selectall') },
        { label: 'Move to Folder…', accelerator: 'CmdOrCtrl+M', click: cmd('move-to-folder') },
        { label: 'Change Symbol…', click: cmd('change-symbol') },
        { label: 'Change Line Colour…', click: cmd('change-color') },
        { label: 'Delete Selected', click: cmd('delete') },
      ],
    },
    {
      label: '&New',
      submenu: [
        { label: 'Waypoint', accelerator: 'F2', click: cmd('tool-waypoint') },
        { label: 'Route', accelerator: 'F3', click: cmd('tool-route') },
        { label: 'Track', accelerator: 'F4', click: cmd('tool-track') },
        { type: 'separator' },
        { label: 'Waypoint from Coordinates…', click: cmd('wpt-coords') },
        { type: 'separator' },
        { label: 'Waypoint Folder', accelerator: 'CmdOrCtrl+Shift+N', click: cmd('new-folder') },
      ],
    },
    {
      label: '&Tools',
      submenu: [
        { label: 'Select / Edit', accelerator: 'F1', click: cmd('tool-select') },
        { label: 'Box Select (on / off)', accelerator: 'F8', click: cmd('tool-box') },
        { label: 'Survey Grid…', accelerator: 'F5', click: cmd('tool-grid') },
        { label: 'Measure Line', accelerator: 'F6', click: cmd('tool-line') },
        { label: 'Measure Area (Polygon)', accelerator: 'F7', click: cmd('tool-polygon') },
      ],
    },
    {
      label: '&Convert',
      submenu: [
        { label: 'Track → Route…', click: cmd('trk2rte') },
        { label: 'Route → Track', click: cmd('rte2trk') },
        { type: 'separator' },
        { label: 'Waypoints → Route', click: cmd('wpt2rte') },
        { label: 'Route Points → Waypoints', click: cmd('rte2wpt') },
        { type: 'separator' },
        { label: 'Reverse Direction', click: cmd('reverse') },
        { label: 'Simplify Track…', click: cmd('simplify') },
        { label: 'Join Track Segments', click: cmd('join') },
      ],
    },
    {
      label: '&View',
      submenu: [
        { label: 'Zoom to All Data', accelerator: 'CmdOrCtrl+0', click: cmd('zoomall') },
        { label: 'Add Custom Map Layer…', click: cmd('addlayer') },
        { type: 'separator' },
        { id: 'labels-w', label: 'Waypoint Labels', type: 'checkbox', checked: true, accelerator: 'CmdOrCtrl+1', click: cmd('labels-w') },
        { id: 'labels-r', label: 'Route Labels', type: 'checkbox', checked: true, accelerator: 'CmdOrCtrl+2', click: cmd('labels-r') },
        { id: 'labels-t', label: 'Track Labels', type: 'checkbox', checked: true, accelerator: 'CmdOrCtrl+3', click: cmd('labels-t') },
        { label: 'Show / Hide All Labels', accelerator: 'CmdOrCtrl+L', click: cmd('labels-all') },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'reload' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: '&Help',
      submenu: [
        { label: 'Quick Help', click: cmd('help') },
        isMac ? null : { label: 'About', click: about },
      ].filter(Boolean),
    },
  ];
  if (isMac) {
    // the application menu (About, Hide, Quit) and the Window menu that every Mac program has
    template.unshift({
      label: app.name,
      submenu: [
        { label: 'About GPX Pro', click: about },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    });
    template.splice(template.length - 1, 0, { role: 'windowMenu' });
    // Windows menu mnemonics (&File) mean nothing on a Mac
    template = template.map((m) => (m.label ? Object.assign({}, m, { label: m.label.replace(/&/g, '') }) : m));
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: 'GPX Pro',
    backgroundColor: '#1d2126',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, 'src', 'index.html'));

  // Links in map attributions open in the system browser, never in the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  win.on('close', (e) => {
    if (!dirty) return;
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Discard changes', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      title: 'Unsaved changes',
      message: 'You have unsaved changes. Close without saving?',
    });
    if (choice === 1) e.preventDefault();
  });
  win.on('closed', () => { win = null; rendererReady = false; });
}

ipcMain.handle('ready', () => {
  rendererReady = true;
  const files = readFiles(pendingFiles);
  pendingFiles = [];
  return files;
});

ipcMain.handle('open-dialog', async (_e, multi) => {
  const r = await dialog.showOpenDialog(win, {
    title: multi ? 'Import' : 'Open',
    properties: multi ? ['openFile', 'multiSelections'] : ['openFile'],
    filters: [
      { name: 'All supported files', extensions: Object.keys(FORMATS) },
      { name: 'GPX files', extensions: ['gpx'] },
      { name: 'Google Earth KML / KMZ', extensions: ['kml', 'kmz'] },
      { name: 'Garmin chartplotter ADM', extensions: ['adm'] },
      { name: 'Lowrance / Simrad USR', extensions: ['usr'] },
      { name: 'Humminbird HWR / HT', extensions: ['hwr', 'ht'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  return r.canceled ? [] : readFiles(r.filePaths);
});

ipcMain.handle('read-files', (_e, paths) => readFiles(paths));

const SAVE_FILTERS = {
  gpx: [{ name: 'GPX files', extensions: ['gpx'] }],
  kml: [{ name: 'Google Earth KML', extensions: ['kml'] }],
  kmz: [{ name: 'Google Earth KMZ', extensions: ['kmz'] }],
};
ipcMain.handle('save-dialog', async (_e, defaultPath, format) => {
  const r = await dialog.showSaveDialog(win, {
    title: format === 'kml' || format === 'kmz' ? 'Export ' + format.toUpperCase() : 'Save GPX',
    defaultPath: defaultPath || 'untitled.gpx',
    filters: SAVE_FILTERS[format] || SAVE_FILTERS.gpx,
  });
  return r.canceled ? null : r.filePath;
});

ipcMain.handle('write-file', (_e, filePath, text, kind) => {
  try {
    if (kind === 'kmz') fs.writeFileSync(filePath, zip.zipOne('doc.kml', text)); // KMZ: the KML zipped as doc.kml
    else fs.writeFileSync(filePath, text, 'utf8');
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// The renderer owns the label settings; keep the View menu check marks in step with it.
ipcMain.on('set-labels', (_e, labels) => {
  const menu = Menu.getApplicationMenu();
  for (const t of ['w', 'r', 't']) {
    const item = menu && menu.getMenuItemById('labels-' + t);
    if (item) item.checked = !!labels[t];
  }
});

ipcMain.on('set-state', (_e, s) => {
  dirty = !!s.dirty;
  if (win) win.setTitle((s.dirty ? '*' : '') + (s.file ? path.basename(s.file) : 'Untitled') + ' - GPX Pro');
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    sendFiles(gpxArgs(argv.slice(1)));
  });
  // macOS hands over files opened from Finder or dropped on the Dock icon with this event, not on the
  // command line; when the program is being started by it, the event comes before the app is ready.
  app.on('open-file', (e, filePath) => {
    e.preventDefault();
    if (!formatOf(filePath)) return;
    if (app.isReady() && !win) { pendingFiles.push(filePath); createWindow(); return; }
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
    sendFiles([filePath]);
  });
  app.whenReady().then(() => {
    serveOverlays();
    pendingFiles = pendingFiles.concat(gpxArgs(process.argv.slice(1)));
    buildMenu();
    createWindow();
  });
  // On a Mac the program stays in the Dock with no window open; clicking its icon opens a new one.
  app.on('window-all-closed', () => { if (!isMac) app.quit(); });
  app.on('activate', () => { if (!win && app.isReady()) createWindow(); });
}
