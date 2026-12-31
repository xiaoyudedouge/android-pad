'use strict';
/**
 * 路径与配置管理
 * 设计要点：所有用户数据默认落在 E 盘（E:\AndroidPad），
 * 可以在设置里改成其它盘符，改完立即生效并迁移“索引”（不迁移大文件，避免误删）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const isWin = process.platform === 'win32';

/** 候选根目录：优先 E 盘，没有 E 退 D，再退其它盘 */
function pickDefaultRoot() {
  if (!isWin) return path.join(os.homedir(), 'AndroidPad-dev');
  const candidates = ['E:\\', 'D:\\', 'F:\\', 'C:\\'];
  for (const drive of candidates) {
    try {
      if (fs.existsSync(drive)) return path.join(drive, 'AndroidPad');
    } catch (_) { /* ignore */ }
  }
  return path.join('C:\\', 'AndroidPad');
}

/**
 * 老用户兼容：1.7.0 之前默认落在 D:\AndroidPad。
 * 若 E 盘还没有数据、而 D:\AndroidPad 里有配置，就沿用旧目录，避免“升级后镜像/硬盘找不到”。
 */
function pickRootWithLegacy() {
  const fresh = pickDefaultRoot();
  if (!isWin) return fresh;
  try {
    if (fs.existsSync(path.join(fresh, 'config.json'))) return fresh;
    const legacy = 'D:\\AndroidPad';
    if (legacy !== fresh && fs.existsSync(path.join(legacy, 'config.json'))) {
      return legacy;
    }
  } catch (_) { /* ignore */ }
  return fresh;
}

const DEFAULT_ROOT = pickRootWithLegacy();

const P = {
  root: DEFAULT_ROOT,
  file: path.join(DEFAULT_ROOT, 'config.json'),
  get data() { return path.join(P.root, 'Data'); },
  get images() { return path.join(P.root, 'Images'); },
  get apks() { return path.join(P.root, 'Apks'); },
  get backups() { return path.join(P.root, 'Backups'); },
  get engine() { return path.join(P.root, 'Engine'); },
  get logs() { return path.join(P.root, 'Logs'); },
  get downloads() { return path.join(P.root, 'Downloads'); },
  get screenshots() { return path.join(P.root, 'Screenshots'); },
  get qemuDir() { return path.join(P.engine, 'qemu'); },
  get adbDir() { return path.join(P.engine, 'platform-tools'); },
  get diskFile() { return path.join(P.images, 'system-disk.qcow2'); },
  get diskBak() { return path.join(P.images, 'system-disk.bak.qcow2'); },
};

function ensureDirs() {
  const all = [P.root, P.data, P.images, P.apks, P.backups, P.engine, P.logs, P.downloads, P.screenshots];
  for (const dir of all) {
    try { fs.mkdirSync(dir, { recursive: true }); } catch (_) { /* ignore */ }
  }
}

function setRoot(newRoot) {
  P.root = newRoot;
  P.file = path.join(newRoot, 'config.json');
  ensureDirs();
}

/** 默认配置 */
const DEFAULTS = {
  version: 1,
  setupDone: false,
  device: {
    model: 'pad-11',             // pad-11 | pad-12 | pad-12-pro | custom
    orientation: 'landscape',    // landscape | portrait（平板默认横屏）
    width: 1680,
    height: 1200,
    dpi: 240,
  },
  perf: {
    cpu: 4,
    ram: 4096,
    accel: 'auto',               // auto | whpx | haxm | tcg
    diskMode: 'ahci',            // ahci | virtio
    gpu: 'std',                  // std | virtio
    audio: true,
    diskSizeGB: 32,
    bootFromDisk: true,
  },
  system: {
    sourceId: 'bliss15',
    imagePath: null,             // 本地 .iso / .img / .qcow2
    imageKind: 'iso',
    installed: false,            // 是否已经安装到虚拟磁盘
  },
  engine: {
    qemuPath: null,
    adbPath: null,
    mode: 'qemu',                // qemu | external（连接已有模拟器/真机）
    externalAddr: '127.0.0.1:5555',
  },
  download: {
    threads: 16,                 // 分段并发数：4 | 8 | 16 | 32（16 默认）
    autoSwitch: true,            // 源太慢时自动换下一个镜像
  },
  ui: {
    wallpaper: 'wall-1',
    frameScale: 'fit',
    rememberWindow: true,
    winBounds: null,
  },
  keymap: {
    enabled: true,
    global: [
      { key: 'Escape', action: 'keycode', value: 4, label: '返回' },
      { key: 'F2', action: 'keycode', value: 3, label: '主页' },
      { key: 'F3', action: 'keycode', value: 187, label: '最近任务' },
      { key: 'F4', action: 'keycode', value: 24, label: '音量+' },
      { key: 'F5', action: 'keycode', value: 25, label: '音量-' },
      { key: 'F6', action: 'keycode', value: 26, label: '电源键' },
      { key: 'F8', action: 'screenshot', value: 0, label: '截图' },
    ],
    custom: [],
  },
};

const KNOWN_MODELS = ['pad-11', 'pad-12', 'pad-12-pro', 'custom'];

function deepMerge(base, patch) {
  if (Array.isArray(base)) return Array.isArray(patch) ? patch : base;
  if (base && typeof base === 'object') {
    const out = { ...base };
    if (patch && typeof patch === 'object') {
      for (const k of Object.keys(patch)) {
        out[k] = k in base ? deepMerge(base[k], patch[k]) : patch[k];
      }
    }
    return out;
  }
  return patch === undefined ? base : patch;
}

let cache = null;

function load() {
  if (cache) return cache;
  ensureDirs();
  let cfg = DEFAULTS;
  try {
    if (fs.existsSync(P.file)) {
      const raw = JSON.parse(fs.readFileSync(P.file, 'utf8'));
      cfg = deepMerge(DEFAULTS, raw);
      // 允许配置文件把根目录带到别的盘（便携模式）
      if (raw.__root && raw.__root !== P.root) {
        setRoot(raw.__root);
        if (fs.existsSync(P.file)) {
          const raw2 = JSON.parse(fs.readFileSync(P.file, 'utf8'));
          cfg = deepMerge(DEFAULTS, raw2);
        }
      }
    }
  } catch (_) { cfg = DEFAULTS; }
  // 旧版本用过的其它型号标识，统一归到默认档，避免找不到预设
  if (cfg && cfg.device && KNOWN_MODELS.indexOf(cfg.device.model) < 0) {
    cfg.device.model = 'pad-11';
  }
  cache = cfg;
  return cache;
}

function save(patch) {
  const cur = load();
  const next = patch ? deepMerge(cur, patch) : cur;
  cache = next;
  ensureDirs();
  const out = { ...next, __root: P.root };
  const tmp = P.file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2), 'utf8');
  fs.renameSync(tmp, P.file);
  return cache;
}

function get() { return load(); }

module.exports = { P, ensureDirs, setRoot, load, get, save, DEFAULTS, isWin, pickDefaultRoot, pickRootWithLegacy };
