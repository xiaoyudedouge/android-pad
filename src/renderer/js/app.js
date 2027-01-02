import RFB from '../novnc/rfb.js';

const cp = window.cp;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

const state = {
  info: null,
  cfg: null,
  setup: null,
  engine: { state: 'idle' },
  rfb: null,
  apps: [],
  view: 'device',
  pickingCoord: false,
  wizardStep: 1,
  imgSource: 'bliss15',
  model: 'pad-11',
  downloading: false,
  lastScreenSize: { w: 1680, h: 1200 },
};

const MODELS = {
  'pad-11': { name: '平板 11.6"', w: 1680, h: 1200, dpi: 240 },
  'pad-12': { name: '平板 12.1"', w: 1800, h: 1286, dpi: 260 },
  'pad-12-pro': { name: '平板 12.1" Pro', w: 1680, h: 1200, dpi: 250 },
  custom: { name: '自定义设备', w: 1680, h: 1200, dpi: 240 },
};

/* ------------------------------- 小工具 ------------------------------- */
function fmtSize(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 100 || i < 2 ? 0 : 1)} ${u[i]}`;
}
function fmtSpeed(n) { return n ? `${fmtSize(n)}/s` : '—'; }
function fmtLeft(received, total, speed) {
  if (!total || !speed) return '';
  const sec = Math.max(0, Math.round((total - received) / speed));
  if (sec > 3600) return `约 ${(sec / 3600).toFixed(1)} 小时`;
  if (sec > 60) return `约 ${Math.round(sec / 60)} 分钟`;
  return `约 ${sec} 秒`;
}

function toast(msg, type = 'ok', ms = 3200) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transform = 'translateY(6px)'; }, ms);
  setTimeout(() => el.remove(), ms + 350);
}

function setView(name) {
  state.view = name;
  $$('.view').forEach((v) => v.classList.toggle('active', v.dataset.view === name));
  $$('.rail-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  if (name === 'apps') refreshApps();
  if (name === 'data') refreshDataMeta();
  if (name === 'settings') refreshSettings();
  if (name === 'logs') setTimeout(() => { const b = $('#logBox'); b.scrollTop = b.scrollHeight; }, 30);
}

/* ------------------------------- 顶部卡片 ------------------------------- */
function updateChips() {
  const eng = $('#chipEngine');
  const adbChip = $('#chipAdb');
  const map = {
    idle: ['引擎未启动', ''],
    preparing: ['正在准备…', 'warn'],
    starting: ['正在启动…', 'warn'],
    running: ['运行中', 'on'],
    stopping: ['正在关闭…', 'warn'],
    stopped: ['已停止', ''],
    error: ['启动失败', 'warn'],
  };
  const [text, cls] = map[state.engine.state] || ['未知', ''];
  eng.className = `chip ${cls}`;
  eng.innerHTML = `<i class="dot"></i>${text}`;

  const ready = !!state.engine.androidReady;
  adbChip.className = `chip ${ready ? 'on' : ''}`;
  adbChip.innerHTML = `<i class="dot"></i>${ready ? 'ADB 已连接' : 'ADB 未连接'}`;

  const running = state.engine.state === 'running';
  $('#btnPowerText').textContent = running ? '关机' : (state.engine.state === 'starting' ? '启动中…' : '启动');
  $('#btnPower').disabled = ['starting', 'stopping', 'preparing'].includes(state.engine.state);
  $('#footStat').textContent = running
    ? `运行中 · VNC ${state.engine.wsPort || ''} · ${ready ? `ADB 127.0.0.1:${state.engine.adbPort || ''}` : 'ADB 未连接'}`
    : (state.engine.state === 'error' ? '启动失败，请查看日志' : '就绪');
  $('#tablet').hidden = !running;
  $('#quickbar').hidden = !running;
  if (running) layoutFrame();
  $('#emptyState').hidden = running || (state.setup && state.setup.disk);
}

function updateDeviceHead() {
  const m = MODELS[state.cfg.device.model] || MODELS['pad-11'];
  $('#deviceName').textContent = m.name;
  $('#chipDevice').textContent = m.name;
  $('#deviceSub').textContent = `${state.cfg.device.width} × ${state.cfg.device.height} · ${state.cfg.device.dpi} dpi · ${state.setup && state.setup.installed ? '已安装系统' : '未安装系统'}`;
  document.title = `${m.name} · Android Pad 模拟器`;
}

/* ------------------------------- 画面 ------------------------------- */
function disconnectScreen() {
  if (state.rfb) {
    try { state.rfb.disconnect(); } catch (_) { /* ignore */ }
    state.rfb = null;
  }
}

/* 把平板外框的长宽比对齐到系统实际分辨率，避免上下／左右出现大黑边、画面显得很小 */
function fitFrameToScreen(w, h) {
  if (!w || !h) return;
  const tab = $('#tablet');
  if (!tab) return;
  state.lastScreenSize = { w, h };
  layoutFrame();
}

/* 按画面真实比例把平板框塞进可用区域：宽高都先算出来再落地，避免只按宽度算导致竖直方向溢出 */
function layoutFrame() {
  const tab = $('#tablet');
  const area = $('#screenArea');
  if (!tab || !area || tab.hidden) return;
  const w0 = (state.lastScreenSize && state.lastScreenSize.w) || 1280;
  const h0 = (state.lastScreenSize && state.lastScreenSize.h) || 800;
  const ratio = w0 / h0;
  const full = document.body.classList.contains('screen-only');
  const availW = Math.max(240, area.clientWidth - (full ? 0 : 24));
  const availH = Math.max(180, area.clientHeight - (full ? 0 : 34));
  let w = availW;
  let h = Math.round(w / ratio);
  if (h > availH) {
    h = availH;
    w = Math.round(h * ratio);
  }
  tab.style.aspectRatio = `${w0} / ${h0}`;
  tab.style.width = `${w}px`;
  tab.style.height = `${h}px`;
  tab.style.maxWidth = 'none';
  tab.style.maxHeight = 'none';
}

function connectScreen(force = false) {
  const port = state.engine.wsPort;
  if (!port) return;
  // 画面容器还 hidden 时建 RFB，canvas 会是 0×0，之后永远是黑的（要手动重载才出画面）
  if ($('#tablet').hidden && !force) {
    setTimeout(() => { if (!$('#tablet').hidden) connectScreen(); }, 250);
    return;
  }
  disconnectScreen();
  const el = $('#screen');
  el.innerHTML = '<div class="screen-hint" id="screenHint"><div class="pulse"></div><p>正在等待画面…</p></div>';
  let rfb;
  try {
    rfb = new RFB(el, `ws://127.0.0.1:${port}`, { wsProtocols: ['binary'], shared: true });
  } catch (e) {
    console.error(e);
    toast('画面连接失败：' + e.message, 'err');
    return;
  }
  rfb.scaleViewport = true;
  rfb.resizeSession = false;
  rfb.clipViewport = false;
  rfb.background = '#000000';
  rfb.qualityLevel = 6;
  rfb.compressionLevel = 2;

  rfb.addEventListener('connect', () => {
    const hint = $('#screenHint');
    if (hint) hint.remove();
    el.focus();
    rfb.focus();
    try {
      fitFrameToScreen(rfb._fbWidth, rfb._fbHeight);
    } catch (_) { /* ignore */ }
    // 画布还是 0 尺寸（容器隐藏/布局没算完）就重连一次，别让用户盯着黑屏
    let tries = 0;
    const fixCanvas = () => {
      if (state.rfb !== rfb) return;
      const cv = $('#screen canvas');
      if (cv && cv.width > 0 && cv.height > 0) {
        try { rfb.scaleViewport = false; rfb.scaleViewport = true; } catch (_) { /* ignore */ }
        return;
      }
      if (--tries <= 0) { connectScreen(true); return; }
      setTimeout(fixCanvas, 400);
    };
    tries = 8;
    setTimeout(fixCanvas, 220);
  });
  rfb.addEventListener('disconnect', (e) => {
    state.rfb = null;
    if (state.engine.state === 'running' && e.detail && e.detail.clean === false) {
      setTimeout(() => { if (state.engine.state === 'running' && !state.rfb) connectScreen(); }, 2000);
    }
  });
  rfb.addEventListener('desktopname', () => { /* 忽略 */ });
  state.rfb = rfb;
}

