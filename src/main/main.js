'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, protocol, net, clipboard } = require('electron');
const { pathToFileURL } = require('url');
const fs = require('fs');
const path = require('path');
const log = require('./logger');
const cfgmod = require('./config');
const setup = require('./engine-setup');
const { Emulator } = require('./qemu');
const adb = require('./adb');
const { SOURCES } = require('./sources');

const isWin = process.platform === 'win32';
let win = null;

// 自定义协议：ES 模块在 file:// 下会被 CORS 拦掉，必须走一个真正的 origin
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

const RENDERER_ROOT = path.join(__dirname, '../renderer');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function handleAppProtocol() {
  protocol.handle('app', async (request) => {
    const u = new URL(request.url);
    const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
    const target = path.normalize(path.join(RENDERER_ROOT, rel || 'index.html'));
    if (!target.startsWith(RENDERER_ROOT)) {
      return new Response('forbidden', { status: 403 });
    }
    // 必须显式给 MIME：ES 模块对 Content-Type 有强校验。
    // 用 fs 读而不是 net.fetch：打包后文件在 app.asar 里，网络栈读不进去。
    const mime = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
    try {
      const buf = await fs.promises.readFile(target);
      return new Response(buf, {
        status: 200,
        headers: { 'Content-Type': mime, 'Content-Length': String(buf.length), 'Cache-Control': 'no-cache' },
      });
    } catch (e) {
      log.warn('app', `读取 ${rel} 失败：${e.message}`);
      return new Response('not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
    }
  });
}
const emu = new Emulator();
let lastStatus = { state: 'idle' };

/* --------------------------------- 窗口 --------------------------------- */
function createWindow() {
  const cfg = cfgmod.get();
  const bounds = (cfg.ui.rememberWindow && cfg.ui.winBounds) || { width: 1280, height: 860 };

  win = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 1040,
    minHeight: 700,
    frame: false,
    transparent: false,
    backgroundColor: '#F2F2F7',
    show: false,
    title: 'Android Pad 模拟器',
    icon: path.join(__dirname, '../../assets/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  win.webContents.on('console-message', (e, level, message, line, sourceId) => {
    let lv = level; let msg = message; let src = sourceId; let ln = line;
    if (level && typeof level === 'object') {
      lv = level.level === 'error' ? 3 : level.level === 'warning' ? 2 : 1;
      msg = level.message; src = level.sourceId; ln = level.lineNumber;
    }
    if (lv >= 2) log.warn('renderer', `${msg} (${String(src).split('/').pop()}:${ln})`);
  });
  win.webContents.on('render-process-gone', (e, d) => log.error('renderer', `渲染进程异常退出：${d.reason}`));

  Menu.setApplicationMenu(null);
  win.loadURL('app://local/index.html');

  win.once('ready-to-show', () => {
    win.show();
    if (!cfg.setupDone) win.webContents.send('ui:open-wizard');
    if (process.env.CP_SHOT_JS) {
      setTimeout(() => {
        win.webContents.executeJavaScript(process.env.CP_SHOT_JS)
          .then((r) => log.info('dbg', 'JS -> ' + JSON.stringify(r)))
          .catch((e) => log.error('dbg', 'JS 失败 -> ' + e.message));
      }, 900);
    }
    if (process.env.CP_SHOT) {
      setTimeout(async () => {
        try {
          const img = await win.webContents.capturePage();
          fs.writeFileSync(process.env.CP_SHOT, img.toPNG());
        } catch (e) { console.error(e); }
        app.quit();
      }, Number(process.env.CP_SHOT_DELAY || 2600));
    }
  });

  win.on('close', () => {
    try {
      const b = win.getBounds();
      cfgmod.save({ ui: { winBounds: b } });
    } catch (_) { /* ignore */ }
  });

  win.on('closed', () => { win = null; });

  ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'].forEach((ev) => {
    win.on(ev, () => win.webContents.send('ui:window-state', { maximized: win.isMaximized() }));
  });
}

/* ------------------------------- 工具函数 ------------------------------- */
function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

log.on((rec) => send('log:line', rec));

function progressSender(taskId) {
  let last = 0;
  return (p) => {
    const now = Date.now();
    if (now - last < 200 && p.percent < 100) return;
    last = now;
    send('task:progress', { taskId, ...p });
  };
}

async function runTask(taskId, fn) {
  try {
    const result = await fn();
    send('task:done', { taskId, ok: true, result });
    return { ok: true, result };
  } catch (e) {
    log.error('task', `${taskId} 失败：${e.message}`);
    send('task:done', { taskId, ok: false, error: e.message });
    return { ok: false, error: e.message };
  }
}

