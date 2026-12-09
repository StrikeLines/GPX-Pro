// Electron main process: window, application menu, file dialogs and file I/O.
// GPX files passed on the command line are opened at startup:
//   "GPX Pro.exe" C:\path\one.gpx C:\path\two.gpx
const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const fs = require('fs');
const path = require('path');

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

const gpxArgs = (argv) => argv.filter((a) => /\.gpx$/i.test(a) && !a.startsWith('--')).map((a) => path.resolve(a));

function readFiles(paths) {
  return paths.map((p) => {
    try {
      return { path: p, name: path.basename(p), text: fs.readFileSync(p, 'utf8') };
    } catch (e) {
      return { path: p, name: path.basename(p), error: e.message };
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
  const template = [
    {
      label: '&File',
      submenu: [
        { label: 'New', accelerator: 'CmdOrCtrl+N', click: cmd('new') },
        { label: 'Open GPX…', accelerator: 'CmdOrCtrl+O', click: cmd('open') },
        { label: 'Import GPX (merge)…', accelerator: 'CmdOrCtrl+I', click: cmd('import') },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: cmd('save') },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: cmd('saveas') },
        { label: 'Export GPX…', accelerator: 'CmdOrCtrl+E', click: cmd('export') },
        { type: 'separator' },
        { role: 'quit', label: 'Exit' },
      ],
    },
    {
      label: '&Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: cmd('undo') },
        { label: 'Redo', accelerator: 'CmdOrCtrl+Y', click: cmd('redo') },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
        { type: 'separator' },
        { label: 'Select All in List', accelerator: 'CmdOrCtrl+Shift+A', click: cmd('selectall') },
        { label: 'Move to Folder…', accelerator: 'CmdOrCtrl+M', click: cmd('move-to-folder') },
        { label: 'Change Symbol…', click: cmd('change-symbol') },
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
        { label: 'About', click: () => dialog.showMessageBox(win, {
          type: 'info', title: 'About GPX Pro',
          message: 'GPX Pro ' + app.getVersion(),
          detail: 'GPX waypoint, route and track editor.\nElectron ' + process.versions.electron,
        }) },
      ],
    },
  ];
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
  win.on('closed', () => { win = null; });
}

ipcMain.handle('ready', () => {
  rendererReady = true;
  const files = readFiles(pendingFiles);
  pendingFiles = [];
  return files;
});

ipcMain.handle('open-dialog', async (_e, multi) => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Open GPX',
    properties: multi ? ['openFile', 'multiSelections'] : ['openFile'],
    filters: [{ name: 'GPX files', extensions: ['gpx'] }, { name: 'All files', extensions: ['*'] }],
  });
  return r.canceled ? [] : readFiles(r.filePaths);
});

ipcMain.handle('read-files', (_e, paths) => readFiles(paths));

ipcMain.handle('save-dialog', async (_e, defaultPath) => {
  const r = await dialog.showSaveDialog(win, {
    title: 'Save GPX',
    defaultPath: defaultPath || 'untitled.gpx',
    filters: [{ name: 'GPX files', extensions: ['gpx'] }],
  });
  return r.canceled ? null : r.filePath;
});

ipcMain.handle('write-file', (_e, filePath, text) => {
  try {
    fs.writeFileSync(filePath, text, 'utf8');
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
  app.whenReady().then(() => {
    pendingFiles = gpxArgs(process.argv.slice(1));
    buildMenu();
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
