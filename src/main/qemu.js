'use strict';
/**
 * QEMU 引擎管理：探测、安装、启动、停止、QMP 控制
 */
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const log = require('./logger');
const { WsProxy } = require('./wsproxy');
const { P, get } = require('./config');

const isWin = process.platform === 'win32';
const EXE = isWin ? '.exe' : '';

function q(p) { return String(p).replace(/\\/g, '/'); }

function freePort(start, used = new Set()) {
  return new Promise((resolve, reject) => {
    let port = start;
    const tryOne = () => {
      if (port > start + 200) return reject(new Error('找不到空闲端口'));
      if (used.has(port)) { port++; return tryOne(); }
      const srv = net.createServer();
      srv.once('error', () => { port++; tryOne(); });
      srv.once('listening', () => { srv.close(() => { used.add(port); resolve(port); }); });
      srv.listen(port, '127.0.0.1');
    };
    tryOne();
  });
}

function waitPort(port, timeout = 12000) {
  const deadline = Date.now() + timeout;
  return new Promise((resolve) => {
    const attempt = () => {
      if (Date.now() > deadline) return resolve(false);
      const sock = net.connect({ host: '127.0.0.1', port }, () => { sock.destroy(); resolve(true); });
      sock.on('error', () => { sock.destroy(); setTimeout(attempt, 250); });
      sock.setTimeout(1500, () => { sock.destroy(); setTimeout(attempt, 250); });
    };
    attempt();
  });
}

/* ---------------------------------- QMP ---------------------------------- */
class Qmp {
  constructor(sock) {
    this.sock = sock;
    this.buf = '';
    this.waiters = [];
    this.ready = false;
    sock.setEncoding('utf8');
    sock.on('data', (d) => this._onData(d));
    sock.on('error', () => { /* ignore */ });
    sock.on('close', () => { this.ready = false; });
  }

  _onData(chunk) {
    this.buf += chunk;
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch (_) { continue; }
      if (msg.QMP) continue; // greeting
      if (msg.event) continue;
      const w = this.waiters.shift();
      if (w) { clearTimeout(w.timer); w.resolve(msg); }
    }
  }

  send(cmd) {
    return new Promise((resolve) => {
      if (!this.sock || this.sock.destroyed) return resolve({ error: { desc: 'QMP 未连接' } });
      const w = { resolve };
      w.timer = setTimeout(() => {
        const i = this.waiters.indexOf(w);
        if (i >= 0) this.waiters.splice(i, 1);
        resolve({ error: { desc: 'QMP 超时' } });
      }, 6000);
      this.waiters.push(w);
      try {
        this.sock.write(JSON.stringify({ execute: cmd.name, arguments: cmd.args || {} }) + '\n');
      } catch (e) {
        clearTimeout(w.timer);
        resolve({ error: { desc: e.message } });
      }
    });
  }

  async handshake() {
    const r = await this.send({ name: 'qmp_capabilities' });
    this.ready = !r.error;
    return this.ready;
  }

  /** 走 human-monitor-command，可以执行 sendkey / savevm 等 HMP 命令 */
  async hmp(line) {
    return this.send({ name: 'human-monitor-command', args: { 'command-line': line } });
  }

  close() { try { this.sock.destroy(); } catch (_) { /* ignore */ } }
}

/* -------------------------------- 引擎类 --------------------------------- */
class Emulator extends EventEmitter {
  constructor() {
    super();
    this.proc = null;
    this.qmp = null;
    this.state = 'idle';
    this.info = { vncPort: 0, adbPort: 0, qmpPort: 0, wsPort: 0, accel: '', androidReady: false, uptime: 0, startAt: 0 };
    this.wsProxy = null;
    this._stopping = false;
  }

  setState(state, extra = {}) {
    this.state = state;
    this.emit('status', { state, ...this.info, ...extra });
  }

  /* ------------------------------ 探测与安装 ------------------------------ */
  resolveQemu() {
    const cfg = get();
    const cands = [];
    if (cfg.engine.qemuPath) cands.push(cfg.engine.qemuPath);
    cands.push(path.join(P.qemuDir, `qemu-system-x86_64${EXE}`));
    if (isWin) {
      cands.push('C:\\Program Files\\qemu\\qemu-system-x86_64.exe');
      cands.push('C:\\Program Files (x86)\\qemu\\qemu-system-x86_64.exe');
    }
    for (const c of cands) {
      try { if (c && fs.existsSync(c)) return c; } catch (_) { /* ignore */ }
    }
    return null;
  }

