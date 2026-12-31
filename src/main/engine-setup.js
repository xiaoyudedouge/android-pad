'use strict';
/**
 * 引擎初始化：下载并安装 QEMU、platform-tools(adb)、系统镜像
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const log = require('./logger');
const { download } = require('./download');
const unzip = require('./unzip');
const { SOURCES, getImage } = require('./sources');
const { P, get, save } = require('./config');

const isWin = process.platform === 'win32';

/** 下载线程数：跟随设置，范围收在 1–32 */
function dlThreads() {
  const n = Number((get().download || {}).threads) || 16;
  return Math.max(1, Math.min(32, n));
}

function qemuExe() { return path.join(P.qemuDir, isWin ? 'qemu-system-x86_64.exe' : 'qemu-system-x86_64'); }
function adbExe() { return path.join(P.adbDir, isWin ? 'adb.exe' : 'adb'); }

function status() {
  const cfg = get();
  const img = cfg.system.imagePath && fs.existsSync(cfg.system.imagePath) ? cfg.system.imagePath : null;
  return {
    qemu: fs.existsSync(qemuExe()),
    adb: fs.existsSync(adbExe()),
    image: !!img,
    imagePath: img,
    disk: fs.existsSync(P.diskFile),
    diskSize: fs.existsSync(P.diskFile) ? fs.statSync(P.diskFile).size : 0,
    installed: !!cfg.system.installed,
    qemuDir: P.qemuDir,
    adbDir: P.adbDir,
    root: P.root,
    images: SOURCES.images.map((i) => ({ id: i.id, name: i.name, android: i.android, desc: i.desc, size: i.size })),
    sourceId: cfg.system.sourceId,
    imageUrls: SOURCES.images.reduce((a, i) => { a[i.id] = i.urls[0]; return a; }, {}),
    threads: dlThreads(),
  };
}

/* ------------------------------- QEMU ------------------------------- */
async function installQemu(onProgress, token) {
  if (fs.existsSync(qemuExe())) return { ok: true, skipped: true };
  fs.mkdirSync(P.downloads, { recursive: true });
  const dest = path.join(P.downloads, SOURCES.qemu.fileName);
  if (!fs.existsSync(dest) || fs.statSync(dest).size < SOURCES.qemu.minSize) {
    await download({ urls: SOURCES.qemu.urls, dest, minSize: SOURCES.qemu.minSize, onProgress, token, threads: dlThreads() });
  }
  log.info('setup', `QEMU 安装包就绪：${dest}`);

  if (!isWin) throw new Error('当前平台不是 Windows，无法安装 QEMU 安装包');

  fs.mkdirSync(P.qemuDir, { recursive: true });
  // NSIS 静默安装：/S 静默，/D= 必须是最后一个参数且不能加引号
  const args = ['/S', `/D=${P.qemuDir}`];
  log.info('setup', `静默安装 QEMU -> ${P.qemuDir}`);
  await new Promise((resolve) => {
    const child = execFile(dest, args, { timeout: 15 * 60 * 1000, windowsHide: true }, () => resolve());
    child.on('error', () => resolve());
  });

  // QEMU 的安装包默认按“整机安装”做，没提权时会静默失败 —— 再走一次带 UAC 的提权安装
  if (!fs.existsSync(qemuExe())) {
    log.warn('setup', '静默安装未成功，尝试提权安装（会弹出一次 UAC 确认）');
    const ps = [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
      `Start-Process -FilePath '${dest}' -ArgumentList '/S /D=${P.qemuDir}' -Verb RunAs -Wait`,
    ];
    await new Promise((resolve) => {
      execFile('powershell.exe', ps, { timeout: 15 * 60 * 1000, windowsHide: true }, () => resolve());
    });
    // 提权进程返回后文件可能还在落盘，最多等 60 秒
    for (let i = 0; i < 30 && !fs.existsSync(qemuExe()); i++) {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  // 有些版本会把文件放进子目录，做一次兜底查找
  if (!fs.existsSync(qemuExe())) {
    const found = findFile(P.qemuDir, 'qemu-system-x86_64.exe', 4);
    if (found) {
      const dir = path.dirname(found);
      log.warn('setup', `QEMU 实际安装位置：${dir}`);
      save({ engine: { qemuPath: found } });
    }
  }
  if (!fs.existsSync(qemuExe())) {
    const cfgPath = get().engine.qemuPath;
    if (!cfgPath || !fs.existsSync(cfgPath)) throw new Error('QEMU 安装后找不到 qemu-system-x86_64.exe，请改用「手动安装」');
  }
  return { ok: true };
}

function findFile(dir, name, depth) {
  if (depth < 0) return null;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return null; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isFile() && e.name.toLowerCase() === name.toLowerCase()) return full;
    if (e.isDirectory()) {
      const r = findFile(full, name, depth - 1);
      if (r) return r;
    }
  }
  return null;
}

/** 手动指定已经下载好的安装包 */
async function installQemuFromFile(file) {
  fs.mkdirSync(P.qemuDir, { recursive: true });
  await new Promise((resolve, reject) => {
    execFile(file, ['/S', `/D=${P.qemuDir}`], { timeout: 15 * 60 * 1000, windowsHide: true }, (err) => {
      if (err && !fs.existsSync(qemuExe())) return reject(new Error(err.message));
      resolve();
    });
  });
  return fs.existsSync(qemuExe());
}

/* -------------------------------- adb -------------------------------- */
async function installAdb(onProgress, token) {
  if (fs.existsSync(adbExe())) return { ok: true, skipped: true };
  fs.mkdirSync(P.downloads, { recursive: true });
  const dest = path.join(P.downloads, SOURCES.adb.fileName);
  if (!fs.existsSync(dest) || fs.statSync(dest).size < SOURCES.adb.minSize) {
    await download({ urls: SOURCES.adb.urls, dest, minSize: SOURCES.adb.minSize, onProgress, token, threads: dlThreads() });
  }
  fs.mkdirSync(P.adbDir, { recursive: true });
  log.info('setup', '解压 platform-tools');
  unzip.extract(dest, P.adbDir);
  unzip.flattenDir(P.adbDir, 'platform-tools');
  if (!fs.existsSync(adbExe())) throw new Error('解压后找不到 adb.exe');
  return { ok: true };
}

/* ------------------------------- 镜像 ------------------------------- */
async function downloadImage(sourceId, onProgress, token, mirrorIndex = 0) {
  const src = getImage(sourceId);
  fs.mkdirSync(P.images, { recursive: true });
  const dest = path.join(P.images, src.fileName);
  if (fs.existsSync(dest) && fs.statSync(dest).size > 100 * 1024 * 1024) {
    save({ system: { sourceId, imagePath: dest, imageKind: src.kind } });
    return { ok: true, path: dest, skipped: true };
  }
  const urls = src.urls.slice(mirrorIndex).concat(src.urls.slice(0, mirrorIndex));
  await download({ urls, dest, minSize: 100 * 1024 * 1024, onProgress, token, threads: dlThreads() });
  save({ system: { sourceId, imagePath: dest, imageKind: src.kind } });
  log.info('setup', `系统镜像就绪：${dest}`);
  return { ok: true, path: dest };
}

function useLocalImage(file) {
  const ext = path.extname(file).toLowerCase();
  const kind = ext === '.qcow2' || ext === '.img' || ext === '.raw' ? 'disk' : 'iso';
  save({ system: { imagePath: file, imageKind: kind } });
  return { ok: true, kind };
}

module.exports = {
  status, installQemu, installQemuFromFile, installAdb, downloadImage, useLocalImage, qemuExe, adbExe,
};
