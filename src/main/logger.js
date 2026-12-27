'use strict';
const fs = require('fs');
const path = require('path');
const { P } = require('./config');

let stream = null;
let streamDay = '';
const listeners = new Set();

function dayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function openStream() {
  const day = dayStr();
  if (stream && streamDay === day) return stream;
  try { stream && stream.end(); } catch (_) { /* ignore */ }
  try { fs.mkdirSync(P.logs, { recursive: true }); } catch (_) { /* ignore */ }
  stream = fs.createWriteStream(path.join(P.logs, `app-${day}.log`), { flags: 'a' });
  streamDay = day;
  return stream;
}

function write(level, scope, msg) {
  const line = `[${new Date().toISOString()}] [${level}] [${scope}] ${msg}`;
  try { openStream().write(line + '\n'); } catch (_) { /* ignore */ }
  for (const fn of listeners) {
    try { fn({ level, scope, msg, time: Date.now() }); } catch (_) { /* ignore */ }
  }
  return line;
}

const log = {
  info: (scope, msg) => write('INFO', scope, msg),
  warn: (scope, msg) => write('WARN', scope, msg),
  error: (scope, msg) => write('ERROR', scope, msg),
  raw: (scope, msg) => write('RAW', scope, msg),
  on: (fn) => { listeners.add(fn); },
  off: (fn) => { listeners.delete(fn); },
};

module.exports = log;
