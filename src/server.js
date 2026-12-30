import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs/promises';
import overlayHtml from '../public/overlay.html';
import dockHtml from '../public/dock.html';
import settingsHtml from '../public/settings.html';
import commonJs from '../public/common.txt';
import logo from '../public/logo.svg';
import { config, save } from './config.js';
import { logFile } from './log.js';
import { Alerts } from './alerts.js';
import { canAutostart, getAutostart, moveAutostart, setAutostart } from './autostart.js';
import { joinSupervisor, setPriority, tell } from './part.js';
import { Bus } from './bus.js';
import { parseTwitch, parseTikTok, parseYouTubeChannel, parseYouTubeVideos } from './parse.js';
import { startTwitch } from './twitch.js';
import { startYouTube } from './youtube.js';
import { startTikTok } from './tiktok.js';
import { withTikFinity } from './tikfinity.js';
import { TwitchMod } from './twitch-mod.js';
import { Updater } from './update.js';
import { PLACES, parseServer, idleState } from './restream.js';

const PORT = Number(process.env.ALLCHAT_PORT) || 4747;
const HOME = `http://localhost:${PORT}/`;
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);

const bus = new Bus();
const mod = new TwitchMod((s) => bus.send('mod', s));
setPriority(os.constants.priority.PRIORITY_ABOVE_NORMAL);
let outState = idleState(); // the streaming part reports here
// Every dock shows the banner, but only one makes the sound: the one in OBS if it is open.
function sendAlert(a) {
  const all = [...bus.clients], speaker = all.findLast((c) => c.as === 'dock') || all.findLast((c) => c.as === 'side');
  for (const c of all) c('alert', { ...a, volume: a.sound && c === speaker ? config.alertVolume / 100 : 0 });
}
const alerts = new Alerts((a) => {
  if (a.sound) console.log('Alert:', a.list.map((x) => x.text).join(' | '));
  sendAlert(a);
});
setInterval(() => alerts.check(outState), 1000);
const updater = new Updater({
  isLive: () => Object.values(outState.sources).some((s) => s.active) || bus.status.TT.state === 'live' || bus.status.YT.state === 'live',
  isOn: () => config.autoUpdate,
  onChange: (s) => bus.send('update', { ...s, auto: config.autoUpdate }),
});
const look = () => ({ fontSize: config.fontSize, fadeSeconds: config.fadeSeconds, background: config.background, streamOrder: config.streamOrder, dockSize: config.dockSize, dockOrder: config.dockOrder });

// For the log: shows which platform went quiet, and when.
setInterval(() => {
  if (Object.values(bus.status).some((s) => s.state === 'live')) console.log('Chat messages in the last 5 minutes:', Object.entries(bus.counts).map(([p, n]) => `${p} ${n} (${bus.status[p].state})`).join(', '), `| pages open: ${bus.clients.size}`);
  bus.counts = { TT: 0, TW: 0, YT: 0 };
}, 5 * 60_000).unref();
const stops = {};
function start(platform) {
  stops[platform]?.();
  stops[platform] = null;
  if (platform === 'TW') {
    const ch = parseTwitch(config.twitch);
    if (ch) stops.TW = startTwitch(ch, bus); else bus.setStatus('TW', 'off', 'Not set up');
  } else if (platform === 'YT') {
    const ch = parseYouTubeChannel(config.youtube), vids = parseYouTubeVideos(config.youtubeLinks);
    if (ch || vids.length) stops.YT = startYouTube(ch, vids, bus); else bus.setStatus('YT', 'off', 'Not set up');
  } else {
    const u = parseTikTok(config.tiktok);
    const via = withTikFinity(bus);
    const end = u ? startTikTok(u, config.tiktokKey, via) : via.setStatus('TT', 'off', 'Add your TikTok username in Settings');
    stops.TT = () => { end?.(); via.stop(); };
  }
}

const num = (v, min, max, d) => (Number.isFinite(Number(v)) ? Math.min(max, Math.max(min, Number(v))) : d);
const order = (v) => (v === 'down' ? 'down' : 'up');
const str = (v) => String(v ?? '').trim().slice(0, 2000);
const twitchUser = (v) => { if (!/^\d+$/.test(v || '')) throw new Error('That is not a Twitch user.'); return v; };
let testNo = 0;

