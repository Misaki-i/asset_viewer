const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('assetViewerBatch', {
  status: () => ipcRenderer.invoke('bundle-batch:status'),
  pick: () => ipcRenderer.invoke('bundle-batch:pick'),
  cancel: () => ipcRenderer.invoke('bundle-batch:cancel'),
  reveal: () => ipcRenderer.invoke('bundle-batch:reveal'),
});

contextBridge.exposeInMainWorld('assetViewerFavorites', {
  exportFolder: (format) => ipcRenderer.invoke('favorites:export-folder', format),
});
