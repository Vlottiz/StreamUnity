// Takes the stream from OBS once and passes it on, untouched, to every platform.
import net from 'node:net';
import tls from 'node:tls';
import { Rtmp, AUDIO, VIDEO, DATA, COMMAND, amfDecode, amfEncode } from './rtmp.js';

export const PLACES = {
  tw: { name: 'Twitch', source: 'main' },
  yt: { name: 'YouTube', source: 'main', url: 'rtmps://a.rtmps.youtube.com/live2' },
  ytv: { name: 'YouTube vertical', source: 'vertical', url: 'rtmps://a.rtmps.youtube.com/live2' },
  tt: { name: 'TikTok', source: 'vertical', ownUrl: true },
  other: { name: 'Other', source: 'main', ownUrl: true },
};
const TWITCH = 'rtmp://live.twitch.tv/app';
const TEST_URLS = JSON.parse(process.env.ALLCHAT_OUT_URLS || '{}');
const SLOW = 6 * 1024 * 1024; // about 8 seconds of video waiting to leave

export function parseServer(input) {
  try {
    const u = new URL(String(input).trim());
    const app = (u.pathname + u.search).replace(/^\/+|\/+$/g, '');
    if (!/^rtmps?:$/.test(u.protocol) || !u.hostname || !app) return null;
    const secure = u.protocol === 'rtmps:';
    return { secure, host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port) || (secure ? 443 : 1935), app, tcUrl: `${u.protocol}//${u.host}/${app}` };
  } catch { return null; }
}

// Twitch lists its servers nearest first, and those accept an encrypted stream.
let twitchServer;
async function nearestTwitch() {
  if (twitchServer) return twitchServer;
  try {
    const r = await fetch('https://ingest.twitch.tv/ingests', { signal: AbortSignal.timeout(5000) });
    const url = (await r.json()).ingests?.[0]?.url_template_secure?.replace(/\/?\{stream_key\}$/, '');
    if (/\.(live-video\.net|twitch\.tv)$/.test(parseServer(url)?.host || '')) return twitchServer = url;
  } catch {}
  return TWITCH;
}

const isVideoHeader = (d) => (d[0] & 0x80 ? (d[0] & 15) === 0 : [7, 12].includes(d[0] & 15) && d[1] === 0);
const isKeyframe = (d) => ((d[0] >> 4) & 7) === 1 && !isVideoHeader(d);
const isAudioHeader = (d) => (d[0] >> 4 === 9 ? (d[0] & 15) === 0 : d[0] >> 4 === 10 && d[1] === 0);

class Source {
  active = false;
  constructor(name) { this.name = name; this.reset(); }
  reset() { this.meta = this.video = this.audio = null; this.bytes = 0; this.kbps = 0; this.lastKey = null; this.keySeconds = 0; }
}

class Output {
  state = 'off'; detail = ''; kbps = 0; tries = 0;
  constructor(id, relay) { this.id = id; this.relay = relay; this.cfg = { on: false, key: '', url: '', source: PLACES[id].source }; }
  get source() { return this.relay.sources[this.cfg.source]; }

  set(state, detail = '') {
    if (this.cfg.key) detail = detail.replaceAll(this.cfg.key, '(key)');
    if (this.state === state && this.detail === detail) return;
    this.state = state; this.detail = detail;
    console.log(`[out ${PLACES[this.id].name}] ${state}${detail ? ' - ' + detail : ''}`);
    this.relay.changed();
  }

  configure(cfg) {
    const was = this.cfg;
    this.cfg = cfg;
    if (['on', 'key', 'url', 'source'].every((k) => was[k] === cfg[k])) return;
    this.close();
    this.idle();
    if (this.source.active) this.start();
  }

  idle() {
    if (!this.cfg.on) this.set('off');
    else if (!this.cfg.key) this.set('error', 'Stream key is missing');
    else this.set('waiting', this.cfg.source === 'vertical' ? 'Waiting for the vertical picture' : 'Waiting for OBS');
  }