/* 屏幕取点：把点击位置换算成 Android 像素坐标 */
function bindScreenPicking() {
  $('#screen').addEventListener(
    'mousedown',
    (e) => {
      if (!state.pickingCoord) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = $('#screen').getBoundingClientRect();
      const px = ((e.clientX - rect.left) / rect.width) * state.lastScreenSize.w;
      const py = ((e.clientY - rect.top) / rect.height) * state.lastScreenSize.h;
      const cb = state.pickingCoord;
      state.pickingCoord = false;
      if (typeof cb === 'function') cb(Math.round(px), Math.round(py));
    },
    true
  );
  // 双击画面 = 全屏放大／还原（和 F11 等价），鼠标和触屏都好用
  $('#screen').addEventListener('dblclick', (e) => {
    e.preventDefault();
    toggleFullscreenScreen();
  });
}

/* ------------------------------- 快捷键 ------------------------------- */
function keymapLookup(key) {
  const km = state.cfg.keymap;
  if (!km || !km.enabled) return null;
  const all = [...(km.custom || []), ...(km.global || [])];
  return all.find((k) => k.key === key) || null;
}

async function runAction(item) {
  if (!item) return;
  if (item.action === 'keycode') return cp.adb.keycode(item.value);
  if (item.action === 'screenshot') { await takeShot(); return true; }
  if (item.action === 'touch') {
    window.__touchMap = window.__touchMap || {};
    window.__touchMap[item.key] = item;
    return cp.adb.hold(item.x, item.y, true);
  }
  return false;
}

