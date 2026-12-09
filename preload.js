// Narrow, explicit bridge between the page and the main process.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  platform: process.platform,
  ready: () => ipcRenderer.invoke('ready'),
  openDialog: (multi) => ipcRenderer.invoke('open-dialog', multi),
  readFiles: (paths) => ipcRenderer.invoke('read-files', paths),
  overlayText: (source, name) => ipcRenderer.invoke('overlay-text', source, name),
  saveDialog: (defaultPath, format) => ipcRenderer.invoke('save-dialog', defaultPath, format),
  writeFile: (filePath, text, kind) => ipcRenderer.invoke('write-file', filePath, text, kind),
  setState: (s) => ipcRenderer.send('set-state', s),
  setLabels: (labels) => ipcRenderer.send('set-labels', labels),
  pathForFile: (file) => webUtils.getPathForFile(file),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, name) => cb(name)),
  onOpenFiles: (cb) => ipcRenderer.on('open-files', (_e, files) => cb(files)),
});
