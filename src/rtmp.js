// The RTMP protocol: what OBS speaks to us, and what we speak to Twitch, YouTube and TikTok.
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';

export const AUDIO = 8, VIDEO = 9, DATA = 18, COMMAND = 20;

export function amfEncode(...values) {
  const out = [];
  const str = (s) => { const b = Buffer.from(s), l = Buffer.alloc(2); l.writeUInt16BE(b.length); out.push(l, b); };
  const put = (v) => {
    if (v == null) out.push(Buffer.from([5]));
    else if (typeof v === 'number') { const b = Buffer.alloc(9); b.writeDoubleBE(v, 1); out.push(b); }
    else if (typeof v === 'boolean') out.push(Buffer.from([1, +v]));
    else if (typeof v === 'string') { out.push(Buffer.from([2])); str(v); }
    else { out.push(Buffer.from([3])); for (const [k, x] of Object.entries(v)) { str(k); put(x); } out.push(Buffer.from([0, 0, 9])); }
  };
  values.forEach(put);
  return Buffer.concat(out);
}

export function amfDecode(b) {
  let p = 0;
  const str = (n) => { const l = n === 2 ? b.readUInt16BE(p) : b.readUInt32BE(p); p += n; const s = b.toString('utf8', p, p + l); p += l; return s; };
  const props = () => {
    const o = Object.create(null);
    for (;;) { const k = str(2); if (b[p] === 9) { p++; return o; } o[k] = get(); }
  };
  const get = () => {
    const t = b.readUInt8(p++);
    switch (t) {
      case 0: p += 8; return b.readDoubleBE(p - 8);
      case 1: return !!b.readUInt8(p++);
      case 2: return str(2);
      case 3: return props();
      case 5: case 6: return null;
      case 8: p += 4; return props();
      case 10: { const n = b.readUInt32BE(p); p += 4; const a = []; for (let i = 0; i < n; i++) a.push(get()); return a; }
      case 11: p += 10; return null;
      case 12: return str(4);
      default: throw new Error('Unsupported AMF type ' + t);
    }
  };
  const out = [];
  // A field we cannot read must not lose the command name in front of it.
  try { while (p < b.length) out.push(get()); } catch {}
  return out;
}

// One RTMP connection. Emits 'ready' after the handshake and 'message' for { type, ts, sid, data }.
export class Rtmp extends EventEmitter {
  inChunk = 128; outChunk = 128;
  buf = Buffer.alloc(0);
  chunks = new Map();
  step = 0; bytesIn = 0; acked = 0; ackWindow = 0;

  constructor(socket, isClient) {
    super();
    this.socket = socket;
    this.isClient = isClient;
    socket.on('data', (d) => {
      try { this.feed(d); } catch (e) { socket.destroy(e); }
    });
    if (isClient) this.hello();
  }

  hello(prefix = 3) {
    const c1 = randomBytes(1536);
    c1.fill(0, 0, 8);
    this.socket.write(Buffer.concat([Buffer.from([prefix]), c1]));
  }

  feed(d) {
    this.bytesIn += d.length;
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    if (this.step < 2 && !this.handshake()) return;
    let used = 0, n;
    while (!this.socket.destroyed && (n = this.chunk(used))) used += n;
    this.buf = this.buf.subarray(used);
    if (this.ackWindow && this.bytesIn - this.acked >= this.ackWindow / 2) {
      this.acked = this.bytesIn;
      this.control(3, this.bytesIn % 2 ** 32);
    }
  }

  handshake() {
    if (this.step === 0) {
      if (this.buf.length && this.buf[0] !== 3) throw new Error('Not an RTMP connection');
      if (this.buf.length < 1537) return false;
      const theirs = this.buf.subarray(1, 1537);
      if (!this.isClient) this.hello();
      this.socket.write(Buffer.from(theirs)); // each side echoes the other's random block
      this.buf = this.buf.subarray(1537);
      this.step = 1;
    }
    if (this.buf.length < 1536) return false;
    this.buf = this.buf.subarray(1536);
    this.step = 2;
    this.emit('ready');
    return true;
  }