function bindGlobalKeys() {
  window.addEventListener('keydown', async (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return;

    if (e.key === 'F11') { e.preventDefault(); toggleFullscreenScreen(); return; }

    const item = keymapLookup(e.key);
    // 触摸类键位：按下按住，抬起松开
    if (item && item.action === 'touch') {
      e.preventDefault();
      e.stopPropagation();
      cp.adb.hold(item.x, item.y, true);
      const up = () => { cp.adb.hold(item.x, item.y, false); window.removeEventListener('keyup', up, true); };
      window.addEventListener('keyup', up, true);
      return;
    }
    if (item) {
      e.preventDefault();
      e.stopPropagation();
      runAction(item);
    }
  }, true);
}

function toggleFullscreenScreen() {
  document.body.classList.toggle('screen-only');
  if (document.body.classList.contains('screen-only')) {
    setView('device');
    $('#tablet').hidden = state.engine.state !== 'running';
  }
  layoutFrame();
}

async function takeShot() {
  const r = await cp.shot();
  if (r && r.ok) { toast('截图已保存到 Screenshots'); }
  else toast('截图失败：' + (r && r.error ? r.error : '未知原因'), 'err');
  return r;
}

/* ------------------------------- 引擎 ------------------------------- */
async function refreshSetup() {
  state.setup = await cp.setup.status();
  if ($('#wzRoot') && state.setup && state.setup.root) $('#wzRoot').textContent = state.setup.root;
  updateDeviceHead();
  updateChips();
}

async function startEngine(installer = false) {
  $('#screenHint') && ($('#screenHint').innerHTML = '<div class="pulse"></div><p>正在启动虚拟机…</p>');
  const r = await cp.engine.start({ installer });
  if (!r.ok) {
    toast('启动失败：' + r.error, 'err', 6000);
    const st = await cp.engine.status();
    state.engine = { ...state.engine, ...st };
    updateChips();
    return false;
  }
  const st = await cp.engine.status();
  state.engine = { ...state.engine, ...st };
  updateChips();
  connectScreen();
  return true;
}

async function stopEngine() {
  disconnectScreen();
  await cp.engine.stop();
}

function onEngineStatus(s) {
  state.engine = { ...state.engine, ...s };
  updateChips();
  if (s.state === 'running' && !state.rfb && s.wsPort) connectScreen();
  if (s.state === 'stopped' || s.state === 'error') disconnectScreen();
  if (s.state === 'error' && s.message) toast('启动失败：' + String(s.message).split('\n')[0], 'err', 6000);
}

/* ------------------------------- 应用 ------------------------------- */
function appLetter(name) { return (name || '?').trim().charAt(0).toUpperCase(); }

function renderApps() {
  const q = ($('#appSearch').value || '').trim().toLowerCase();
  const list = state.apps.filter((a) => !q || a.package.toLowerCase().includes(q) || (a.label && a.label.toLowerCase().includes(q)));
  const grid = $('#appsGrid');
  if (!list.length) {
    grid.innerHTML = `<div class="placeholder">${state.apps.length ? '没有匹配的应用' : '还没有第三方应用。把 APK 拖到窗口里，或点右上角「安装 APK」。'}</div>`;
    return;
  }
  grid.innerHTML = list.map((a) => `
    <div class="app-card" data-pkg="${a.package}">
      <div class="app-icon">${appLetter(a.package.split('.').pop())}</div>
      <div class="app-main">
        <div class="app-name">${a.package.split('.').pop()}</div>
        <div class="app-pkg">${a.package}</div>
        <div class="app-ver">${a.version ? 'v' + a.version : ''}</div>
        <div class="app-ops">
          <button data-op="launch">打开</button>
          <button data-op="export">导出数据</button>
          <button data-op="import">导入数据</button>
          <button data-op="stop">停止</button>
          <button data-op="clear" class="danger">清数据</button>
          <button data-op="uninstall" class="danger">卸载</button>
        </div>
      </div>
    </div>`).join('');
}

async function refreshApps() {
  if (!state.engine.androidReady) {
    renderApps();
    return;
  }
  const r = await cp.apps.list();
  if (r && r.ok) { state.apps = r.result || []; renderApps(); }
}

async function installFiles(files) {
  const apks = files.filter((f) => /\.(apk|xapk|apks)$/i.test(f));
  const tars = files.filter((f) => /\.(tar\.gz|tgz|zip)$/i.test(f));
  if (apks.length) {
    toast(`正在安装 ${apks.length} 个应用…`);
    const r = await cp.apps.install(apks);
    if (r && r.ok) {
      const ok = r.result.filter((x) => x.ok).length;
      toast(`安装完成：成功 ${ok} / ${r.result.length}`, ok === r.result.length ? 'ok' : 'warn', 4500);
      const fail = r.result.filter((x) => !x.ok);
      if (fail.length) toast(`${fail[0].file}：${fail[0].message}`, 'err', 6000);
    } else {
      toast('安装失败：' + r.error, 'err', 5000);
    }
    setView('apps');
    refreshApps();
  }
  if (tars.length) {
    toast('这是数据包：请先在应用列表里对目标应用点「导入数据」', 'warn', 5000);
  }
}

