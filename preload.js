// Narrow, explicit bridge between the page and the main process.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  ready: () => ipcRenderer.invoke('ready'),
  openDialog: (multi) => ipcRenderer.invoke('open-dialog', multi),
  readFiles: (paths) => ipcRenderer.invoke('read-files', paths),
  saveDialog: (defaultPath) => ipcRenderer.invoke('save-dialog', defaultPath),
  writeFile: (filePath, text) => ipcRenderer.invoke('write-file', filePath, text),
  setState: (s) => ipcRenderer.send('set-state', s),
  setLabels: (labels) => ipcRenderer.send('set-labels', labels),
  pathForFile: (file) => webUtils.getPathForFile(file),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, name) => cb(name)),
  onOpenFiles: (cb) => ipcRenderer.on('open-files', (_e, files) => cb(files)),
});