  resolveQemuImg(qemuPath) {
    const dir = path.dirname(qemuPath || '');
    const cand = dir ? path.join(dir, `qemu-img${EXE}`) : '';
    if (cand && fs.existsSync(cand)) return cand;
    return null;
  }

  /** 用 `-accel help` 探测可用的硬件加速器，不需要真正启动虚拟机 */
  async detectAccels(qemuPath) {
    return new Promise((resolve) => {
      execFile(qemuPath, ['-accel', 'help'], { timeout: 8000, windowsHide: true }, (err, stdout, stderr) => {
        const text = `${stdout || ''}${stderr || ''}`;
        const list = text.split(/\r?\n/).map((s) => s.trim().toLowerCase()).filter(Boolean);
        resolve({
          whpx: list.includes('whpx'),
          hax: list.includes('hax'),
          tcg: list.includes('tcg') || true,
          raw: text,
        });
      });
    });
  }

  /* -------------------------------- 磁盘 -------------------------------- */
  async ensureDisk(qemuPath, sizeGB) {
    const disk = P.diskFile;
    if (fs.existsSync(disk)) return disk;
    const img = this.resolveQemuImg(qemuPath);
    if (!img) throw new Error('找不到 qemu-img.exe，无法创建虚拟磁盘');
    fs.mkdirSync(P.images, { recursive: true });
    await new Promise((resolve, reject) => {
      execFile(img, ['create', '-f', 'qcow2', disk, `${sizeGB}G`], { timeout: 60000, windowsHide: true }, (err, so, se) => {
        if (err) return reject(new Error(`创建虚拟磁盘失败：${se || err.message}`));
        resolve();
      });
    });
    log.info('qemu', `已创建虚拟磁盘 ${disk} (${sizeGB}GB 动态分配)`);
    return disk;
  }

  async diskInfo(qemuPath) {
    const img = this.resolveQemuImg(qemuPath);
    if (!img || !fs.existsSync(P.diskFile)) return null;
    return new Promise((resolve) => {
      execFile(img, ['info', '--output=json', P.diskFile], { timeout: 15000, windowsHide: true }, (err, so) => {
        if (err) return resolve(null);
        try { resolve(JSON.parse(so)); } catch (_) { resolve(null); }
      });
    });
  }

  /* -------------------------------- 参数 -------------------------------- */
  buildArgs({ installer = false, accel = 'tcg', audio = true } = {}) {
    const cfg = get();
    const dev = cfg.device;
    const perf = cfg.perf;
    const disk = P.diskFile;
    const a = [];

    a.push('-name', 'Android Pad');
    a.push('-machine', 'pc');
    if (accel && accel !== 'none') a.push('-accel', accel);
    a.push('-cpu', accel === 'whpx' ? 'max' : 'max');
    a.push('-smp', String(Math.max(1, Math.min(16, perf.cpu || 4))));
    a.push('-m', String(Math.max(1024, perf.ram || 4096)));
    a.push('-rtc', 'base=localtime');

    // 主磁盘
    if ((perf.diskMode || 'ahci') === 'virtio') {
      a.push('-drive', `file=${q(disk)},if=none,id=hd0,format=qcow2,cache=writeback`);
      a.push('-device', 'virtio-blk-pci,drive=hd0,bootindex=1');
    } else {
      a.push('-drive', `file=${q(disk)},if=ide,format=qcow2,cache=writeback`);
    }

    // 安装光盘
    const iso = cfg.system.imagePath;
    if (iso && fs.existsSync(iso) && (installer || !cfg.system.installed)) {
      a.push('-drive', `file=${q(iso)},media=cdrom,readonly=on`);
    }

    a.push('-boot', installer ? 'order=d,menu=on' : (cfg.perf.bootFromDisk ? 'order=c' : 'order=dc'));

    // 显卡
    const gpu = perf.gpu || 'std';
    if (gpu === 'virtio') a.push('-device', 'virtio-vga');
    else a.push('-vga', 'std');

    // 输入设备：usb-tablet 提供绝对坐标（鼠标指针不漂移）
    a.push('-device', 'qemu-xhci,id=xhci');
    a.push('-device', 'usb-tablet,bus=xhci.0,id=tab0');
    a.push('-device', 'usb-kbd,bus=xhci.0,id=kbd0');

    // 网络 + adb 转发
    a.push('-netdev', `user,id=net0,hostfwd=tcp:127.0.0.1:${this.info.adbPort}-:5555`);
    a.push('-device', 'virtio-net-pci,netdev=net0');

    // 显示：VNC 给内嵌画面，QMP 给控制
    a.push('-vnc', `127.0.0.1:${this.info.vncPort - 5900}`);
    a.push('-qmp', `tcp:127.0.0.1:${this.info.qmpPort},server=on,wait=off`);

    if (audio) {
      // audiodev 必须先定义、再由设备用 audiodev= 引用；
      // 以前把 -audiodev 放在 -device 之后且 hda-duplex 没写 audiodev=，
      // QEMU 会直接报 “no default audio driver available” 退出，整台虚拟机起不来。
      a.push('-audiodev', 'dsound,id=snd0');
      a.push('-device', 'intel-hda');
      a.push('-device', 'hda-duplex,audiodev=snd0');
    }

    return a;
  }