  start() {
    if (!this.cfg.on || !this.cfg.key) return;
    this.tries = 0;
    this.connect();
  }

  close() {
    clearTimeout(this.timer); clearTimeout(this.giveUp);
    this.kbps = 0;
    const c = this.conn;
    this.conn = null;
    if (!c) return;
    if (c.live) { c.rtmp.command(0, 'FCUnpublish', 6, null, this.name); c.rtmp.command(0, 'deleteStream', 7, null, c.sid); }
    c.socket.end();
    setTimeout(() => c.socket.destroy(), 3000).unref();
  }
  stop() { this.close(); this.idle(); }

  async connect() {
    const c = this.conn = { live: false, started: false, dropping: false };
    this.name = this.cfg.key;
    this.set('connecting', this.tries ? this.lastProblem : '');
    const url = TEST_URLS[this.id] || (this.id === 'tw' ? (this.tries > 1 ? TWITCH : await nearestTwitch()) : PLACES[this.id].url || this.cfg.url);
    if (this.conn !== c) return;
    const to = parseServer(url);
    if (!to) return this.set('error', 'Server address is missing or wrong');
    const socket = c.socket = to.secure
      ? tls.connect({ host: to.host, port: to.port, servername: net.isIP(to.host) ? '' : to.host })
      : net.connect({ host: to.host, port: to.port });
    socket.setNoDelay(true);
    this.giveUp = setTimeout(() => socket.destroy(new Error('No answer')), 15_000);
    let problem;
    socket.on('error', (e) => { problem = e; });
    socket.on('close', () => { if (this.conn === c) this.lost(c, problem); });
    socket.once(to.secure ? 'secureConnect' : 'connect', () => {
      const r = c.rtmp = new Rtmp(socket, true);
      r.on('ready', () => {
        r.setChunkSize(4096);
        r.command(0, 'connect', 1, { app: to.app, type: 'nonprivate', flashVer: 'FMLE/3.0 (compatible; StreamUnity)', tcUrl: to.tcUrl });
      });
      r.on('message', (m) => { if (m.type === COMMAND && this.conn === c) this.answer(c, amfDecode(m.data)); });
    });
  }

  answer(c, [cmd, id, , info]) {
    const r = c.rtmp;
    if (cmd === '_result' && id === 1) {
      r.command(0, 'releaseStream', 2, null, this.name);
      r.command(0, 'FCPublish', 3, null, this.name);
      r.command(0, 'createStream', 4, null);
    } else if (cmd === '_result' && id === 4) {
      c.sid = Number(info) || 1;
      r.command(c.sid, 'publish', 5, null, this.name, 'live');
    } else if (cmd === '_error' && (id === 1 || id === 4)) {
      c.refused = info?.description || info?.code || 'refused';
      c.socket.destroy();
    } else if (cmd === 'onStatus') {
      if (info?.code === 'NetStream.Publish.Start') {
        clearTimeout(this.giveUp);
        Object.assign(c, { live: true, since: Date.now(), sent: this.sentBytes(c), moved: Date.now() });
        this.set('live');
      } else if (info?.level === 'error' || /BadName|Failed|Rejected|Denied/i.test(info?.code || '')) {
        c.refused = info.description || info.code;
        c.socket.destroy();
      }
    }
  }

  lost(c, e) {
    clearTimeout(this.giveUp);
    this.conn = null;
    this.kbps = 0;
    const shortLived = !c.live || Date.now() - c.since < 10_000;
    if (!shortLived) this.tries = 0;
    this.tries++;
    if (c.refused) this.lastProblem = `Refused: ${c.refused}. Check the stream key`;
    else if (/CERT|ALTNAME|SELF_SIGNED|UNABLE_TO/.test(e?.code || '')) this.lastProblem = 'Server failed the security check, so nothing was sent';
    else if (e?.code === 'ENOTFOUND' || e?.code === 'EAI_AGAIN') this.lastProblem = 'Server not found. Check the internet and the server address';
    else if (c.rtmp && shortLived) this.lastProblem = 'Hung up right away. Check the stream key';
    else this.lastProblem = c.live ? 'Connection dropped' : `Could not connect${e?.code ? ` (${e.code})` : ''}`;
    this.set('error', this.lastProblem + '. Trying again');
    this.timer = setTimeout(() => this.connect(), Math.min(1000 * 2 ** this.tries, 30_000));
  }

