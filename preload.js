'use strict';
// 预加载脚本：把主进程能力以受限 API 暴露给 admin 窗口
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  getStatus: () => ipcRenderer.invoke('get-status'),
  setConfig: (cfg) => ipcRenderer.invoke('set-config', cfg),
  importFiles: (projectId) => ipcRenderer.invoke('import-files', projectId || null),
  createProject: (name) => ipcRenderer.invoke('create-project', name),
  updateProject: (id, patch) => ipcRenderer.invoke('update-project', id, patch),
  deleteProject: (id) => ipcRenderer.invoke('delete-project', id),
  assignDoc: (docId, projectId) => ipcRenderer.invoke('assign-doc', docId, projectId || null),
  launchProxy: () => ipcRenderer.invoke('launch-proxy'),
  openApp: () => ipcRenderer.invoke('open-app'),
  openWeb: () => ipcRenderer.invoke('open-web'),
});