  /* -------------------------------- 启动 -------------------------------- */
  async start({ installer = false } = {}) {
    if (this.proc) return this.info;
    const cfg = get();
    const qemu = this.resolveQemu();
    if (!qemu) throw new Error('还没有安装虚拟机引擎（QEMU），请先在初始化向导里下载');

    this.setState('preparing');
    const used = new Set();
    this.info.vncPort = await freePort(5901, used);
    this.info.qmpPort = await freePort(4445, used);
    this.info.adbPort = await freePort(5555, used);

    // noVNC 只会说 WebSocket，用自带的代理把 ws 转成 QEMU 的裸 VNC
    try {
      if (this.wsProxy) await this.wsProxy.close();
      this.wsProxy = new WsProxy();
      this.info.wsPort = await this.wsProxy.listen(this.info.vncPort);
      log.info('qemu', `WebSocket 画面代理已监听 ${this.info.wsPort} -> ${this.info.vncPort}`);
    } catch (e) {
      log.error('qemu', `画面代理启动失败：${e.message}`);
    }
    log.info('qemu', `端口 VNC=${this.info.vncPort} QMP=${this.info.qmpPort} ADB=${this.info.adbPort}`);

    const accels = await this.detectAccels(qemu);
    log.info('qemu', `可用加速器：${accels.raw.replace(/\s+/g, ' ') || '未知'}`);

    const wanted = cfg.perf.accel || 'auto';
    let order;
    if (wanted === 'auto') {
      order = accels.whpx ? ['whpx', 'tcg'] : ['tcg'];
    } else if (wanted === 'haxm') {
      order = accels.hax ? ['hax', 'tcg'] : ['tcg'];
    } else {
      order = [wanted];
    }

    const attempts = [];
    for (const acc of order) {
      attempts.push({ accel: acc, audio: !!cfg.perf.audio });
      if (cfg.perf.audio) attempts.push({ accel: acc, audio: false });
    }

    fs.mkdirSync(P.logs, { recursive: true });
    let lastErr = '';

    for (const att of attempts) {
      this.setState('starting', { accel: att.accel });
      const args = this.buildArgs({ installer, accel: att.accel, audio: att.audio });
      log.info('qemu', `启动：${qemu} ${args.join(' ')}`);
      const child = spawn(qemu, args, { windowsHide: true, cwd: path.dirname(qemu) });
      this.proc = child;

      let earlyExit = false;
      let errBuf = '';
      child.stdout.on('data', (d) => log.raw('qemu-out', String(d).trim()));
      child.stderr.on('data', (d) => {
        const s = String(d).trim();
        errBuf += s + '\n';
        if (s) log.warn('qemu', s);
      });
      child.on('exit', (code) => {
        earlyExit = true;
        log.info('qemu', `进程退出 code=${code}`);
        if (this.proc === child) {
          this.proc = null;
          if (this.qmp) { this.qmp.close(); this.qmp = null; }
          if (!this._stopping) this.setState('stopped', { code, tail: errBuf.split('\n').slice(-6).join('\n') });
          this._stopping = false;
        }
      });

      const ok = await waitPort(this.info.vncPort, 12000);
      if (ok && !earlyExit) {
        this.info.accel = att.accel;
        this.info.startAt = Date.now();
        // 连接 QMP
        try {
          const sock = net.connect({ host: '127.0.0.1', port: this.info.qmpPort });
          await new Promise((res, rej) => {
            sock.once('connect', res);
            sock.once('error', rej);
            setTimeout(() => rej(new Error('QMP 连接超时')), 5000);
          });
          this.qmp = new Qmp(sock);
          await this.qmp.handshake();
          log.info('qemu', 'QMP 已连接');
        } catch (e) {
          log.warn('qemu', `QMP 连接失败：${e.message}`);
        }
        this.setState('running', { accel: att.accel });
        this._pollAndroid();
        return this.info;
      }

      lastErr = errBuf || '虚拟机未能在预期时间内启动';
      log.warn('qemu', `加速器 ${att.accel}${att.audio ? '+音频' : ''} 启动失败，尝试下一种组合`);
      try { child.kill(); } catch (_) { /* ignore */ }
      if (this.proc === child) this.proc = null;
      await new Promise((r) => setTimeout(r, 1200));
    }

    this.setState('error', { message: lastErr });
    throw new Error(`虚拟机启动失败：${lastErr.split('\n')[0] || '未知原因'}`);
  }