/* ------------------------------- 数据 ------------------------------- */
async function refreshDataMeta() {
  const st = await cp.setup.status();
  state.setup = st;
  $('#diskMeta').textContent = st.disk
    ? `虚拟硬盘：${fmtSize(st.diskSize)}${st.installed ? ' · 已安装系统' : ' · 未安装系统'}`
    : '虚拟硬盘：尚未创建';
}

/* ------------------------------- 设置 ------------------------------- */
function refreshSettings() {
  const c = state.cfg;
  $('#selModel').value = c.device.model;
  $('#inpW').value = c.device.width;
  $('#inpH').value = c.device.height;
  $('#inpDpi').value = c.device.dpi;
  $('#inpCpu').value = c.perf.cpu;
  $('#inpRam').value = c.perf.ram;
  $('#selAccel').value = c.perf.accel;
  $('#selDiskMode').value = c.perf.diskMode;
  $('#inpDisk').value = c.perf.diskSizeGB;
  if ($('#selThreads')) $('#selThreads').value = String((c.download && c.download.threads) || 8);
  $('#inpRoot').value = state.info.root;
  if ($('#wzRoot') && state.info && state.info.root) $('#wzRoot').textContent = state.info.root;
  renderKeymap();
  cp.engine.accels().then((a) => {
    const parts = [];
    parts.push(a.whpx ? 'WHPX 可用 ✓' : 'WHPX 不可用（需在「启用或关闭 Windows 功能」里打开虚拟机平台）');
    $('#accelInfo').textContent = parts.join(' · ');
  });
}

function renderKeymap() {
  const km = state.cfg.keymap;
  const rows = [...(km.global || []).map((k) => ({ ...k, fixed: true })), ...(km.custom || [])];
  $('#keymapList').innerHTML = rows.map((k, i) => `
    <div class="km-row" data-i="${i}">
      <span class="km-key">${k.key}</span>
      <span class="km-desc">${k.label || (k.action === 'keycode' ? '按键 ' + k.value : `按住 (${k.x},${k.y})`)}</span>
      ${k.fixed ? '<span class="km-del" style="opacity:.25">·</span>' : '<button class="km-del" data-del="' + i + '">×</button>'}
    </div>`).join('');
  $$('#keymapList .km-del[data-del]').forEach((b) => {
    b.onclick = async () => {
      const idx = Number(b.dataset.del);
      const globalLen = (state.cfg.keymap.global || []).length;
      const ci = idx - globalLen;
      if (ci < 0) return;
      state.cfg.keymap.custom.splice(ci, 1);
      await cp.config.save({ keymap: { custom: state.cfg.keymap.custom } });
      renderKeymap();
    };
  });
}

/* ------------------------------- 日志 ------------------------------- */
function onLog(rec) {
  const box = $('#logBox');
  const t = new Date(rec.time || Date.now()).toTimeString().slice(0, 8);
  const lv = rec.level === 'ERROR' ? 'lv-error' : rec.level === 'WARN' ? 'lv-warn' : rec.level === 'RAW' ? 'lv-raw' : '';
  const line = document.createElement('div');
  line.className = lv;
  line.innerHTML = `<span class="t">${t}</span>[${rec.scope}] ${String(rec.msg).replace(/</g, '&lt;')}`;
  box.appendChild(line);
  while (box.childElementCount > 800) box.removeChild(box.firstChild);
  if (state.view === 'logs') box.scrollTop = box.scrollHeight;
}

/* ------------------------------- 向导 ------------------------------- */
function openWizard(step = 1) {
  $('#wizard').hidden = false;
  goStep(step);
  renderWizardImages();
}

function closeWizard() {
  $('#wizard').hidden = true;
}

function goStep(n) {
  state.wizardStep = n;
  $$('.wz-page').forEach((p) => p.classList.toggle('active', Number(p.dataset.page) === n));
  $$('#wzSteps li').forEach((li) => {
    const s = Number(li.dataset.step);
    li.classList.toggle('active', s === n);
    li.classList.toggle('done', s < n);
  });
}

/* 按选中的镜像切换第 4 步的安装指引与体积文案 */
function applyGuide() {
  const imgs = (state.info && state.info.images) || [];
  const cur = imgs.find((i) => i.id === state.imgSource) || imgs[0];
  const cap = !!(cur && cur.id && cur.id.indexOf('capiva') === 0);
  const gb = $('#guideBliss');
  const gc = $('#guideCapiva');
  if (gb && gc) { gb.hidden = cap; gc.hidden = !cap; }
  const t = $('#wz4Title');
  if (t) t.textContent = cap ? '安装 Android 17' : '安装 Android 系统';
  const d = $('#wz4Desc');
  if (d) {
    d.textContent = cap
      ? '这一版是 live 启动的 Android 17：先跑起来，再从系统里用 PcInstaller 把它写进虚拟硬盘。第一次进度慢是正常的。'
      : '画面已经出现在左侧平板里。跟着下面 5 步点，装完就永久保存在虚拟硬盘里。';
  }
  const sz = $('#imgSize');
  if (sz && cur && cur.size) sz.textContent = fmtSize(cur.size);
}

