'use strict';
/**
 * adb 封装：安装应用、应用列表、数据导入导出、截图、按键与触摸注入
 */
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const log = require('./logger');
const { P, get } = require('./config');

const isWin = process.platform === 'win32';
const EXE = isWin ? '.exe' : '';

let currentPort = 0;
let cachedPath = null;

function resolveAdb() {
  const cfg = get();
  const cands = [];
  if (cfg.engine.adbPath) cands.push(cfg.engine.adbPath);
  cands.push(path.join(P.adbDir, `adb${EXE}`));
  if (isWin) {
    cands.push('C:\\platform-tools\\adb.exe');
    cands.push(path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk', 'platform-tools', 'adb.exe'));
  }
  for (const c of cands) {
    try { if (c && fs.existsSync(c)) { cachedPath = c; return c; } } catch (_) { /* ignore */ }
  }
  cachedPath = null;
  return null;
}

function hasAdb() { return !!resolveAdb(); }

function run(args, { timeout = 30000, input = null, raw = false } = {}) {
  const adb = resolveAdb();
  if (!adb) return Promise.reject(new Error('还没有安装 adb（platform-tools），请先在初始化向导里下载'));
  return new Promise((resolve, reject) => {
    const child = execFile(adb, args, { timeout, windowsHide: true, maxBuffer: 32 * 1024 * 1024, encoding: raw ? 'buffer' : 'utf8' }, (err, stdout, stderr) => {
      if (err && err.killed) return reject(new Error('adb 执行超时'));
      resolve({ code: err ? (err.code || 1) : 0, stdout: stdout || '', stderr: stderr || '', error: err ? err.message : null });
    });
    if (input) {
      child.stdin.write(input);
      child.stdin.end();
    }
  });
}

function serial(port) {
  const p = port || currentPort || get().engine.externalAddr.split(':').pop();
  return `127.0.0.1:${p}`;
}

async function startServer() {
  if (!hasAdb()) return false;
  await run(['start-server'], { timeout: 20000 });
  return true;
}

async function connect(port) {
  if (port) currentPort = port;
  const s = serial(currentPort);
  const r = await run(['connect', s], { timeout: 15000 });
  const text = `${r.stdout}${r.stderr}`.trim();
  log.info('adb', `connect ${s} -> ${text.replace(/\n/g, ' ')}`);
  return /connected|already connected/i.test(text);
}

async function shell(cmd, opts = {}) {
  const s = serial();
  const r = await run(['-s', s, 'shell', cmd], { timeout: opts.timeout || 30000 });
  return (r.stdout || '').toString().trim();
}

async function isAndroidReady(port) {
  if (!hasAdb()) return false;
  if (port) currentPort = port;
  try {
    await connect(currentPort);
    const out = await shell('getprop sys.boot_completed', { timeout: 8000 });
    return String(out).includes('1');
  } catch (_) {
    return false;
  }
}

async function ensureRoot(port) {
  if (port) currentPort = port;
  await connect(currentPort);
  try {
    const who = await shell('id', { timeout: 8000 });
    if (/uid=0/.test(who)) return true;
  } catch (_) { /* ignore */ }
  try {
    await run(['-s', serial(), 'root'], { timeout: 20000 });
    await new Promise((r) => setTimeout(r, 1500));
    await connect(currentPort);
    const who = await shell('id', { timeout: 8000 });
    return /uid=0/.test(who);
  } catch (_) {
    return false;
  }
}

/* --------------------------------- 应用 --------------------------------- */
async function listPackages() {
  await connect(currentPort);
  const out = await shell('pm list packages -3 -f', { timeout: 25000 });
  const map = new Map();
  for (const line of String(out).split(/\r?\n/)) {
    const m = /^package:(\S+)=(\S+)$/.exec(line.trim());
    if (m) map.set(m[2], { package: m[2], apk: m[1] });
  }
  const details = await shell(
    "for p in $(pm list packages -3 | sed 's/package://'); do echo \"PKG|$p|$(dumpsys package $p | grep -m1 versionName | sed 's/.*versionName=//')\"; done",
    { timeout: 60000 }
  );
  for (const line of String(details).split(/\r?\n/)) {
    const m = /^PKG\|([^|]+)\|(.*)$/.exec(line.trim());
    if (m && map.has(m[1])) map.get(m[1]).version = m[2].trim();
  }
  return Array.from(map.values());
}

async function install(apkPath) {
  await connect(currentPort);
  const r = await run(['-s', serial(), 'install', '-r', '-g', '-d', apkPath], { timeout: 6 * 60 * 1000 });
  const text = `${r.stdout}${r.stderr}`;
  if (/Success/i.test(text)) return { ok: true, message: '安装成功' };
  const seg = text.split(/\r?\n/).filter((s) => /fail|error|exception/i.test(s)).join(' ') || text.trim();
  return { ok: false, message: seg.slice(0, 300) };
}

async function uninstall(pkg) {
  await connect(currentPort);
  const r = await run(['-s', serial(), 'uninstall', pkg], { timeout: 120000 });
  return /Success/i.test(`${r.stdout}${r.stderr}`);
}

async function launch(pkg) {
  await connect(currentPort);
  const out = await shell(`monkey -p ${pkg} -c android.intent.category.LAUNCHER 1`, { timeout: 20000 });
  return !/No activities found|monkey aborted/i.test(out);
}

async function forceStop(pkg) {
  await connect(currentPort);
  await shell(`am force-stop ${pkg}`);
  return true;
}

async function clearData(pkg) {
  await connect(currentPort);
  await shell(`pm clear ${pkg}`);
  return true;
}

/**
 * 导出单个应用的数据（应用私有目录 + 外部数据目录）
 * 需要 root（Bliss OS / Android-x86 默认 userdebug，adb root 可用）
 */
async function exportAppData(pkg, outZip) {
  const rootOk = await ensureRoot(currentPort);
  await connect(currentPort);
  const tmp = `/sdcard/.cp_export_${Date.now()}.tar.gz`;
  const cmd = rootOk
    ? `cd / && tar czf ${tmp} data/data/${pkg} data/user/0/${pkg} sdcard/Android/data/${pkg} data/media/0/Android/data/${pkg} 2>/dev/null; echo DONE`
    : `cd / && tar czf ${tmp} sdcard/Android/data/${pkg} 2>/dev/null; echo DONE`;
  await shell(`su -c "${cmd.replace(/"/g, '\\"')}"`, { timeout: 10 * 60 * 1000 });
  const r = await run(['-s', serial(), 'pull', tmp, outZip], { timeout: 10 * 60 * 1000 });
  await shell(`rm -f ${tmp}`);
  if (!fs.existsSync(outZip)) throw new Error(`导出失败：${r.stderr || r.error || '未知错误'}`);
  return { path: outZip, withPrivate: rootOk };
}

/**
 * 导入应用数据：先把应用装好，再把 tar.gz 解回原路径并修复权限
 */
async function importAppData(pkg, zipFile) {
  const rootOk = await ensureRoot(currentPort);
  if (!rootOk) throw new Error('导入应用私有数据需要 root 权限，当前 adb 无法取得 root');
  await forceStop(pkg);
  const tmp = `/sdcard/.cp_import_${Date.now()}.tar.gz`;
  await run(['-s', serial(), 'push', zipFile, tmp], { timeout: 10 * 60 * 1000 });
  const cmd = `cd / && tar xzf ${tmp} && rm -f ${tmp} && chown -R $(stat -c %u:%g /data/data/${pkg}) data/data/${pkg} 2>/dev/null; restorecon -R data/data/${pkg} 2>/dev/null; echo DONE`;
  const out = await shell(`su -c "${cmd.replace(/"/g, '\\"')}"`, { timeout: 10 * 60 * 1000 });
  if (!/DONE/.test(out)) throw new Error('解包失败，请检查备份文件是否完整');
  return true;
}

/* ------------------------------ 输入与截图 ------------------------------ */
async function keyevent(code) {
  await connect(currentPort);
  await shell(`input keyevent ${code}`, { timeout: 8000 });
  return true;
}

async function tap(x, y) {
  await connect(currentPort);
  await shell(`input tap ${Math.round(x)} ${Math.round(y)}`, { timeout: 8000 });
  return true;
}

async function swipe(x1, y1, x2, y2, ms = 200) {
  await connect(currentPort);
  await shell(`input swipe ${Math.round(x1)} ${Math.round(y1)} ${Math.round(x2)} ${Math.round(y2)} ${Math.round(ms)}`, { timeout: 8000 });
  return true;
}

/** 按住某个坐标（游戏虚拟键位用）：motionevent 在 Android 8+ 可用 */
async function touchHold(x, y, down = true) {
  await connect(currentPort);
  const ev = down ? 'DOWN' : 'UP';
  const out = await shell(`input motionevent ${ev} ${Math.round(x)} ${Math.round(y)}`, { timeout: 8000 });
  return !/Unknown|error/i.test(out);
}

async function screenshot(outFile) {
  const adb = resolveAdb();
  if (!adb) throw new Error('adb 不可用');
  await connect(currentPort);
  await new Promise((resolve, reject) => {
    const child = spawn(adb, ['-s', serial(), 'exec-out', 'screencap', '-p'], { windowsHide: true });
    const chunks = [];
    child.stdout.on('data', (c) => chunks.push(c));
    child.on('error', reject);
    child.on('close', () => {
      const buf = Buffer.concat(chunks);
      if (buf.length < 1000) return reject(new Error('截图失败（画面为空）'));
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, buf);
      resolve(outFile);
    });
  });
  return outFile;
}

async function deviceProps() {
  const out = await shell('getprop ro.build.version.release; getprop ro.product.model; getprop ro.sf.lcd_density', { timeout: 12000 });
  const [android, model, dpi] = String(out).split(/\r?\n/);
  return { android, model, dpi };
}

module.exports = {
  resolveAdb, hasAdb, startServer, connect, shell, isAndroidReady, ensureRoot, serial,
  listPackages, install, uninstall, launch, forceStop, clearData, exportAppData, importAppData,
  keyevent, tap, swipe, touchHold, screenshot, deviceProps, setPort: (p) => { currentPort = p; },
};
