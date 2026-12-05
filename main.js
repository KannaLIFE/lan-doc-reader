'use strict';
// Electron 主进程：管理窗口 + 内嵌文档服务器（server.js）+ 原生文件选择
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const net = require('net');

// 打包后 app.asar 只读：把文档/设置放到可写的 userData 目录
if (app.isPackaged) {
  process.env.DOCREADER_DATA_DIR = path.join(app.getPath('userData'), 'data');
}

const server = require('./server.js');

let win = null;
let translateChild = null;

function portInUse(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(true));
    s.once('listening', () => { s.close(() => resolve(false)); });
    s.listen(port, '127.0.0.1');
  });
}

function cleanupStaleTemp() {
  try {
    const tmp = app.getPath('temp');
    const cur = path.dirname(process.execPath).toLowerCase();
    const now = Date.now();
    for (const name of fs.readdirSync(tmp)) {
      if (!/^ns.*\.tmp$/i.test(name)) continue;
      const full = path.join(tmp, name);
      if (full.toLowerCase() === cur) continue; // 跳过自己所在的解压目录
      try {
        const st = fs.statSync(full);
        if (now - st.mtimeMs > 3600000) fs.rmSync(full, { recursive: true, force: true }); // 只删 1 小时前的残留
      } catch (e) { /* ignore */ }
    }
  } catch (e) { /* ignore */ }
}

function createWindow() {
  win = new BrowserWindow({
    width: 980,
    height: 720,
    minWidth: 720,
    minHeight: 520,
    title: '文档阅读器',
    backgroundColor: '#0e1116',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, 'admin', 'index.html'));
  win.on('closed', () => { win = null; });
}

async function startTranslateServer() {
  const dataDir = app.isPackaged ? path.join(app.getPath('userData'), 'data') : __dirname;
  const script = path.join(dataDir, 'translate_server.py');
  try {
    if (app.isPackaged) {
      const src = path.join(__dirname, 'translate_server.py');
      if (!fs.existsSync(script)) fs.copyFileSync(src, script);
    }
    if (!fs.existsSync(script)) return;
    if (await portInUse(8990)) return; // 已在运行则跳过，避免重复拉起
    translateChild = spawn('D:/python-venv/Scripts/pythonw.exe', [script], { detached: true, stdio: 'ignore', windowsHide: true });
    translateChild.unref();
  } catch (e) { console.error('[argos] 本地翻译服务启动失败', e.message); }
}

app.whenReady().then(() => {
  cleanupStaleTemp();
  try { fs.mkdirSync(server.status().docsDir, { recursive: true }); } catch (e) { /* ignore */ }
  server.start();
  startTranslateServer();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  try { server.stop(); } catch (e) { /* ignore */ }
  if (translateChild) { try { translateChild.kill(); } catch (e) { /* ignore */ } translateChild = null; }
});

// ---------- IPC ----------
ipcMain.handle('get-status', () => ({ ...server.status(), docs: server.docsList() }));

ipcMain.handle('set-config', (e, cfg) => {
  server.setConfig(cfg);
  return { ...server.status(), docs: server.docsList() };
});

ipcMain.handle('import-files', async (e, projectId) => {
  const r = await dialog.showOpenDialog(win, {
    title: '选择要导入的文档',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '文档', extensions: ['docx', 'md', 'txt', 'html', 'htm', 'epub', 'pdf'] }],
  });
  if (r.canceled || !r.filePaths.length) return { canceled: true };

  const dir = server.status().docsDir;
  fs.mkdirSync(dir, { recursive: true });
  const added = [];
  for (const src of r.filePaths) {
    const name = path.basename(src);
    const ext = path.extname(name);
    const base = path.basename(name, ext);
    let target = path.join(dir, name);
    let k = 1;
    while (fs.existsSync(target)) {
      target = path.join(dir, `${base} (${k})${ext}`);
      k++;
    }
    fs.copyFileSync(src, target);
    added.push(path.basename(target));
  }
  server.rescan();
  if (projectId) {
    for (const name of added) server.assignDoc(name, projectId);
  }
  return { canceled: false, added, ...server.status(), docs: server.docsList() };
});

ipcMain.handle('create-project', (e, name) => ({ projects: server.createProject(name) }));
ipcMain.handle('update-project', (e, id, patch) => ({ projects: server.updateProject(id, patch) }));
ipcMain.handle('delete-project', (e, id) => ({ projects: server.deleteProject(id) }));
ipcMain.handle('assign-doc', (e, docId, projectId) => ({ docs: server.assignDoc(docId, projectId || null) }));

ipcMain.handle('launch-proxy', () => {
  const launchPath = server.status().gateway && server.status().gateway.launchPath;
  if (!launchPath) return { ok: false, error: '未配置代理程序路径' };
  try {
    const child = spawn(launchPath, [], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('open-app', () => {
  const s = server.status();
  const host = (s.ips && s.ips[0]) || 'localhost';
  shell.openExternal(`http://${host}:${s.app.port}`);
});

ipcMain.handle('open-web', () => {
  const s = server.status();
  const host = (s.ips && s.ips[0]) || 'localhost';
  shell.openExternal(`http://${host}:${s.web.port}`);
});