function renderWizardImages() {
  const imgs = state.info.images || [];
  $('#imgList').innerHTML = imgs.map((i) => `
    <button class="img-card ${i.id === state.imgSource ? 'active' : ''}" data-img="${i.id}">
      <span class="img-badge">${i.android}</span>
      <span class="img-info"><b>${i.name}</b><p>${i.desc}</p></span>
      <span class="img-size">${fmtSize(i.size)}</span>
    </button>`).join('');
  $$('#imgList .img-card').forEach((b) => {
    b.onclick = () => {
      state.imgSource = b.dataset.img;
      renderWizardImages();
    };
  });
  applyGuide();
  $('#imgNote').textContent = '说明：本程序自带的是开源 Android 系统，不含任何手机厂商的定制系统与品牌素材；平板外观与界面由本程序自己实现。';
}

function setDl(task, percent, stateText, cls = '') {
  const item = $(`.dl-item[data-task="${task}"]`);
  if (!item) return;
  item.querySelector('.bar > i').style.width = `${Math.min(100, percent || 0)}%`;
  item.querySelector('.dl-state').textContent = stateText;
  item.className = `dl-item ${cls}`;
}

function onProgress(p) {
  const left = fmtLeft(p.received, p.total, p.speed);
  const txt = `${fmtSize(p.received)}${p.total ? ' / ' + fmtSize(p.total) : ''} · ${fmtSpeed(p.speed)}${left ? ' · ' + left : ''}`;
  setDl(p.taskId, p.percent || 0, txt);
}

function onDone(r) {
  if (r.taskId === 'qemu') setDl('qemu', 100, r.ok ? '已安装' : '失败：' + r.error, r.ok ? 'done' : 'fail');
  if (r.taskId === 'adb') setDl('adb', 100, r.ok ? '已就绪' : '失败：' + r.error, r.ok ? 'done' : 'fail');
  if (r.taskId === 'image') setDl('image', 100, r.ok ? '已就绪' : '失败：' + r.error, r.ok ? 'done' : 'fail');
  if (r.taskId === 'disk') {
    if (r.ok) { $('#diskText').textContent = '虚拟硬盘已创建'; $('#diskFill').style.width = '100%'; }
    else toast('创建失败：' + r.error, 'err', 5000);
  }
  if (r.taskId === 'apps' && r.ok === false) toast('操作失败：' + r.error, 'err', 5000);
  if (r.taskId === 'data') {
    if (r.ok) toast('数据处理完成');
    else toast('操作失败：' + r.error, 'err', 6000);
  }
}

async function runWizardDownload() {
  if (state.downloading) return;
  state.downloading = true;
  $('#wzStartDl').disabled = true;

  const steps = [
    ['qemu', () => cp.setup.qemu()],
    ['adb', () => cp.setup.adb()],
    ['image', () => cp.setup.image(state.imgSource)],
  ];
  for (const [name, fn] of steps) {
    setDl(name, 1, '正在连接下载源…');
    const r = await fn();
    if (!r || !r.ok) {
      setDl(name, 100, '失败：' + (r && r.error ? r.error : '未知错误'), 'fail');
      toast(`${name} 下载失败，可尝试手动下载后导入`, 'err', 7000);
      state.downloading = false;
      $('#wzStartDl').disabled = false;
      $('#wzStartDl').textContent = '重试';
      return;
    }
  }
  state.downloading = false;
  $('#wzStartDl').hidden = true;
  $('#wzNext2').hidden = false;
  await refreshSetup();
  toast('引擎与系统镜像已就绪');
}

/* ------------------------------- 事件绑定 ------------------------------- */
function bindWindowButtons() {
  $('#btnMin').onclick = () => cp.win.min();
  $('#btnMax').onclick = () => cp.win.max();
  $('#btnClose').onclick = () => cp.win.close();
  $$('.rail-btn').forEach((b) => (b.onclick = () => setView(b.dataset.view)));
  $$('.tab').forEach((b) => (b.onclick = () => setView(b.dataset.view)));
}

function bindDevice() {
  $('#btnPower').onclick = async () => {
    if (state.engine.state === 'running') {
      await stopEngine();
      return;
    }
    if (!state.setup.qemu || !state.setup.image) { openWizard(1); return; }
    if (!state.setup.disk) { openWizard(3); return; }
    if (!state.setup.installed) { openWizard(4); await startEngine(true); return; }
    await startEngine(false);
  };

  $('#btnWizard').onclick = () => openWizard(state.setup.qemu && state.setup.image ? 3 : 1);
  $('#btnWizard2').onclick = () => openWizard(1);

  $$('#quickbar button').forEach((b) => {
    b.onclick = () => {
      const k = b.dataset.key;
      const map = { back: 4, home: 3, recent: 187, volup: 24, voldown: 25, power: 26 };
      if (k === 'shot') return takeShot();
      if (k === 'fullscreen') return toggleFullscreenScreen();
      cp.adb.keycode(map[k]);
    };
  });

  bindScreenPicking();

  $('#screen').addEventListener('click', () => {
    if (state.rfb) state.rfb.focus();
  });
}

