'use strict';
/**
 * 内置多线程分段下载引擎（不依赖任何第三方下载器，装好就能用）
 *
 * 流程：
 *  1. 探测：`Range: bytes=0-0` 看是否支持分段、总大小多少
 *  2. 支持分段且 > 4MB → 切成 N 段（默认 8，可到 16）并发下载
 *     每段独立 Range 请求 + 独立重试，用 fs.write 的定位写各写各的偏移，互不覆盖
 *  3. 段进度载入 `<dest>.part.json`，断线/退出后按段续传（不会整包重下）
 *  4. 慢速换源：某源 20 秒平均低于 80KB/s，自动切下一个镜像并从已有进度继续
 *  5. 服务器不支持 Range 时自动退化单连接；都失败才报错
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { URL } = require('url');
const log = require('./logger');

// 注意：不要伪装成浏览器 UA —— SourceForge 会对「像浏览器的 UA 且无 Cookie」的请求直接返回 403，
// 这会让镜像全军覆没、退回单连接从而极慢。用独立的客户端标识最稳（实测 206，分段可用）。
const UA = 'AndroidPad/1.6 (+https://github.com/xiaoyudedouge/android-pad)';
const MB = 1024 * 1024;
const TICK_MS = 300;            // 进度上报节流
const MIN_SEG_SIZE = 2 * MB;    // 段小于这个就不切了
const INFLIGHT_CAP = 4 * MB;    // 单段在途写入上限，超了先暂停读取
const SLOW_BPS = Number(process.env.AP_SLOW_BPS) || 80 * 1024;   // 慢速换源阈值（可环境变量覆盖，便于自测）
const SLOW_WINDOW_MS = Number(process.env.AP_SLOW_MS) || 20000;
const MAX_TRIES = 12;

const BASE_HEADERS = {
  'User-Agent': UA,
  Accept: '*/*',
  'Accept-Encoding': 'identity',
};

/* ------------------------------ 基础请求 ------------------------------ */

function openUrl(url, headers, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 8) return reject(new Error('重定向次数过多'));
    let u;
    try { u = new URL(url); } catch (e) { return reject(new Error('下载地址无效: ' + url)); }
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.get({
      hostname: u.hostname,
      port: u.port || undefined,
      path: u.pathname + u.search,
      headers,
      timeout: 30000,
      rejectUnauthorized: false,
      agent: false, // 每个连接独占，别被全局 agent 复用
    }, (res) => {
      const code = res.statusCode || 0;
      if (code >= 300 && code < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        return openUrl(next, headers, redirects + 1).then(resolve, reject);
      }
      resolve({ res });
    });
    req.on('timeout', () => { req.destroy(new Error('连接超时')); });
    req.on('error', reject);
  });
}

function probe(url) {
  return openUrl(url, Object.assign({ Range: 'bytes=0-0' }, BASE_HEADERS))
    .then(({ res }) => {
      const code = res.statusCode || 0;
      let total = 0;
      let range = false;
      if (code === 206) {
        range = true;
        const m = /\/(\d+)\s*$/.exec(res.headers['content-range'] || '');
        if (m) total = Number(m[1]);
      } else if (code === 200) {
        total = Number(res.headers['content-length'] || 0);
      }
      res.resume();
      return { ok: code === 200 || code === 206, code, total, range };
    })
    .catch((e) => ({ ok: false, code: 0, total: 0, range: false, error: e.message }));
}

function writeAt(fd, buf, position) {
  return new Promise((resolve, reject) => {
    let off = 0;
    const step = () => {
      fs.write(fd, buf, off, buf.length - off, position + off, (err, written) => {
        if (err) return reject(err);
        off += written;
        if (off < buf.length) return step();
        resolve();
      });
    };
    step();
  });
}

/* ------------------------------- 进度计 ------------------------------- */

