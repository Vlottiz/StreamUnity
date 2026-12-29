// A stand-in for TikTok and the signing service, speaking the real wire format to the real library.
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import { WebSocketServer } from 'ws';
import * as P from 'tiktok-live-proto/v3';

const make = (type, v) => ({ ...P[type].decode(new Uint8Array()), ...v }); // every other field at its default
const bytes = (type, v) => Buffer.from(P[type].encode(make(type, v)).finish());
export async function fakeTikTok() {
  const f = { live: true, silent: false, signs: 0, id: 100, frames: [] };
  const open = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((r) => wss.on('listening', r));
  const batch = (messages, more = {}) => bytes('ProtoMessageFetchResult', { cursor: 'c1', internalExt: 'ext', messages, ...more });
  const frame = (payload, type = 'msg') => bytes('WebcastPushFrame', { logId: '7', payloadEncoding: 'pb', payloadType: type, payload });
  const all = (b) => { for (const c of wss.clients) c.send(b); };
  const note = (method, v) => make('BaseProtoMessage', { method, payload: bytes(method, v), msgId: String(++f.id) });
  f.chat = (nickname, content, msgId = String(++f.id)) => all(frame(gzipSync(batch([note('WebcastChatMessage', { common: make('CommonMessageData', { method: 'WebcastChatMessage', msgId, createTime: String(Date.now()) }), user: make('User', { id: '55', nickname, displayId: 'x' }), content })], { needAck: true }))));
  wss.on('connection', (c) => {
    c.on('message', (m) => { const p = P.WebcastPushFrame.decode(m); f.frames.push(p.payloadType); if (p.payloadType === 'hb') c.send(frame(Buffer.alloc(0), 'hb')); });
    if (!f.silent) { const t = setInterval(() => c.send(frame(batch([note('WebcastRoomUserSeqMessage', { total: '3' })]))), 1000); c.on('close', () => clearInterval(t)); }
  });
  const web = http.createServer((q, s) => {
    const u = new URL(q.url, 'http://x');
    if (f.wait) return s.end('<html><body>Please wait...</body></html>');
    if (u.pathname.startsWith('/api-live')) {
      if (u.searchParams.get('uniqueId') === 'nobody') return s.end('{"statusCode":19881007,"message":"user_not_found"}');
      return s.end(f.pageOnly ? '' : JSON.stringify({ statusCode: 0, data: { user: { roomId: '777' }, liveRoom: { status: f.live ? 2 : 4, liveSubOnly: u.searchParams.get('uniqueId') === 'subs' ? 1 : 0 } } }));
    }
    s.end(`<script id="SIGI_STATE" type="application/json">${JSON.stringify({ LiveRoom: { liveRoomUserInfo: { user: { roomId: '777' }, liveRoom: { status: f.live ? 2 : 4 } } } })}</script>`);
  });
  const sign = http.createServer((q, s) => {
    if (/wrongkey/.test(JSON.stringify(q.headers) + q.url)) { f.refused = (f.refused || 0) + 1; s.writeHead(401); return s.end('{"code":401,"message":"The provided API Key is invalid."}'); }
    f.signs++; s.writeHead(200, { 'x-set-tt-cookie': 'ttwid=1; path=/', 'x-room-id': '777' }); s.end(batch([], { pushServer: `ws://127.0.0.1:${wss.address().port}/` })); });
  f.host = `localhost:${await open(web)}`; f.signUrl = `http://127.0.0.1:${await open(sign)}`;
  f.count = () => wss.clients.size;
  f.close = () => { for (const c of wss.clients) c.terminate(); for (const x of [wss, web, sign]) { x.closeAllConnections?.(); x.close(); } };
  return f;
}
