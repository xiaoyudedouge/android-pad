'use strict';
/**
 * 极简 ZIP 解压（纯 Node，无第三方依赖）
 * 只做我们需要的：中央目录解析 + store/deflate 两种压缩方式。
 * Windows 上第二大的坑就是“没有解压工具”，所以自己实现一份。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function findEOCD(buf) {
  const sig = 0x06054b50;
  const start = Math.max(0, buf.length - 66000);
  for (let i = buf.length - 22; i >= start; i--) {
    if (buf.readUInt32LE(i) === sig) return i;
  }
  return -1;
}

function extract(zipFile, outDir, opts = {}) {
  const buf = fs.readFileSync(zipFile);
  const eocd = findEOCD(buf);
  if (eocd < 0) throw new Error('不是有效的 ZIP 文件（未找到目录结尾）');
  let count = buf.readUInt16LE(eocd + 10);
  let cdOffset = buf.readUInt32LE(eocd + 16);

  // ZIP64
  if (count === 0xffff || cdOffset === 0xffffffff) {
    for (let i = eocd - 20; i >= 0; i--) {
      if (buf.readUInt32LE(i) === 0x07064b50) {
        const z64 = Number(buf.readBigUInt64LE(i + 8));
        if (buf.readUInt32LE(z64) === 0x06064b50) {
          count = Number(buf.readBigUInt64LE(z64 + 32));
          cdOffset = Number(buf.readBigUInt64LE(z64 + 48));
        }
        break;
      }
    }
  }

  const written = [];
  let p = cdOffset;
  const rootAbs = path.resolve(outDir);

  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    let compSize = buf.readUInt32LE(p + 20);
    let uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    let localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen).replace(/\\/g, '/');

    // ZIP64 扩展字段
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
      let e = p + 46 + nameLen;
      const eEnd = e + extraLen;
      while (e + 4 <= eEnd) {
        const hid = buf.readUInt16LE(e);
        const hsz = buf.readUInt16LE(e + 2);
        if (hid === 0x0001) {
          let q = e + 4;
          if (uncompSize === 0xffffffff) { uncompSize = Number(buf.readBigUInt64LE(q)); q += 8; }
          if (compSize === 0xffffffff) { compSize = Number(buf.readBigUInt64LE(q)); q += 8; }
          if (localOffset === 0xffffffff) { localOffset = Number(buf.readBigUInt64LE(q)); q += 8; }
        }
        e += 4 + hsz;
      }
    }

    p += 46 + nameLen + extraLen + commentLen;

    if (!name || name.endsWith('/')) continue;
    const target = path.resolve(rootAbs, name);
    if (!target.startsWith(rootAbs + path.sep) && target !== rootAbs) continue; // 防目录穿越

    const lhNameLen = buf.readUInt16LE(localOffset + 26);
    const lhExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lhNameLen + lhExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);
    let out;
    if (method === 0) out = raw;
    else if (method === 8) out = zlib.inflateRawSync(raw);
    else if (method === 12) throw new Error('不支持 bzip2 压缩的 ZIP');
    else continue;

    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, out);
    written.push(name);
    if (opts.onFile) opts.onFile(name, written.length, count);
  }
  return written;
}

/** 把 zip 里的某个前缀目录“提升”出来（platform-tools/ -> 根） */
function flattenDir(dir, prefix) {
  const src = path.join(dir, prefix);
  if (!fs.existsSync(src)) return;
  for (const name of fs.readdirSync(src)) {
    fs.renameSync(path.join(src, name), path.join(dir, name));
  }
  try { fs.rmdirSync(src); } catch (_) { /* ignore */ }
}

module.exports = { extract, flattenDir };