const actions = {
  '/api/settings'(b) {
    const next = { twitch: str(b.twitch), youtube: str(b.youtube), youtubeLinks: str(b.youtubeLinks), tiktok: str(b.tiktok), tiktokKey: str(b.tiktokKey) };
    if (next.twitch && !parseTwitch(next.twitch)) throw new Error('That Twitch channel does not look right. Use the name or the twitch.tv link.');
    if (next.youtube && !parseYouTubeChannel(next.youtube)) throw new Error('That YouTube channel does not look right. Use the channel link or @handle.');
    if (next.youtubeLinks && !parseYouTubeVideos(next.youtubeLinks).length) throw new Error('Those YouTube stream links do not look right.');
    if (next.tiktok && !parseTikTok(next.tiktok)) throw new Error('For TikTok, use the @username from the profile. The Live Center link does not contain it.');
    const was = { ...config };
    save({ ...next, fontSize: num(b.fontSize, 10, 80, 22), fadeSeconds: num(b.fadeSeconds, 0, 3600, 0), background: num(b.background, 0, 100, 0), dockSize: num(b.dockSize, 10, 60, 18), streamOrder: order(b.streamOrder), dockOrder: order(b.dockOrder), alertVolume: num(b.alertVolume, 0, 100, 50) });
    const diff = (...k) => k.some((x) => was[x] !== config[x]);
    if (diff('twitch')) start('TW');
    if (diff('youtube', 'youtubeLinks')) start('YT');
    if (diff('tiktok', 'tiktokKey')) start('TT');
    bus.send('look', look());
  },
  // A blank key means "keep the saved one": keys are never sent back to the page, where they could end up on stream.
  '/api/outputs'(b) {
    const next = {};
    for (const [id, place] of Object.entries(PLACES)) {
      const v = b[id] || {}, was = config.outputs[id] || {};
      const o = next[id] = { on: !!v.on, key: str(v.key) || was.key || '', url: place.ownUrl ? str(v.url) : '', source: v.source === 'vertical' ? 'vertical' : 'main' };
      if (/\s/.test(o.key)) throw new Error(`${place.name}: the stream key should not contain spaces.`);
      if (o.on && !o.key) throw new Error(`${place.name}: add the stream key first.`);
      if (place.ownUrl && (o.on || o.url) && !parseServer(o.url)) throw new Error(`${place.name}: the server address should start with rtmp:// or rtmps:// and is shown next to the stream key.`);
    }
    save({ outputs: next });
    tell({ t: 'outputs', outputs: next });
  },
  '/api/alerts/dismiss'() { alerts.dismiss(); },
  '/api/alerts/test'() { sendAlert({ list: [{ id: 'test', text: 'This is a test. Real problems look and sound like this.' }], fixed: [], sound: true, test: true }); },
  '/api/update/auto'(b) { save({ autoUpdate: !!b.on }); updater.auto(); },
  async '/api/update/check'() { await updater.check(); },
  async '/api/update/install'() { await updater.install(); },
  async '/api/autostart'(b) { await setAutostart(!!b.on); },
  '/api/quit'() { setTimeout(() => tell({ t: 'quit' }), 100); },
  ...(process.env.ALLCHAT_TEST && { '/api/freeze'(b) { if (b.part === 'web') setTimeout(() => { for (;;); }, 50); else tell({ t: 'freeze', part: b.part }); } }),
  '/api/test'() {
    for (const [platform, name, text] of [['TW', 'TwitchViewer', 'Test message from Twitch'], ['YT', 'YouTubeViewer', 'Test message from YouTube'], ['TT', 'TikTokViewer', 'Test message from TikTok']]) {
      bus.message({ id: `test:${Date.now()}:${++testNo}`, platform, userId: '', name, color: '', badges: [], parts: [{ text }], ts: Date.now() });
    }
  },
  async '/api/twitch/login'(b) {
    const id = str(b.clientId);
    if (!/^[a-z0-9]{20,40}$/i.test(id)) throw new Error('That Client ID does not look right. It is a string of about 30 letters and numbers.');
    return mod.login(id);
  },
  '/api/twitch/logout'() { mod.logout(); },
  async '/api/ban'(b) { await mod.ban(twitchUser(b.userId), 0); bus.remove({ platform: 'TW', userId: b.userId }); },
  async '/api/timeout'(b) { await mod.ban(twitchUser(b.userId), 600); bus.remove({ platform: 'TW', userId: b.userId }); },
  async '/api/unban'(b) { await mod.unban(twitchUser(b.userId)); },
  async '/api/delete'(b) {
    if (!/^tw:[\w-]+$/.test(b.id || '')) throw new Error('That is not a Twitch message.');
    await mod.deleteMessage(b.id.slice(3));
    bus.remove({ id: b.id });
  },
};