  /** 轮询 Android 是否开机完成（adb） */
  _pollAndroid() {
    const adb = require('./adb');
    const started = Date.now();
    const tick = async () => {
      if (!this.proc || this._stopping) return;
      if (Date.now() - started > 300000) return;
      const ready = await adb.isAndroidReady(this.info.adbPort);
      if (ready) {
        this.info.androidReady = true;
        this.setState('running', { androidReady: true });
        return;
      }
      setTimeout(tick, 3000);
    };
    setTimeout(tick, 4000);
  }

  async stop() {
    if (!this.proc) { this.setState('stopped'); return; }
    this._stopping = true;
    this.setState('stopping');
    try {
      if (this.qmp) await this.qmp.hmp('quit');
    } catch (_) { /* ignore */ }
    await new Promise((r) => setTimeout(r, 1500));
    if (this.proc) {
      try { this.proc.kill(); } catch (_) { /* ignore */ }
    }
    await new Promise((r) => setTimeout(r, 600));
    this.proc = null;
    if (this.qmp) { this.qmp.close(); this.qmp = null; }
    if (this.wsProxy) { await this.wsProxy.close(); this.wsProxy = null; }
    this.info.androidReady = false;
    this._stopping = false;
    this.setState('stopped');
  }

  /* -------------------------------- 控制 -------------------------------- */
  static KEY = {
    enter: 'ret', back: 'esc', tab: 'tab', space: 'spc', up: 'up', down: 'down', left: 'left', right: 'right',
    esc: 'esc', f1: 'f1', f2: 'f2', f3: 'f3', f4: 'f4', f5: 'f5', f6: 'f6', f10: 'f10', f12: 'f12',
    del: 'delete', bs: 'backspace', home: 'home', end: 'end', pgup: 'pgup', pgdn: 'pgdn', menu: 'menu',
    a: 'a', b: 'b', c: 'c', d: 'd', e: 'e', f: 'f', g: 'g', h: 'h', i: 'i', j: 'j', k: 'k', l: 'l', m: 'm',
    n: 'n', o: 'o', p: 'p', q: 'q', r: 'r', s: 's', t: 't', u: 'u', v: 'v', w: 'w', x: 'x', y: 'y', z: 'z',
    0: '0', 1: '1', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9',
    '-': 'minus', '=': 'equal', '/': 'slash', '.': 'dot', ',': 'comma', ' ': 'spc',
  };

  async sendKey(name) {
    if (!this.qmp) return false;
    const key = Emulator.KEY[name] || name;
    const r = await this.qmp.hmp(`sendkey ${key}`);
    return !r.error;
  }

  async sendText(text) {
    for (const ch of String(text)) {
      const key = Emulator.KEY[ch.toLowerCase()];
      if (key) await this.sendKey(key);
      else if (ch === '\n') await this.sendKey('enter');
      await new Promise((r) => setTimeout(r, 60));
    }
  }

  async saveSnapshot(tag = 'snap1') {
    if (!this.qmp) throw new Error('虚拟机未运行');
    const r = await this.qmp.hmp(`savevm ${tag}`);
    if (r.error) throw new Error(r.error.desc || '保存快照失败');
    return r;
  }

  async loadSnapshot(tag = 'snap1') {
    if (!this.qmp) throw new Error('虚拟机未运行');
    const r = await this.qmp.hmp(`loadvm ${tag}`);
    if (r.error) throw new Error(r.error.desc || '恢复快照失败');
    return r;
  }
}

module.exports = { Emulator, Qmp, waitPort, freePort, q };