  sentBytes(c) { return c.socket.bytesWritten - c.socket.writableLength; }

  push(m, header, key) {
    const c = this.conn;
    if (!c?.live || c.socket.destroyed) return;
    const r = c.rtmp;
    if (!c.started) {
      if (!key) return; // a picture can only begin on a keyframe
      c.started = true;
      c.base = m.ts;
      const { meta, video, audio } = this.source;
      if (meta) r.write(DATA, 0, c.sid, meta);
      if (video) r.write(VIDEO, 0, c.sid, video);
      if (audio) r.write(AUDIO, 0, c.sid, audio);
    }
    const ts = (m.ts - c.base) | 0;
    if (ts < 0 && !header) return;
    // One slow platform skips ahead to its next keyframe and never holds up OBS or the others.
    const waiting = c.socket.writableLength;
    if (waiting > SLOW) c.dropping = true;
    if (c.dropping && !header) {
      if (key && waiting < SLOW / 4) c.dropping = false;
      else if (m.type === VIDEO || waiting > SLOW * 1.5) { c.dropped = Date.now(); return; }
    }
    r.write(m.type, Math.max(0, ts), c.sid, m.data);
  }

  tick(seconds) {
    const c = this.conn;
    if (!c?.live) return;
    const sent = this.sentBytes(c), now = Date.now();
    this.kbps = Math.round((sent - c.sent) * 8 / 1000 / seconds);
    if (sent > c.sent || !c.socket.writableLength) c.moved = now;
    c.sent = sent;
    if (now - c.moved > 15_000) return void c.socket.destroy(new Error('Stuck'));
    if (c.dropped && now - c.dropped < 10_000) this.set('slow', 'Upload is too slow, skipping frames');
    else this.set('live');
  }
}

export const idleState = () => ({ problem: '', sources: { main: { active: false }, vertical: { active: false } }, outputs: Object.fromEntries(Object.entries(PLACES).map(([k, p]) => [k, { name: p.name, state: 'off', detail: '', kbps: 0 }])) });

export class Restream {
  sources = { main: new Source('main'), vertical: new Source('vertical') };
  outputs = {};
  problem = '';

  constructor(port, onChange) {
    this.port = port;
    this.onChange = onChange;
    for (const id of Object.keys(PLACES)) this.outputs[id] = new Output(id, this);
  }

  start(cfg) {
    this.configure(cfg);
    this.server = net.createServer((s) => this.accept(s));
    this.server.on('error', (e) => {
      this.problem = e.code === 'EADDRINUSE' ? `Another program is using port ${this.port}. Close it and streaming will start working.` : e.message;
      setTimeout(() => this.server.listen(this.port, '127.0.0.1'), 5000);
      console.error('[out]', this.problem);
      this.changed();
    });
    this.server.on('listening', () => { if (this.problem) { this.problem = ''; this.changed(); } });
    // Only this computer can send a stream in, and nobody can watch it from here.
    this.server.listen(this.port, '127.0.0.1');
    let last = Date.now();
    setInterval(() => {
      const now = Date.now(), seconds = (now - last) / 1000;
      last = now;
      const busy = Object.values(this.sources).filter((s) => s.active);
      if (!busy.length) return;
      for (const s of busy) { s.kbps = Math.round(s.bytes * 8 / 1000 / seconds); s.bytes = 0; }
      for (const o of Object.values(this.outputs)) o.tick(seconds);
      this.changed();
    }, 2000).unref();
  }

  configure(cfg) {
    for (const [id, o] of Object.entries(this.outputs)) o.configure({ on: false, key: '', url: '', source: PLACES[id].source, ...cfg[id] });
  }