function bindApps() {
  $('#btnRefreshApps').onclick = () => refreshApps();
  $('#appSearch').oninput = () => renderApps();
  $('#btnInstallApk').onclick = async () => {
    const f = await cp.dialogOpen({
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Android 应用', extensions: ['apk', 'apks', 'xapk'] }],
    });
    if (!f) return;
    await installFiles([f]);
  };

  $('#appsGrid').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-op]');
    const card = e.target.closest('.app-card');
    if (!card) return;
    const pkg = card.dataset.pkg;
    if (!btn) return;
    const op = btn.dataset.op;
    if (op === 'launch') { const r = await cp.apps.launch(pkg); if (!r.ok) toast('打不开：' + r.error, 'err'); }
    if (op === 'stop') await cp.apps.stop(pkg);
    if (op === 'clear') {
      if (confirm(`确定清除 ${pkg} 的全部数据？`)) { await cp.apps.clear(pkg); toast('已清除'); }
    }
    if (op === 'uninstall') {
      if (confirm(`确定卸载 ${pkg}？`)) { await cp.apps.uninstall(pkg); toast('已卸载'); refreshApps(); }
    }
    if (op === 'export') {
      toast('正在打包应用数据，应用越大越慢…', 'warn', 4000);
      const r = await cp.apps.exportData(pkg);
      if (r.ok) toast('已导出到 Backups：' + r.result.path.split(/[\\/]/).pop(), 'ok', 5000);
      else toast('导出失败：' + r.error, 'err', 6000);
    }
    if (op === 'import') {
      const f = await cp.dialogOpen({ properties: ['openFile'], filters: [{ name: '数据包', extensions: ['gz', 'tgz', 'zip'] }] });
      if (!f) return;
      const r = await cp.apps.importData(pkg, f);
      if (r.ok) toast('数据已导入，重新打开应用即可');
      else toast('导入失败：' + r.error, 'err', 6000);
    }
  });
}

function bindData() {
  $('#btnBackup').onclick = async () => {
    toast('正在备份虚拟硬盘…');
    const r = await cp.data.backup();
    if (r.ok) toast('备份完成：' + fmtSize(r.result.size), 'ok', 5000);
    else toast('备份失败：' + r.error, 'err', 6000);
  };
  $('#btnRestore').onclick = async () => {
    const f = await cp.dialogOpen({ properties: ['openFile'], filters: [{ name: '虚拟硬盘', extensions: ['qcow2'] }] });
    if (!f) return;
    if (!confirm('还原会覆盖当前虚拟硬盘（当前状态会另存为 system-disk.bak.qcow2），继续？')) return;
    const r = await cp.data.restore(f);
    if (r.ok) { toast('已还原'); refreshSetup(); } else toast('还原失败：' + r.error, 'err');
  };
  $('#btnOpenBackups').onclick = () => cp.openPath(state.info.root + '\\Backups');
  $('#btnImportData').onclick = () => toast('请到「应用」页，对目标应用点「导入数据」', 'warn', 4500);
  $('#btnSnapSave').onclick = async () => {
    const r = await cp.engine.snapshot('save', 'snap1');
    toast(r ? '快照已保存' : '保存失败', r ? 'ok' : 'err');
  };
  $('#btnSnapLoad').onclick = async () => {
    const r = await cp.engine.snapshot('load', 'snap1');
    toast(r ? '已恢复快照' : '恢复失败', r ? 'ok' : 'err');
  };
  $('#btnOpenRoot').onclick = () => cp.openPath(state.info.root);
  $('#btnOpenLogs').onclick = () => cp.openPath(state.info.root + '\\Logs');
  $('#btnClearLogs').onclick = () => { $('#logBox').innerHTML = ''; };
}

function bindSettings() {
  $('#selModel').onchange = async () => {
    const m = MODELS[$('#selModel').value];
    if ($('#selModel').value !== 'custom') {
      $('#inpW').value = m.w;
      $('#inpH').value = m.h;
      $('#inpDpi').value = m.dpi;
      state.cfg = await cp.config.save({ device: { model: $('#selModel').value, width: m.w, height: m.h, dpi: m.dpi } });
      updateDeviceHead();
    }
  };
  const saveDevice = async () => {
    state.cfg = await cp.config.save({
      device: {
        width: Number($('#inpW').value) || 1680,
        height: Number($('#inpH').value) || 1200,
        dpi: Number($('#inpDpi').value) || 240,
      },
    });
    updateDeviceHead();
  };
  ['#inpW', '#inpH', '#inpDpi'].forEach((s) => ($(s).onchange = saveDevice));

  const selO = $('#selOrientation');
  if (selO) {
    selO.value = (state.cfg.device && state.cfg.device.orientation) || 'landscape';
    selO.onchange = async () => {
      state.cfg = await cp.config.save({ device: { orientation: selO.value } });
      const r = await cp.device.setOrientation(selO.value);
      toast(r && r.ok ? (selO.value === 'landscape' ? '已切到横屏' : '已切到竖屏') : '设置已保存，开机后自动生效', r && r.ok ? 'ok' : 'info');
    };
  }

  const savePerf = async () => {
    state.cfg = await cp.config.save({
      perf: {
        cpu: Number($('#inpCpu').value) || 4,
        ram: Number($('#inpRam').value) || 4096,
        accel: $('#selAccel').value,
        diskMode: $('#selDiskMode').value,
        diskSizeGB: Number($('#inpDisk').value) || 32,
      },
    });
    toast('设置已保存，重启平板后生效');
  };
  ['#inpCpu', '#inpRam', '#selAccel', '#selDiskMode', '#inpDisk'].forEach((s) => ($(s).onchange = savePerf));
  if ($('#selThreads')) {
    $('#selThreads').onchange = async () => {
      state.cfg = await cp.config.save({ download: { threads: Number($('#selThreads').value) || 8 } });
      toast('下载线程数已保存，下次下载生效');
    };
  }

  $('#btnChangeRoot').onclick = () => toast('更换数据目录：请把整个 AndroidPad 文件夹剪切到目标盘，再从这里「更改目录」', 'warn', 6000);

  $('#btnAddKey').onclick = () => openKeyDialog();
  $('#btnResetKey').onclick = async () => {
    state.cfg = await cp.config.save({ keymap: { custom: [] } });
    renderKeymap();
    toast('已清空自定义键位');
  };
}