const pages = {
  '/': [settingsHtml, 'text/html'], '/overlay': [overlayHtml, 'text/html'], '/dock': [dockHtml, 'text/html'], '/common.js': [commonJs, 'text/javascript'], '/logo.svg': [logo, 'image/svg+xml'],
};

function reply(res, code, body, type = 'application/json') {
  res.writeHead(code, {
    'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; frame-ancestors 'self'",
  });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

async function readJson(req) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 20_000) throw new Error('Too much data'); }
  const v = JSON.parse(s || '{}');
  return v && typeof v === 'object' ? v : {};
}

const server = http.createServer(async (req, res) => {
  try {
    // Only this computer's own pages may talk to the app; other websites must not be able to press Ban.
    if (!HOSTS.has(req.headers.host)) return reply(res, 403, { error: 'Not allowed' });
    const path = new URL(req.url, HOME).pathname;
    if (req.method === 'GET') {
      if (path === '/api/events') return events(req, res);
      if (path === '/health') return reply(res, 200, { version: VERSION, pid: process.pid });
      if (path === '/log') return reply(res, 200, await readLog(), 'text/plain');
      if (path === '/api/settings') {
        const { auth, outputs, ...safe } = config;
        safe.outputs = Object.fromEntries(Object.entries(PLACES).map(([id, p]) => {
          const { key, ...o } = { on: false, url: '', source: p.source, ...outputs[id] };
          return [id, { ...o, name: p.name, ownUrl: !!p.ownUrl, hasKey: !!key }];
        }));
        safe.canAutostart = canAutostart;
        safe.autostart = await getAutostart();
        return reply(res, 200, safe);
      }
      return pages[path] ? reply(res, 200, ...pages[path]) : reply(res, 404, { error: 'Not found' });
    }
    const act = Object.hasOwn(actions, path) && actions[path];
    if (req.method !== 'POST' || !act) return reply(res, 404, { error: 'Not found' });
    const origin = req.headers.origin;
    if ((origin && !HOSTS.has(origin.replace('http://', ''))) || !/^application\/json/.test(req.headers['content-type'] || '')) return reply(res, 403, { error: 'Not allowed' });
    try { reply(res, 200, (await act(await readJson(req))) || { ok: true }); }
    catch (e) { reply(res, 400, { error: e.name === 'TimeoutError' || e.message === 'fetch failed' ? 'Could not reach Twitch. Check the internet connection.' : e.message }); }
  } catch (e) {
    console.error(e);
    if (!res.headersSent) reply(res, 500, { error: 'Something went wrong' });
  }
});

async function readLog() {
  let text = (await fs.readFile(logFile, 'utf8').catch(() => 'Nothing logged yet.')).slice(-60_000);
  // Safe to send to someone for help: no keys or logins.
  const secrets = [config.tiktokKey, config.auth?.access, config.auth?.refresh, ...Object.values(config.outputs).map((o) => o.key)];
  for (const s of secrets) if (s) text = text.replaceAll(s, '(hidden)');
  return `StreamUnity ${VERSION}, ${os.type()} ${os.release()}\n\n${text}`;
}

function events(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
  const push = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  push('init', { history: bus.history, status: bus.status, mod: mod.state, look: look(), out: outState, alerts: alerts.list, update: { ...updater.state, auto: config.autoUpdate } });
  push.as = new URL(req.url, HOME).searchParams.get('as') || '';
  bus.clients.add(push);
  const beat = setInterval(() => res.write(': hi\n\n'), 20_000);
  req.on('close', () => { clearInterval(beat); bus.clients.delete(push); });
}

server.on('error', (e) => {
  console.error('Could not start:', e.message);
  setTimeout(() => process.exit(e.code === 'EADDRINUSE' ? 3 : 1), 200); // the log needs a moment
});
joinSupervisor((m) => {
  if (m.t === 'out') { outState = m.state; bus.send('out', outState); }
  if (m.t === 'freeze' && process.env.ALLCHAT_TEST) for (;;);
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`StreamUnity ${VERSION} is running at ${HOME}`);
  tell({ t: 'ready' });
  moveAutostart().catch((e) => console.error('Start with Windows:', e.message));
  for (const p of ['TW', 'YT', 'TT']) start(p);
  // Twitch logins lapse after 30 unused days; renewing at each start keeps it going.
  if (config.auth) mod.refresh().catch((e) => console.error('[Twitch login]', e.message));
});