  quit() { this.server.close(); for (const o of Object.values(this.outputs)) o.close(); }

  get state() {
    const sources = {}, outputs = {};
    for (const [k, s] of Object.entries(this.sources)) sources[k] = { active: s.active, kbps: s.kbps, keySeconds: s.keySeconds };
    for (const [k, o] of Object.entries(this.outputs)) outputs[k] = { name: PLACES[k].name, source: o.cfg.source, state: o.state, detail: o.detail, kbps: o.kbps };
    return { problem: this.problem, sources, outputs };
  }
  changed() { this.onChange(this.state); }

  accept(socket) {
    socket.setNoDelay(true);
    let why = 'the connection closed';
    socket.on('error', (e) => { why = e.message; });
    const r = new Rtmp(socket, false);
    const early = setTimeout(() => socket.destroy(), 15_000);
    let src;
    const end = (how) => {
      clearTimeout(early);
      if (!src) return;
      const s = src;
      src = null;
      s.active = false; s.reset();
      console.log(`[OBS] ${s.name} stopped (${how})`);
      for (const o of this.fed(s)) o.stop();
      this.changed();
    };
    socket.on('close', () => end(why));
    r.on('message', (m) => {
      if (m.type !== COMMAND) { if (src) this.media(src, m); return; }
      const [cmd, id, , name] = amfDecode(m.data);
      if (cmd === 'connect') {
        r.control(5, 2_500_000);
        r.write(6, 0, 0, Buffer.from([0, 0x26, 0x25, 0xa0, 2]));
        r.setChunkSize(4096);
        r.command(0, '_result', id, { fmsVer: 'FMS/3,0,1,123', capabilities: 31 }, { level: 'status', code: 'NetConnection.Connect.Success', description: 'Connected' });
      } else if (cmd === 'createStream') r.command(0, '_result', id, null, 1);
      else if (cmd === 'releaseStream' || cmd === 'FCPublish') r.command(0, '_result', id, null, null);
      else if (cmd === 'publish' && !src) {
        const s = /^vertical/i.test(String(name || '')) ? this.sources.vertical : this.sources.main;
        if (s.active) {
          r.command(1, 'onStatus', 0, null, { level: 'error', code: 'NetStream.Publish.BadName', description: 'Already streaming' });
          return socket.end();
        }
        clearTimeout(early);
        src = s;
        s.reset(); s.active = true;
        console.log(`[OBS] ${s.name} started`);
        r.command(1, 'onStatus', 0, null, { level: 'status', code: 'NetStream.Publish.Start', description: 'Go' });
        for (const o of this.fed(s)) o.start();
        this.changed();
      } else if (cmd === 'play') socket.destroy();
      else if (cmd === 'deleteStream' || cmd === 'FCUnpublish' || cmd === 'closeStream') end('OBS ended it');
    });
  }

  fed(s) { return Object.values(this.outputs).filter((o) => o.cfg.source === s.name); }

  media(s, m) {
    const d = m.data;
    if (!d.length) return;
    let header = false, key = false;
    if (m.type === VIDEO) {
      s.bytes += d.length;
      if (isVideoHeader(d)) { header = true; s.video = d; }
      else if (isKeyframe(d)) {
        key = true;
        if (s.lastKey !== null) s.keySeconds = Math.round((m.ts - s.lastKey) / 100) / 10;
        s.lastKey = m.ts;
      }
    } else if (m.type === AUDIO) {
      s.bytes += d.length;
      if (isAudioHeader(d)) { header = true; s.audio = d; }
    } else if (m.type === DATA) {
      const [a, b] = amfDecode(d);
      if (a === 'onMetaData') m = { ...m, data: Buffer.concat([amfEncode('@setDataFrame'), d]) };
      if (a === 'onMetaData' || b === 'onMetaData') { header = true; s.meta = m.data; }
    } else return;
    for (const o of this.fed(s)) o.push(m, header, key);
  }
}