/* 键位弹窗 */
let keyDraft = { key: '', action: 'keycode', value: 4, x: 0, y: 0 };
function openKeyDialog() {
  keyDraft = { key: '', action: 'keycode', value: 4, x: 0, y: 0 };
  $('#kdKey').value = '';
  $('#kdAction').value = 'keycode';
  $('#kdCodeWrap').hidden = false;
  $('#kdTouchWrap').hidden = true;
  $('#keyDlg').hidden = false;
  $('#kdKey').focus();
}

function bindKeyDialog() {
  $('#kdKey').addEventListener('keydown', (e) => {
    e.preventDefault();
    keyDraft.key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
    $('#kdKey').value = keyDraft.key;
  });
  $('#kdAction').onchange = () => {
    const touch = $('#kdAction').value === 'touch';
    $('#kdCodeWrap').hidden = touch;
    $('#kdTouchWrap').hidden = !touch;
  };
  $('#kdCancel').onclick = () => { $('#keyDlg').hidden = true; };
  $('#kdOk').onclick = async () => {
    if (!keyDraft.key) return toast('先按一下要绑定的键', 'warn');
    const action = $('#kdAction').value;
    const item = {
      key: keyDraft.key,
      action,
      label: action === 'touch' ? `按住 (${$('#kdX').value},${$('#kdY').value})` : '按键 ' + $('#kdCode').value,
    };
    if (action === 'keycode') item.value = Number($('#kdCode').value);
    else { item.x = Number($('#kdX').value); item.y = Number($('#kdY').value); }
    state.cfg.keymap.custom = [...(state.cfg.keymap.custom || []), item];
    state.cfg = await cp.config.save({ keymap: { custom: state.cfg.keymap.custom } });
    renderKeymap();
    $('#keyDlg').hidden = true;
  };
  // 取点：点「X/Y」输入框旁的提示，进入取点模式
  $('#kdHint').style.cursor = 'pointer';
  $('#kdHint').onclick = () => {
    toast('请在平板画面上点一下要按住的点', 'warn');
    state.pickingCoord = (x, y) => {
      $('#kdX').value = x;
      $('#kdY').value = y;
      toast(`已取点 (${x}, ${y})`);
    };
  };
}

