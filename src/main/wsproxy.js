'use strict';
/**
 * 极简 WebSocket ↔ TCP 代理
 * 用途：noVNC 只会说 WebSocket，而 QEMU 的 VNC 是裸 TCP。
 * 自己实现一层，避免依赖 websockify，也不依赖 QEMU 是否编译了 websocket 支持。
 */
const net = require('net');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function frame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) {
    head = Buffer.alloc(2);
    head[1] = len;
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[1] = 127;
    head.writeUInt32BE(0, 2);
    head.writeUInt32BE(len, 6);
  }
  head[0] = 0x80 | opcode;
  return Buffer.concat([head, payload]);
}

class WsProxy extends EventEmitter {
  constructor() {
    super();
    this.server = null;
    this.wsPort = 0;
    this.targetPort = 0;
  }

  listen(targetPort, port = 0) {
    this.targetPort = targetPort;
    return new Promise((resolve, reject) => {
      this.server = net.createServer((client) => this._handle(client));
      this.server.on('error', reject);
      this.server.listen(port, '127.0.0.1', () => {
        this.wsPort = this.server.address().port;
        resolve(this.wsPort);
      });
    });
  }

  _handle(client) {
    let handshakeDone = false;
    let buf = Buffer.alloc(0);
    let tcp = null;
    let headerBuf = Buffer.alloc(0);

    client.on('error', () => { try { client.destroy(); } catch (_) {} });

    client.on('data', (chunk) => {
      if (!handshakeDone) {
        headerBuf = Buffer.concat([headerBuf, chunk]);
        const idx = headerBuf.indexOf('\r\n\r\n');
        if (idx < 0) {
          if (headerBuf.length > 16384) client.destroy();
          return;
        }
        const head = headerBuf.slice(0, idx).toString('latin1');
        buf = headerBuf.slice(idx + 4);
        handshakeDone = true;
        const m = /sec-websocket-key:\s*(\S+)/i.exec(head);
        if (!m) { client.destroy(); return; }
        const accept = crypto.createHash('sha1').update(m[1] + GUID).digest('base64');
        // noVNC 会带 Sec-WebSocket-Protocol: binary，原样回一个可接受的子协议
        const pm = /sec-websocket-protocol:\s*([^\r\n]+)/i.exec(head);
        const proto = pm ? `Sec-WebSocket-Protocol: ${pm[1].split(',')[0].trim()}\r\n` : '';
        client.write(
          'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n` +
          proto +
          '\r\n'
        );

        tcp = net.connect({ host: '127.0.0.1', port: this.targetPort });
        tcp.on('error', () => { try { client.destroy(); } catch (_) {} });
        tcp.on('close', () => { try { client.end(frame(0x8, Buffer.alloc(0))); } catch (_) {} });
        tcp.on('data', (d) => { try { client.write(frame(0x2, d)); } catch (_) {} });
        this.emit('connected');
        // 处理握手时一起收到的数据帧
        if (buf.length) this._parseFrames(buf, (payload) => tcp && tcp.write(payload));
        buf = Buffer.alloc(0);
        return;
      }

      buf = Buffer.concat([buf, chunk]);
      this._parseFrames(buf, (payload) => tcp && tcp.write(payload), (rest) => { buf = rest; });
    });

    client.on('close', () => { try { tcp && tcp.destroy(); } catch (_) {} });
  }

  /** 从缓冲区解出所有完整帧，payload 回调；支持分片与掩码 */
  _parseFrames(input, onPayload, onRest) {
    let buf = input;
    let fragOp = 0;
    let frag = [];
    const out = (payload) => {
      try { onPayload(payload); } catch (_) { /* ignore */ }
    };
    while (buf.length >= 2) {
      const b0 = buf[0];
      const b1 = buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) break;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) break;
        len = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }
      let mask = null;
      if (masked) {
        if (buf.length < offset + 4) break;
        mask = buf.slice(offset, offset + 4);
        offset += 4;
      }
      if (buf.length < offset + len) break;
      let payload = Buffer.from(buf.slice(offset, offset + len));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      buf = buf.slice(offset + len);

      if (opcode === 0x8) return;          // close
      if (opcode === 0x9) continue;        // ping（忽略）
      if (opcode === 0xa) continue;        // pong
      if (opcode === 0x0) {                // 续帧
        frag.push(payload);
        if (fin) { out(Buffer.concat(frag)); frag = []; fragOp = 0; }
        continue;
      }
      if (opcode === 0x1 || opcode === 0x2) {
        if (!fin) { fragOp = opcode; frag = [payload]; continue; }
        out(payload);
      }
    }
    if (onRest) onRest(buf);
  }

  close() {
    return new Promise((resolve) => {
      if (!this.server) return resolve();
      try { this.server.close(() => resolve()); } catch (_) { resolve(); }
      this.server = null;
    });
  }
}

module.exports = { WsProxy, frame };