function makeMeter(total, onProgress, url) {
  let done = 0;
  let lastBytes = 0;
  let lastTick = Date.now();
  let speed = 0;
  const timer = setInterval(() => {
    const now = Date.now();
    const dt = (now - lastTick) / 1000;
    if (dt > 0) speed = (done - lastBytes) / dt;
    lastTick = now;
    lastBytes = done;
    if (onProgress) {
      onProgress({
        received: done,
        total: total || 0,
        percent: total ? Math.min(100, (done / total) * 100) : 0,
        speed: Math.max(0, speed),
        url,
      });
    }
  }, TICK_MS);
  if (timer.unref) timer.unref();
  return {
    add(n) { done += n; },
    set(n) { done = n; lastBytes = n; },
    get() { return done; },
    stop() { clearInterval(timer); },
  };
}

/* ------------------------------ 分段下载 ------------------------------ */

function planSegments(total, threads) {
  const n = Math.max(1, Math.min(threads, Math.floor(total / MIN_SEG_SIZE) || 1));
  const base = Math.floor(total / n);
  const segs = [];
  for (let i = 0; i < n; i += 1) {
    const start = i * base;
    const end = i === n - 1 ? total - 1 : start + base - 1;
    segs.push({ start, end, done: 0, flushed: 0 });
  }
  return segs;
}

function loadState(stateFile, total) {
  try {
    if (!fs.existsSync(stateFile)) return null;
    const s = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (!s || s.total !== total || !Array.isArray(s.segs) || !s.segs.length) return null;
    return {
      total,
      segs: s.segs.map((x) => ({
        start: x.start, end: x.end, done: x.done || 0, flushed: x.done || 0,
      })),
    };
  } catch (_) { return null; }
}

function saveState(stateFile, state) {
  try {
    const tmp = stateFile + '.tmp';
    const plain = { total: state.total, segs: state.segs.map((s) => ({ start: s.start, end: s.end, done: s.flushed })) };
    fs.writeFileSync(tmp, JSON.stringify(plain));
    fs.renameSync(tmp, stateFile);
  } catch (_) { /* ignore */ }
}

