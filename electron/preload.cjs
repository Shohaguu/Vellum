const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('vellumDesktop', {
  isElectron: true,
  platform: process.platform,
});