  // Reads one chunk at offset `start`; returns its size, or 0 if it has not fully arrived.
  chunk(start) {
    const b = this.buf, have = b.length;
    let p = start;
    if (have < p + 3) return have > p && b[p] >> 6 === 3 && (b[p] & 63) > 1 ? this.chunkBody(start, p + 1, 3, b[p] & 63) : 0;
    const fmt = b[p] >> 6;
    let csid = b[p++] & 63;
    if (csid === 0) csid = 64 + b[p++];
    else if (csid === 1) { csid = 64 + b[p] + b[p + 1] * 256; p += 2; }
    return this.chunkBody(start, p, fmt, csid);
  }

  chunkBody(start, p, fmt, csid) {
    const b = this.buf, have = b.length, old = this.chunks.get(csid);
    if (!old && fmt !== 0) throw new Error('Broken RTMP stream');
    if (have < p + [11, 7, 3, 0][fmt]) return 0;
    let field = 0, len = old?.len, type = old?.type, sid = old?.sid, ext = old?.ext;
    if (fmt < 3) { field = b.readUIntBE(p, 3); p += 3; ext = field === 0xffffff; }
    if (fmt < 2) { len = b.readUIntBE(p, 3); type = b[p + 3]; p += 4; }
    if (fmt === 0) { sid = b.readUInt32LE(p); p += 4; }
    if (ext) { if (have < p + 4) return 0; if (fmt < 3) field = b.readUInt32BE(p); p += 4; }
    const got = old?.data ? old.got : 0;
    const take = Math.min(this.inChunk, len - got);
    if (have < p + take) return 0;

    const c = old || {};
    if (!old) this.chunks.set(csid, c);
    if (!c.data) {
      const delta = fmt === 0 ? 0 : fmt === 3 ? c.delta : field;
      c.ts = fmt === 0 ? field : (c.ts + delta) >>> 0;
      Object.assign(c, { len, type, sid, ext, delta, got: 0, data: Buffer.allocUnsafe(len) });
    }
    b.copy(c.data, c.got, p, p + take);
    c.got += take;
    if (c.got >= c.len) { const { data } = c; c.data = null; this.message({ type: c.type, ts: c.ts, sid: c.sid, data }); }
    return p + take - start;
  }

  message(m) {
    const { type, data } = m;
    if (type === 1) this.inChunk = Math.max(1, data.readUInt32BE(0) & 0x7fffffff);
    else if (type === 2) { const c = this.chunks.get(data.readUInt32BE(0)); if (c) c.data = null; }
    else if (type === 4) { if (data.readUInt16BE(0) === 6) this.write(4, 0, 0, Buffer.concat([Buffer.from([0, 7]), data.subarray(2, 6)])); }
    else if (type === 5) this.ackWindow = data.readUInt32BE(0);
    else if (type === 17 || type === 15) this.emit('message', { ...m, type: type === 17 ? COMMAND : DATA, data: data.subarray(1) });
    else if (type > 6) this.emit('message', m);
  }

  control(type, value) { const b = Buffer.alloc(4); b.writeUInt32BE(value); this.write(type, 0, 0, b); }
  setChunkSize(n) { this.control(1, n); this.outChunk = n; }
  command(sid, ...values) { this.write(COMMAND, 0, sid, amfEncode(...values)); }

  write(type, ts, sid, data) {
    if (this.socket.destroyed || this.socket.writableEnded) return;
    const csid = type < 7 ? 2 : type === COMMAND ? 3 : type === AUDIO ? 4 : type === VIDEO ? 6 : 5;
    const ext = ts >= 0xffffff; // streams longer than 4h39m need the long timestamp on every chunk
    const n = Math.max(1, Math.ceil(data.length / this.outChunk));
    const out = Buffer.allocUnsafe(12 + data.length + n - 1 + (ext ? 4 * n : 0));
    out[0] = csid;
    out.writeUIntBE(ext ? 0xffffff : ts, 1, 3);
    out.writeUIntBE(data.length, 4, 3);
    out[7] = type;
    out.writeUInt32LE(sid, 8);
    let p = 12;
    for (let i = 0; i < n; i++) {
      if (i) out[p++] = 0xc0 | csid;
      if (ext) p = out.writeUInt32BE(ts, p);
      p += data.copy(out, p, i * this.outChunk, (i + 1) * this.outChunk);
    }
    this.socket.write(out);
  }
}