/** 单段：从 start+flushed 一直拉到 end，带重试与在途窗口 */
async function fetchSegment({ mirrorNext, seg, fd, meter, token, slow, hasNext }) {
  let tries = 0;
  let lastErr = null;
  const need = () => seg.end - seg.start + 1;

  while (seg.flushed < need()) {
    if (token.cancelled) throw new Error('已取消');
    if (tries >= MAX_TRIES) throw lastErr || new Error('分段重试次数用尽');

    const url = mirrorNext();          // 每次尝试都轮换镜像，单源被限速也能叠加带宽
    const from = seg.start + seg.flushed;
    const headers = Object.assign({ Range: `bytes=${from}-${seg.end}` }, BASE_HEADERS);

    try {
      const { res } = await openUrl(url, headers);
      const code = res.statusCode || 0;
      if (code === 200) {
        res.destroy();
        const e = new Error('RANGE_IGNORED');
        e.code = 'RANGE_IGNORED';
        throw e;
      }
      if (code !== 206) {
        res.resume();
        throw new Error(`HTTP ${code}`);
      }

      await new Promise((resolve, reject) => {
        let over = false;
        let inflight = 0;
        const pendings = [];

        const finish = (err) => {
          if (over) return;
          over = true;
          Promise.allSettled(pendings).then(() => (err ? reject(err) : resolve()));
        };

        res.on('data', (chunk) => {
          if (over) return;
          if (token.cancelled) { res.destroy(); finish(new Error('已取消')); return; }
          const pos = seg.start + seg.done;
          seg.done += chunk.length;
          inflight += chunk.length;
          const p = writeAt(fd, chunk, pos).then(() => {
            seg.flushed += chunk.length;
            inflight -= chunk.length;
            meter.add(chunk.length);
            tries = 0;
            if (!over && inflight < INFLIGHT_CAP / 2) res.resume();
          }).catch((e) => { res.destroy(); finish(e); });
          pendings.push(p);
          if (inflight >= INFLIGHT_CAP) res.pause();
        });
        res.on('end', () => finish(null));
        res.on('aborted', () => finish(new Error('连接中断')));
        res.on('error', (e) => finish(e));
      });

      if (seg.flushed >= need()) return true;
      throw new Error('连接提前结束');
    } catch (e) {
      if (e.message === '已取消') throw e;
      if (e.code === 'RANGE_IGNORED') throw e;
      lastErr = e;
      tries += 1;
      if (slow() && hasNext) {
        const err = new Error('SOURCE_SLOW');
        err.code = 'SOURCE_SLOW';
        throw err;
      }
      const wait = Math.min(8000, 600 * Math.pow(1.7, tries));
      log.warn('download', `分段重试 ${tries}/${MAX_TRIES}：${e.message}`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  return true;
}

async function segmented({ mirrors, total, partFile, stateFile, token, threads, onProgress, hasNext }) {
  const state = loadState(stateFile, total) || { total, segs: planSegments(total, threads) };

  const flags = fs.existsSync(partFile) ? 'r+' : 'w+';
  const fd = fs.openSync(partFile, flags);
  try { fs.ftruncateSync(fd, total); } catch (_) { /* ignore */ }

  let mi = 0;
  const mirrorNext = () => mirrors[mi++ % mirrors.length].url;
  const meter = makeMeter(total, onProgress, mirrors[0].url);
  const already = state.segs.reduce((a, s) => a + s.flushed, 0);
  meter.set(already);
  if (already > 0) log.info('download', `续传：已有 ${(already / MB).toFixed(1)}MB / ${(total / MB).toFixed(1)}MB`);

  // 慢速判定：20 秒平均速度
  let win = [];
  const winTimer = setInterval(() => win.push({ t: Date.now(), b: meter.get() }), 2000);
  if (winTimer.unref) winTimer.unref();
  const isSlow = () => {
    const now = Date.now();
    win = win.filter((w) => now - w.t < SLOW_WINDOW_MS);
    if (win.length < 4) return false;
    const first = win[0];
    const last = win[win.length - 1];
    const dt = (last.t - first.t) / 1000;
    if (dt < 8) return false;
    return (last.b - first.b) / dt < SLOW_BPS;
  };

  const saveTimer = setInterval(() => saveState(stateFile, state), 2000);
  if (saveTimer.unref) saveTimer.unref();

  const workers = state.segs.map((seg) => fetchSegment({
    mirrorNext, seg, fd, meter, token, slow: isSlow, hasNext,
  }));

  try {
    const results = await Promise.all(workers.map((p) => p.then(() => true).catch((e) => e)));
    const slowHit = results.find((r) => r && r.code === 'SOURCE_SLOW');
    if (slowHit) { const e = new Error('SOURCE_SLOW'); e.code = 'SOURCE_SLOW'; throw e; }
    const bad = results.find((r) => r instanceof Error);
    if (bad) throw bad;
    const done = state.segs.reduce((a, s) => a + s.flushed, 0);
    if (done !== total) throw new Error(`分段汇总不符（${done} != ${total}）`);
    return done;
  } finally {
    clearInterval(winTimer);
    clearInterval(saveTimer);
    saveState(stateFile, state);
    meter.stop();
    try { fs.closeSync(fd); } catch (_) { /* ignore */ }
  }
}

/* ----------------------------- 单连接兜底 ----------------------------- */

function singleStream(url, partFile, minSize, token, onProgress) {
  return new Promise((resolve, reject) => {
    let startOffset = 0;
    try {
      if (fs.existsSync(partFile)) startOffset = fs.statSync(partFile).size;
    } catch (_) { /* ignore */ }

    const headers = Object.assign({}, BASE_HEADERS);
    if (startOffset > 0) headers.Range = `bytes=${startOffset}-`;

    openUrl(url, headers).then(({ res }) => {
      const code = res.statusCode || 0;
      if (!(code === 200 || code === 206)) {
        res.resume();
        return reject(new Error(`HTTP ${code}`));
      }
      let total = 0;
      if (code === 206 && res.headers['content-range']) {
        const m = /\/(\d+)\s*$/.exec(res.headers['content-range']);
        if (m) total = Number(m[1]);
      } else if (res.headers['content-length']) {
        total = Number(res.headers['content-length']);
        if (code === 200 && startOffset > 0) startOffset = 0;
      }
      const ws = fs.createWriteStream(partFile, { flags: code === 206 && startOffset > 0 ? 'a' : 'w' });
      let received = startOffset;
      let lastTick = Date.now();
      let lastBytes = received;
      let speed = 0;

      const tick = () => {
        const now = Date.now();
        if (now - lastTick > TICK_MS) {
          speed = (received - lastBytes) / ((now - lastTick) / 1000);
          lastTick = now;
          lastBytes = received;
        }
        if (onProgress) {
          onProgress({
            received, total: total || 0, percent: total ? Math.min(100, (received / total) * 100) : 0, speed, url, threads: 1,
          });
        }
      };

      res.on('data', (chunk) => {
        if (token.cancelled) { res.destroy(); return; }
        received += chunk.length;
        ws.write(chunk);
        tick();
      });
      res.on('end', () => {
        ws.end(() => {
          try {
            const size = fs.statSync(partFile).size;
            if (minSize && size < minSize) {
              return reject(new Error(`文件不完整（${(size / MB).toFixed(1)}MB < ${(minSize / MB).toFixed(1)}MB）`));
            }
            resolve({ path: partFile, bytes: size });
          } catch (e) { reject(e); }
        });
      });
      res.on('error', (e) => { try { ws.end(); } catch (_) { /* ignore */ } reject(e); });
    }).catch(reject);
  });
}

/* ------------------------------- 对外接口 ------------------------------ */

/** 并发探测所有镜像：留下能用、体积一致的，作为并行源池 */
async function probeAll(urls) {
  const seen = new Map();
  await Promise.all(urls.map(async (u) => {
    const i = await probe(u);
    if (i.ok && i.total > 0 && !seen.has(i.total)) {
      seen.set(i.total, { url: u, total: i.total, range: i.range });
    } else if (i.ok && i.total > 0) {
      // 同体积视为同一文件的镜像，一起入池
      const g = seen.get(i.total);
      if (g) (g.extra = g.extra || []).push(u);
    }
  }));
  const groups = [...seen.values()];
  if (!groups.length) return { mirrors: [], total: 0 };
  // 体积最大的一组最可信（避免拿到错误页）
  groups.sort((a, b) => b.total - a.total);
  const best = groups[0];
  const pool = [{ url: best.url, total: best.total, range: best.range }]
    .concat((best.extra || []).map((u) => ({ url: u, total: best.total, range: best.range })));
  return { mirrors: pool, total: best.total };
}

/** 已保留的进度百分比（按段内已落盘字节求和，part 是预分配的不能看体积） */
function keptPercent(partFile, stateFile) {
  try {
    const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (!st || !st.total || !Array.isArray(st.segs)) return 0;
    const done = st.segs.reduce((a, s) => a + (s.done || 0), 0);
    return Math.min(99, Math.floor((done / st.total) * 100));
  } catch (_) { return 0; }
}

/** 把预分配的 part 截断成「从头连续的一段」，让单连接续传能正确接着下（不丢前面前缀） */
function truncateToPrefix(partFile, stateFile) {
  try {
    const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (!st || !Array.isArray(st.segs)) return 0;
    const segs = st.segs.slice().sort((a, b) => a.start - b.start);
    let prefix = 0;
    for (const s of segs) {
      if (s.start > prefix) break;
      const end = s.start + (s.done || 0);
      if (end > prefix) prefix = end;
      if (end < s.end + 1) break;
    }
    if (prefix > 0 && fs.existsSync(partFile)) {
      const fd = fs.openSync(partFile, 'r+');
      try { fs.ftruncateSync(fd, prefix); } finally { fs.closeSync(fd); }
    }
    try { fs.unlinkSync(stateFile); } catch (_) { /* ignore */ }
    return prefix;
  } catch (_) { return 0; }
}

async function download({ urls, dest, onProgress, minSize = 0, token = {}, threads = 16 }) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const partFile = dest + '.part';
  const stateFile = dest + '.part.json';
  let lastErr = null;

  const nThreads = Math.max(1, Math.min(32, Number(threads) || 16));

  /** 多镜像并行：把所有可用源同时拉起来分段 */
  const tryMulti = async () => {
    const { mirrors, total } = await probeAll(urls);
    if (!mirrors.length) throw new Error('所有下载源都探测失败');
    const small = total < 4 * MB;
    const rangeless = mirrors.every((m) => !m.range);
    if (rangeless || small) return null;   // 交给单连接兜底
    const pool = mirrors.filter((m) => m.range);
    log.info('download', `${path.basename(dest)}：${total ? (total / MB).toFixed(1) + 'MB' : '未知大小'}，`
      + `${nThreads} 线程 / ${pool.length} 个镜像并行`);
    const done = await segmented({
      mirrors: pool, total, partFile, stateFile, token, threads: nThreads, onProgress,
      hasNext: pool.length > 1 || urls.length > 1,
    });
    const size = fs.statSync(partFile).size;
    if (minSize && size < minSize) throw new Error(`文件不完整（${(size / MB).toFixed(1)}MB）`);
    if (size !== done) throw new Error('落盘体积与分段汇总不符');
    fs.renameSync(partFile, dest);
    try { fs.unlinkSync(stateFile); } catch (_) { /* ignore */ }
    if (onProgress) {
      onProgress({ received: size, total: size, percent: 100, speed: 0, url: pool[0].url, threads: nThreads, mirrors: pool.length, finished: true });
    }
    log.info('download', `${path.basename(dest)} 完成：${(size / MB).toFixed(1)}MB，${nThreads} 线程 × ${pool.length} 镜像`);
    return { path: dest, bytes: size };
  };

  let tryAgain = true;
  try {
    if (token.cancelled) throw new Error('已取消');
    // 多镜像分段失败不再清空进度：重试两轮，段内各自按已落盘字节续传
    for (let round = 0; round < 3; round += 1) {
      try {
        const multi = await tryMulti();
        if (multi) return multi;
        break;
      } catch (e) {
        if (token.cancelled || e.message === '已取消') throw new Error('已取消');
        if (e.code === 'RANGE_IGNORED') throw e;
        lastErr = e;
        const pct = keptPercent(partFile, stateFile);
        log.warn('download', `多镜像分段失败（第${round + 1}轮）-> ${e.message}` + (pct ? `，已保留 ${pct}% 进度` : ''));
        if (round < 2) await new Promise((r) => setTimeout(r, 3000 * (round + 1)));
      }
    }
  } catch (e) {
    if (token.cancelled || e.message === '已取消') throw new Error('已取消');
    if (e.code !== 'RANGE_IGNORED') lastErr = lastErr || e;
    if (e.code === 'RANGE_IGNORED') {
      log.warn('download', '服务器忽略 Range，退化单连接');
      for (const f of [partFile, stateFile]) { try { fs.unlinkSync(f); } catch (_) { /* ignore */ } }
      tryAgain = true;
    } else {
      // 分段彻底不通：把 part 截到「连续前缀」，保证单连接续传口径一致，绝不整包重下
      const prefix = truncateToPrefix(partFile, stateFile);
      log.warn('download', `多镜像分段不可用 -> 改单连接兜底，本轮沿用 ${(prefix / MB).toFixed(1)}MB`);
      tryAgain = true;
    }
  }
  if (!tryAgain) throw lastErr || new Error('下载失败');

  for (let i = 0; i < urls.length; i += 1) {
    const url = urls[i];
    if (token.cancelled) throw new Error('已取消');
    try {
      const r = await singleStream(url, partFile, minSize, token, onProgress);
      fs.renameSync(partFile, dest);
      try { fs.unlinkSync(stateFile); } catch (_) { /* ignore */ }
      if (onProgress) onProgress({ received: r.bytes, total: r.bytes, percent: 100, speed: 0, url, threads: 1, finished: true });
      return { path: dest, bytes: r.bytes };
    } catch (e) {
      if (token.cancelled || e.message === '已取消') throw new Error('已取消');
      lastErr = e;
      log.warn('download', `地址失败 ${url} -> ${e.message}`);
    }
  }
  // 全部地址都失败：part 与 part.json 一律保留，用户点「重试」能接着下，不从头再来
  const why = lastErr ? lastErr.message : '未知原因';
  throw new Error(`${why}（进度已保留，点「重试」可续传）`);
}

function head(url) {
  return probe(url).then((p) => ({
    ok: p.ok, status: p.code, size: p.total, range: p.range, error: p.error,
  }));
}

module.exports = { download, head, UA };
