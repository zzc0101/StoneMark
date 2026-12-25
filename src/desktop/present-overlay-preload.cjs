const { contextBridge, ipcRenderer } = require('electron');

// 演示模式独立透明悬浮控制栏的最小权限 Preload 桥接
contextBridge.exposeInMainWorld('stonemarkPresentOverlay', Object.freeze({
  ready: () => ipcRenderer.invoke('d05:present-overlay-ready'),
  sendAction: (action) => ipcRenderer.invoke('d05:present-overlay-action', action),
  setLayout: (layout) => ipcRenderer.send('d05:present-overlay-layout', layout),
  onState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('d05:present-overlay-state', listener);
    return () => ipcRenderer.removeListener('d05:present-overlay-state', listener);
  },
  onCommand: (callback) => {
    const listener = (_event, command) => callback(command);
    ipcRenderer.on('d05:present-overlay-command', listener);
    return () => ipcRenderer.removeListener('d05:present-overlay-command', listener);
  },
}));