/* --------------------------------- IPC --------------------------------- */
function registerIpc() {
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    root: cfgmod.P.root,
    platform: process.platform,
    isWin,
    electron: process.versions.electron,
    images: SOURCES.images.map((i) => ({ id: i.id, name: i.name, android: i.android, desc: i.desc, size: i.size })),
    qemuSource: SOURCES.qemu.urls[0],
    adbSource: SOURCES.adb.urls[0],
  }));

  ipcMain.handle('config:get', () => cfgmod.get());
  ipcMain.handle('config:save', (e, patch) => cfgmod.save(patch));

  ipcMain.handle('setup:status', () => setup.status());

  ipcMain.handle('setup:qemu', () => runTask('qemu', () => setup.installQemu(progressSender('qemu'), {})));
  ipcMain.handle('setup:qemu-file', (e, file) => runTask('qemu', () => setup.installQemuFromFile(file)));
  ipcMain.handle('setup:adb', () => runTask('adb', () => setup.installAdb(progressSender('adb'), {})));
  ipcMain.handle('setup:image', (e, sourceId) => runTask('image', () => setup.downloadImage(sourceId, progressSender('image'), {})));
  ipcMain.handle('setup:local-image', (e, file) => setup.useLocalImage(file));

  ipcMain.handle('setup:create-disk', () => runTask('disk', async () => {
    const qemu = emu.resolveQemu();
    if (!qemu) throw new Error('请先安装虚拟机引擎');
    const disk = await emu.ensureDisk(qemu, cfgmod.get().perf.diskSizeGB || 32);
    return { disk };
  }));

  ipcMain.handle('setup:finish', () => {
    cfgmod.save({ setupDone: true });
    return true;
  });

  ipcMain.handle('engine:start', (e, opts) => runTask('boot', async () => {
    const info = await emu.start(opts || {});
    adb.setPort(info.adbPort);
    return info;
  }));
  ipcMain.handle('engine:stop', () => runTask('boot', () => emu.stop()));
  ipcMain.handle('engine:status', () => ({ ...lastStatus, vncPort: emu.info.vncPort, adbPort: emu.info.adbPort, wsPort: emu.info.wsPort }));
  ipcMain.handle('engine:key', (e, name) => emu.sendKey(name));
  ipcMain.handle('engine:text', (e, text) => emu.sendText(text));
  ipcMain.handle('engine:snapshot', (e, { action, tag }) => (action === 'save' ? emu.saveSnapshot(tag) : emu.loadSnapshot(tag)));

  /* 画面方向：锁定 Android 的旋转，横屏是平板默认 */
  const lockOrientation = async (o) => {
    const mode = o || cfgmod.get().device.orientation || 'landscape';
    if (!emu.info.adbPort) return { ok: false, error: '虚拟机未运行' };
    try {
      await adb.shell('settings put system accelerometer_rotation 0', { timeout: 12000 });
      // 0 = 0°（横置原生方向）；1 = 90°，用于竖屏
      await adb.shell(`settings put system user_rotation ${mode === 'portrait' ? 1 : 0}`, { timeout: 12000 });
      // sys.orientation 只读的服务层缓存，杀掉 SystemUI 让它按新方向重绘
      await adb.shell('su -c "killall com.android.systemui" || killall com.android.systemui', { timeout: 15000 });
      log.info('device', `画面方向已锁定：${mode === 'portrait' ? '竖屏' : '横屏'}`);
      return { ok: true, orientation: mode };
    } catch (e) {
      log.warn('device', '锁定画面方向失败：' + e.message);
      return { ok: false, error: e.message };
    }
  };
  ipcMain.handle('device:orientation', (e, o) => (o ? lockOrientation(o) : { orientation: cfgmod.get().device.orientation || 'landscape' }));

  ipcMain.handle('engine:accels', async () => {
    const qemu = emu.resolveQemu();
    if (!qemu) return { whpx: false, hax: false, raw: '' };
    return emu.detectAccels(qemu);
  });

  ipcMain.handle('engine:adopt-external', async (e, addr) => {
    const port = String(addr).split(':').pop();
    adb.setPort(port);
    const ok = await adb.connect(port);
    const ready = await adb.isAndroidReady(port);
    return { ok, ready };
  });

  /* ------------------------------- adb ------------------------------- */
  ipcMain.handle('adb:status', async () => ({ hasAdb: adb.hasAdb(), connected: await adb.isAndroidReady(emu.info.adbPort) }));
  ipcMain.handle('adb:connect', async () => {
    const ok = await adb.connect(emu.info.adbPort);
    const ready = await adb.isAndroidReady(emu.info.adbPort);
    return { ok, ready };
  });
  ipcMain.handle('adb:props', () => adb.deviceProps());
  ipcMain.handle('adb:keycode', (e, code) => adb.keyevent(code));
  ipcMain.handle('adb:tap', (e, { x, y }) => adb.tap(x, y));
  ipcMain.handle('adb:hold', (e, { x, y, down }) => adb.touchHold(x, y, down));

  /* ------------------------------- 应用 ------------------------------- */
  ipcMain.handle('apps:list', () => runTask('apps', () => adb.listPackages()));
  ipcMain.handle('apps:install', (e, files) => runTask('apps', async () => {
    const results = [];
    for (const f of files) {
      log.info('apps', `安装 ${f}`);
      const r = await adb.install(f);
      results.push({ file: path.basename(f), ...r });
    }
    return results;
  }));
  ipcMain.handle('apps:uninstall', (e, pkg) => runTask('apps', () => adb.uninstall(pkg)));
  ipcMain.handle('apps:launch', (e, pkg) => runTask('apps', () => adb.launch(pkg)));
  ipcMain.handle('apps:stop', (e, pkg) => runTask('apps', () => adb.forceStop(pkg)));
  ipcMain.handle('apps:clear', (e, pkg) => runTask('apps', () => adb.clearData(pkg)));

  ipcMain.handle('apps:export-data', (e, pkg) => runTask('data', async () => {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const out = path.join(cfgmod.P.backups, `${pkg}-${stamp}.tar.gz`);
    return adb.exportAppData(pkg, out);
  }));

  ipcMain.handle('apps:import-data', (e, { pkg, file }) => runTask('data', () => adb.importAppData(pkg, file)));

  /* ------------------------------- 数据 ------------------------------- */
  ipcMain.handle('data:backup', () => runTask('data', async () => {
    if (!fs.existsSync(cfgmod.P.diskFile)) throw new Error('还没有虚拟磁盘');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const out = path.join(cfgmod.P.backups, `disk-${stamp}.qcow2`);
    send('task:progress', { taskId: 'data', percent: 5, text: '正在复制虚拟磁盘…' });
    if (emu.proc) await emu.stop();
    fs.copyFileSync(cfgmod.P.diskFile, out);
    return { path: out, size: fs.statSync(out).size };
  }));

  ipcMain.handle('data:restore', (e, file) => runTask('data', async () => {
    if (emu.proc) await emu.stop();
    if (fs.existsSync(cfgmod.P.diskFile)) fs.copyFileSync(cfgmod.P.diskFile, cfgmod.P.diskBak);
    fs.copyFileSync(file, cfgmod.P.diskFile);
    return { ok: true };
  }));

  /* ------------------------------- 截图 ------------------------------- */
  ipcMain.handle('shot:capture', () => runTask('shot', async () => {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const out = path.join(cfgmod.P.screenshots, `shot-${stamp}.png`);
    await adb.screenshot(out);
    return { path: out };
  }));

  /* ------------------------------- 系统 ------------------------------- */
  ipcMain.handle('dialog:open', async (e, opts) => {
    const r = await dialog.showOpenDialog(win, opts || { properties: ['openFile'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('shell:open', (e, target) => shell.openPath(target));

  /* 迅雷接力：把下载地址转成 thunder:// 交给迅雷客户端（保留，作为内置引擎之外的备选） */
  const thunderOf = (url) => 'thunder://' + Buffer.from('AA' + url + 'ZZ').toString('base64');
  ipcMain.handle('setup:thunder', (e, id) => {
    const img = SOURCES.images.find((i) => i.id === id);
    const url = id === 'qemu' ? SOURCES.qemu.urls[0] : (img || SOURCES.images[0]).urls[0];
    return { url, thunder: thunderOf(url), name: id === 'qemu' ? SOURCES.qemu.fileName : (img || SOURCES.images[0]).fileName };
  });
  ipcMain.handle('shell:url', (e, url) => {
    const u = String(url || '');
    // 只放行 thunder 与 http(s)，其它协议一律拒绝
    if (!/^(thunder|https?):/i.test(u)) return { ok: false, error: '协议不受支持' };
    return shell.openExternal(u).then(() => ({ ok: true })).catch((err) => ({ ok: false, error: err.message }));
  });
  ipcMain.handle('clipboard:write', (e, text) => { clipboard.writeText(String(text || '')); return true; });
  ipcMain.handle('shell:show', (e, target) => shell.showItemInFolder(target));
  ipcMain.handle('win:min', () => win && win.minimize());
  ipcMain.handle('win:max', () => { if (!win) return; win.isMaximized() ? win.unmaximize() : win.maximize(); });
  ipcMain.handle('win:close', () => win && win.close());
  ipcMain.handle('win:fullscreen', () => { if (win) win.setFullScreen(!win.isFullScreen()); });

  let orientationDone = false;
  emu.on('status', (s) => {
    lastStatus = s;
    send('engine:status', s);
    if (s.state !== 'running') orientationDone = false;
    if (s.state === 'running' && s.androidReady && !orientationDone) {
      orientationDone = true;
      // 开机后给系统一点时间初始化显示服务，再锁方向
      setTimeout(() => { lockOrientation().catch(() => {}); }, 4000);
    }
  });
}

/* -------------------------------- 启动 -------------------------------- */
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });

  app.whenReady().then(() => {
    handleAppProtocol();
    cfgmod.ensureDirs();
    cfgmod.load();
    log.info('app', `数据目录：${cfgmod.P.root}`);
    registerIpc();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', async () => {
    try { await emu.stop(); } catch (_) { /* ignore */ }
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', async () => {
    try { await emu.stop(); } catch (_) { /* ignore */ }
  });
}
