'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const ON_CHANNELS = new Set(['log:line', 'task:progress', 'task:done', 'engine:status', 'ui:open-wizard', 'ui:window-state']);

const invoke = (ch, ...args) => ipcRenderer.invoke(ch, ...args);

const api = {
  /* 基础 */
  info: () => invoke('app:info'),
  on: (channel, cb) => {
    if (!ON_CHANNELS.has(channel)) return () => {};
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
  pathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch (_) { return (file && file.path) || ''; }
  },

  /* 配置 */
  config: {
    get: () => invoke('config:get'),
    save: (patch) => invoke('config:save', patch),
  },

  /* 初始化 */
  setup: {
    status: () => invoke('setup:status'),
    qemu: () => invoke('setup:qemu'),
    qemuFile: (file) => invoke('setup:qemu-file', file),
    adb: () => invoke('setup:adb'),
    image: (id) => invoke('setup:image', id),
    localImage: (file) => invoke('setup:local-image', file),
    thunder: (id) => invoke('setup:thunder', id),
    createDisk: () => invoke('setup:create-disk'),
    finish: () => invoke('setup:finish'),
  },

  /* 引擎 */
  engine: {
    start: (opts) => invoke('engine:start', opts),
    stop: () => invoke('engine:stop'),
    status: () => invoke('engine:status'),
    key: (name) => invoke('engine:key', name),
    text: (t) => invoke('engine:text', t),
    snapshot: (action, tag) => invoke('engine:snapshot', { action, tag }),
    accels: () => invoke('engine:accels'),
    adoptExternal: (addr) => invoke('engine:adopt-external', addr),
  },

  /* 设备方向 */
  device: {
    setOrientation: (o) => invoke('device:orientation', o),
    getOrientation: () => invoke('device:orientation'),
  },

  /* adb */
  adb: {
    status: () => invoke('adb:status'),
    connect: () => invoke('adb:connect'),
    props: () => invoke('adb:props'),
    keycode: (code) => invoke('adb:keycode', code),
    tap: (x, y) => invoke('adb:tap', { x, y }),
    hold: (x, y, down) => invoke('adb:hold', { x, y, down }),
  },

  /* 应用 */
  apps: {
    list: () => invoke('apps:list'),
    install: (files) => invoke('apps:install', files),
    uninstall: (pkg) => invoke('apps:uninstall', pkg),
    launch: (pkg) => invoke('apps:launch', pkg),
    stop: (pkg) => invoke('apps:stop', pkg),
    clear: (pkg) => invoke('apps:clear', pkg),
    exportData: (pkg) => invoke('apps:export-data', pkg),
    importData: (pkg, file) => invoke('apps:import-data', { pkg, file }),
  },

  /* 数据 */
  data: {
    backup: () => invoke('data:backup'),
    restore: (file) => invoke('data:restore', file),
  },

  shot: () => invoke('shot:capture'),
  dialogOpen: (opts) => invoke('dialog:open', opts),
  openPath: (p) => invoke('shell:open', p),
  openUrl: (u) => invoke('shell:url', u),
  copy: (t) => invoke('clipboard:write', t),
  showItem: (p) => invoke('shell:show', p),
  win: {
    min: () => invoke('win:min'),
    max: () => invoke('win:max'),
    close: () => invoke('win:close'),
    fullscreen: () => invoke('win:fullscreen'),
  },
};

contextBridge.exposeInMainWorld('cp', api);
