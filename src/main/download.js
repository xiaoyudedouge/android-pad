'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { URL } = require('url');
const log = require('./logger');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 AndroidPad/1.2';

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
    }, (res) => {
      const code = res.statusCode || 0;
      if (code >= 300 && code < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        return openUrl(next, headers, redirects + 1).then(resolve, reject);
      }
      resolve({ res, finalUrl: url });
    });
    req.on('timeout', () => { req.destroy(new Error('连接超时')); });
    req.on('error', reject);
    req.__open = true;
  });
}

/**
 * 断点续传下载
 * @param {Array<string>} urls 候选地址（按顺序尝试）
 */
async function download({ urls, dest, onProgress, minSize = 0, token = {} }) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const partFile = dest + '.part';
  let lastErr = null;

  for (const url of urls) {
    try {
      const result = await tryOne(url, partFile, dest, onProgress, minSize, token);
      return result;
    } catch (e) {
      if (token.cancelled) throw new Error('已取消');
      lastErr = e;
      log.warn('download', `地址失败 ${url} -> ${e.message}`);
    }
  }
  throw lastErr || new Error('所有下载地址都失败了');
}

function tryOne(url, partFile, dest, onProgress, minSize, token) {
  return new Promise((resolve, reject) => {
    let startOffset = 0;
    try {
      if (fs.existsSync(partFile)) startOffset = fs.statSync(partFile).size;
    } catch (_) { /* ignore */ }

    const headers = {
      'User-Agent': UA,
      'Accept': '*/*',
      'Accept-Encoding': 'identity',
      'Connection': 'keep-alive',
    };
    if (startOffset > 0) headers['Range'] = `bytes=${startOffset}-`;

    openUrl(url, headers).then(({ res }) => {
      const code = res.statusCode || 0;
      if (!(code === 200 || code === 206)) {
        res.resume();
        return reject(new Error(`HTTP ${code}`));
      }
      let total = 0;
      if (code === 206 && res.headers['content-range']) {
        const m = /\/(\d+)$/.exec(res.headers['content-range']);
        if (m) total = Number(m[1]);
      } else if (res.headers['content-length']) {
        total = Number(res.headers['content-length']);
        if (code === 200 && startOffset > 0) {
          // 服务器不支持续传，从头写
          startOffset = 0;
        }
      }
      const mode = code === 206 && startOffset > 0 ? 'a' : 'w';
      const ws = fs.createWriteStream(partFile, { flags: mode });
      let received = startOffset;
      let lastTick = Date.now();
      let lastBytes = received;
      let speed = 0;
      let done = 0;

      const tick = () => {
        const now = Date.now();
        if (now - lastTick > 320) {
          speed = (received - lastBytes) / ((now - lastTick) / 1000);
          lastTick = now;
          lastBytes = received;
        }
        if (onProgress) {
          onProgress({
            received,
            total: total || 0,
            percent: total ? Math.min(100, (received / total) * 100) : 0,
            speed,
            url,
          });
        }
      };

      res.on('data', (chunk) => {
        if (token.cancelled) { res.destroy(); return; }
        received += chunk.length;
        done += chunk.length;
        ws.write(chunk);
        tick();
      });
      res.on('end', () => {
        ws.end(() => {
          try {
            const size = fs.statSync(partFile).size;
            if (minSize && size < minSize) {
              return reject(new Error(`文件不完整（${(size / 1048576).toFixed(1)}MB < ${(minSize / 1048576).toFixed(1)}MB）`));
            }
            fs.renameSync(partFile, dest);
            if (onProgress) onProgress({ received: size, total: size, percent: 100, speed: 0, url, finished: true });
            resolve({ path: dest, bytes: size });
          } catch (e) { reject(e); }
        });
      });
      res.on('error', (e) => { try { ws.end(); } catch (_) { /* ignore */ } reject(e); });
    }).catch(reject);
  });
}

function head(url) {
  return new Promise((resolve) => {
    openUrl(url, { 'User-Agent': UA, 'Accept': '*/*', 'Accept-Encoding': 'identity' })
      .then(({ res, finalUrl }) => {
        resolve({
          ok: (res.statusCode || 0) < 400,
          status: res.statusCode,
          size: Number(res.headers['content-length'] || 0),
          finalUrl,
        });
        res.resume();
      })
      .catch((e) => resolve({ ok: false, status: 0, size: 0, error: e.message }));
  });
}

module.exports = { download, head, UA };