function bindWizard() {
  $('#wzClose').onclick = () => closeWizard();
  $$('.model-card').forEach((b) => {
    b.onclick = async () => {
      $$('.model-card').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      state.model = b.dataset.model;
      const m = MODELS[state.model];
      state.cfg = await cp.config.save({ device: { model: state.model, width: m.w, height: m.h, dpi: m.dpi } });
    };
  });

  $('#wzNext1').onclick = () => goStep(2);
  $('#wzBack2').onclick = () => goStep(1);
  $('#wzStartDl').onclick = () => runWizardDownload();
  $('#wzNext2').onclick = () => goStep(3);
  $('#wzBack3').onclick = () => goStep(2);

  const elCopyLink = $('#btnCopyLink');
  if (elCopyLink) {
    elCopyLink.onclick = async () => {
      const url = (state.setup && state.setup.imageUrls && state.setup.imageUrls[state.imgSource || 'bliss15'])
        || (state.setup && state.setup.imageUrls && Object.values(state.setup.imageUrls)[0]) || '';
      if (!url) { toast('取下载地址失败', 'err'); return; }
      await cp.copy(url);
      toast('镜像直链已复制到剪贴板', 'ok');
    };
  }

  /* 迅雷接力（保留） */
  const viaXunlei = async (id) => {
    const r = await cp.setup.thunder(id);
    if (!r || !r.thunder) { toast('取下载地址失败', 'err'); return; }
    const res = await cp.openUrl(r.thunder);
    if (res && res.ok) {
      toast(`已交给迅雷下载 ${r.name}`, 'ok', 6000);
    } else {
      await cp.copy(r.thunder);
      toast('没检测到迅雷：链接已复制，到迅雷「新建任务」粘贴即可', 'warn', 9000);
    }
  };
  $('#btnXlQemu').onclick = () => viaXunlei('qemu');
  $('#btnXlImage').onclick = () => viaXunlei(state.imgSource || 'bliss15');
  $('#btnCopyLink').onclick = async () => {
    const r = await cp.setup.thunder(state.imgSource || 'bliss15');
    await cp.copy(r.url);
    toast('镜像直链已复制到剪贴板', 'ok');
  };

  $('#btnManualQemu').onclick = async () => {
    const f = await cp.dialogOpen({ properties: ['openFile'], filters: [{ name: '安装包', extensions: ['exe'] }] });
    if (!f) return;
    setDl('qemu', 60, '正在安装…');
    const r = await cp.setup.qemuFile(f);
    setDl('qemu', 100, r && r.ok ? '已安装' : '安装失败', r && r.ok ? 'done' : 'fail');
    refreshSetup();
  };
  $('#btnManualImage').onclick = async () => {
    const f = await cp.dialogOpen({ properties: ['openFile'], filters: [{ name: '系统镜像', extensions: ['iso', 'img', 'qcow2'] }] });
    if (!f) return;
    const r = await cp.setup.localImage(f);
    setDl('image', 100, r && r.ok ? '已指定本地镜像' : '指定失败', r && r.ok ? 'done' : 'fail');
    refreshSetup();
  };

  $('#wzCreateDisk').onclick = async () => {
    const gb = Number($('#wzDiskSize').value) || 32;
    state.cfg = await cp.config.save({ perf: { diskSizeGB: gb } });
    $('#diskText').textContent = '正在创建…';
    const r = await cp.setup.createDisk();
    if (!r.ok) { toast('创建失败：' + r.error, 'err', 6000); return; }
    toast('虚拟硬盘已创建');
    await refreshSetup();
    goStep(4);
    await startEngine(true);
  };

  const finishInstall = async () => {
    await stopEngine();
    state.cfg = await cp.config.save({ system: { installed: true }, perf: { bootFromDisk: true } });
    await cp.setup.finish();
    await refreshSetup();
    closeWizard();
    toast('系统已就绪，正在从硬盘启动…');
    await startEngine(false);
  };
  $$('.btn-install-done').forEach((b) => (b.onclick = finishInstall));

  // 向导里的按键按钮
  $$('[data-send]').forEach((b) => {
    b.onclick = async () => {
      const k = b.dataset.send;
      if (k === 'y') return cp.engine.text('y');
      if (k === 'n') return cp.engine.text('n');
      if (k === 'space') return cp.engine.key('space');
      if (k === 'enter') return cp.engine.key('enter');
      if (k === 'esc') return cp.engine.key('esc');
      if (k === 'tab') return cp.engine.key('tab');
      return cp.engine.key(k);
    };
  });
}

function bindDnd() {
  let depth = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    depth++;
    $('#dragMask').classList.add('on');
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    depth--;
    if (depth <= 0) { depth = 0; $('#dragMask').classList.remove('on'); }
  });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    depth = 0;
    $('#dragMask').classList.remove('on');
    const files = Array.from(e.dataTransfer.files || []).map((f) => cp.pathForFile(f)).filter(Boolean);
    if (files.length) await installFiles(files);
  });
}

/* ------------------------------- 启动 ------------------------------- */
async function boot() {
  state.info = await cp.info();
  state.cfg = await cp.config.get();
  state.imgSource = state.cfg.system.sourceId || 'bliss15';
  state.model = state.cfg.device.model;

  window.__boot = 'binds';
  bindWindowButtons();
  window.__boot = 'device';
  bindDevice();
  window.__boot = 'apps';
  bindApps();
  window.__boot = 'data';
  bindData();
  window.__boot = 'settings';
  bindSettings();
  window.__boot = 'keydlg';
  bindKeyDialog();
  window.__boot = 'wizard';
  bindWizard();
  bindLogsShortcuts();
  bindDnd();
  bindGlobalKeys();
  window.addEventListener('resize', () => layoutFrame());

  cp.on('log:line', onLog);
  cp.on('task:progress', onProgress);
  cp.on('task:done', onDone);
  cp.on('engine:status', onEngineStatus);
  cp.on('ui:open-wizard', () => openWizard(1));

  await refreshSetup();
  updateDeviceHead();
  const st = await cp.engine.status();
  state.engine = { ...state.engine, ...st };

  if (state.setup.disk && state.setup.installed && !state.cfg.setupDone) {
    await cp.setup.finish();
    state.cfg.setupDone = true;
  }
  if (!state.cfg.setupDone && (!state.setup.qemu || !state.setup.image)) {
    openWizard(1);
  }
  setView('device');
  updateChips();
  window.__booted = true;
}

function bindLogsShortcuts() {
  $('#btnOpenLogs') && ($('#btnOpenLogs').onclick = () => cp.openPath(state.info.root + '\\Logs'));
}

boot().catch((e) => {
  window.__bootError = (e && (e.stack || e.message)) || String(e);
  console.error(e);
  try { toast('界面初始化失败：' + e.message, 'err', 8000); } catch (_) {}
});
