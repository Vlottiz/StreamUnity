import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { WebSocketServer } from 'ws';
import { parseTikTok, parseTwitch, parseYouTubeChannel, parseYouTubeVideos } from '../src/parse.js';
import { emoteParts } from '../src/twitch.js';
import { startTikTok } from '../src/tiktok.js';
import { Bus } from '../src/bus.js';
import { fakeTikTok } from './fake-tiktok.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what) { for (let i = 0; i < 100; i++) { const v = await fn(); if (v) return v; await sleep(100); } assert.fail('timed out: ' + what); }

test('links are understood', () => {
  assert.equal(parseTwitch('https://www.twitch.tv/some_streamer'), 'some_streamer');
  assert.equal(parseTikTok('https://www.tiktok.com/@some.name/live'), 'some.name');
  assert.equal(parseTikTok('@Name_1'), 'name_1');
  assert.equal(parseTikTok('https://livecenter.tiktok.com/producer'), '');
  assert.equal(parseYouTubeChannel('https://studio.youtube.com/channel/UCabcdefghijklmnopqrstuv/livestreaming/manage'), 'channel/UCabcdefghijklmnopqrstuv');
  assert.deepEqual(parseYouTubeVideos('https://youtu.be/abcdefghijk https://www.youtube.com/watch?v=ABCDEFGHIJK&t=1'), ['abcdefghijk', 'ABCDEFGHIJK']);
});

test('emotes after an emoji land in the right place', () => {
  const p = emoteParts('😀 Kappa hi', '25:2-6');
  assert.equal(p[0].text, '😀 '); assert.equal(p[1].alt, 'Kappa'); assert.equal(p[2].text, ' hi');
});

test('tiktok: chat, moderation, offline', async () => {
  let c;
  class Fake extends EventEmitter { constructor() { super(); c = this; } async connect() {} async disconnect() {} }
  const bus = new Bus(), stop = startTikTok('x', '', bus, Fake, async () => ({ live: true, room: '1' }));
  await sleep(10);
  assert.equal(bus.status.TT.state, 'live');
  c.emit('chat', { common: { msgId: '5', createTime: '1760000000000' }, user: { id: '9', nickname: 'Ann' }, content: 'hey', emotes: [] });
  assert.equal(bus.history[0].name, 'Ann'); assert.equal(bus.history[0].parts[0].text, 'hey');
  c.emit('imDelete', { deleteMsgIds: ['5'], deleteUserIds: [] });
  assert.ok(bus.history[0].removed);
  c.emit('streamEnd'); c.emit('disconnected');
  assert.equal(bus.status.TT.state, 'waiting');
  stop();
});

test('whole app against stand-in platforms', async (t) => {
  const calls = [], ytPolls = {}; let approve = false, access = 'A1', expired = false;
  const irc = new WebSocketServer({ port: 0 }); await new Promise((r) => irc.on('listening', r));
  let sock;
  irc.on('connection', (ws) => { sock = ws; ws.on('message', (d) => { if (String(d).startsWith('JOIN')) ws.send(':tmi.twitch.tv ROOMSTATE #some_streamer\r\n'); }); });
  const yt = (o) => `<script>var ytInitialData = ${JSON.stringify(o)};</script>"INNERTUBE_API_KEY":"k","INNERTUBE_CLIENT_VERSION":"2.1"`;
  const text = (id, s) => ({ addChatItemAction: { item: { liveChatTextMessageRenderer: { id, authorName: { simpleText: '@yt' + id }, authorExternalChannelId: 'UC' + id, timestampUsec: String(Date.now() * 1000), message: { runs: [{ text: s }] } } } } });
  const fake = http.createServer(async (q, s) => {
    let body = ''; for await (const c of q) body += c;
    const u = new URL(q.url, 'http://x'), js = (code, o) => { s.writeHead(code, { 'Content-Type': 'application/json' }); s.end(o === undefined ? '' : JSON.stringify(o)); };
    if (u.pathname.endsWith('/streams')) return s.end(yt({ a: [
      { videoRenderer: { videoId: 'horizontal1', thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { style: 'LIVE' } }] } },
      { lockupViewModel: { contentId: 'vertical_01', contentType: 'LOCKUP_CONTENT_TYPE_VIDEO', x: { badgeStyle: 'THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE' } } },
      { videoRenderer: { videoId: 'oldoldoldol', thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { style: 'DEFAULT' } }] } }] }));
    if (u.pathname.endsWith('/live')) return s.end('');
    if (u.pathname === '/live_chat') { const v = u.searchParams.get('v'); return s.end(yt({ contents: { liveChatRenderer: { header: { liveChatHeaderRenderer: { viewSelector: { sortFilterSubMenuRenderer: { subMenuItems: [{}, { continuation: { reloadContinuationData: { continuation: v } } }] } } } }, continuations: [{ timedContinuationData: { continuation: 'top' } }] } } })); }
    if (u.pathname.includes('get_live_chat')) {
      const v = JSON.parse(body).continuation; ytPolls[v] = (ytPolls[v] || 0) + 1;
      return js(200, { continuationContents: { liveChatContinuation: { continuations: [{ timedContinuationData: { continuation: v, timeoutMs: 1000 } }], actions: [text(v, 'from ' + v), text('shared', 'both')] } } });
    }
    if (u.pathname === '/oauth2/device') return js(200, { device_code: 'd', user_code: 'ABCD', verification_uri: 'https://www.twitch.tv/activate', interval: 0.2, expires_in: 60 });
    if (u.pathname === '/oauth2/token') {
      if (body.includes('refresh_token')) { access = 'A2'; expired = false; calls.push('refresh'); return js(200, { access_token: 'A2', refresh_token: 'R2' }); }
      return approve ? js(200, { access_token: 'A1', refresh_token: 'R1' }) : js(400, { message: 'authorization_pending' });
    }
    if (expired || q.headers.authorization !== 'Bearer ' + access) return js(401, { message: 'bad token' });
    if (u.pathname === '/helix/users') return js(200, { data: [{ id: '100', login: 'some_streamer' }] });
    calls.push(`${q.method} ${u.pathname}${u.search} ${body}`); js(q.method === 'DELETE' ? 204 : 200, q.method === 'DELETE' ? undefined : {});
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const F = `http://127.0.0.1:${fake.address().port}`, port = 20000 + Math.floor(Math.random() * 20000), A = `http://localhost:${port}`;
  const tik = await fakeTikTok();
  const spare = http.createServer(); await new Promise((r) => spare.listen(0, '127.0.0.1', r)); const tfPort = spare.address().port; await new Promise((r) => spare.close(r));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'allchat-')); fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ twitch: 'some_streamer', youtube: 'UCabcdefghijklmnopqrstuv' }));
  const app = spawn(...(process.env.APP ? [process.env.APP, ['--supervise']] : [process.execPath, ['dist/all-chat.cjs', '--supervise']]), { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, ALLCHAT_NO_BROWSER: '1', ALLCHAT_PORT: port, ALLCHAT_DATA: data, ALLCHAT_YOUTUBE: F, ALLCHAT_TIKTOK: tik.host, ALLCHAT_TIKFINITY: `ws://127.0.0.1:${tfPort}`, ALLCHAT_TIKFINITY_MS: '500', SIGN_API_URL: tik.signUrl, ALLCHAT_TIKTOK_REPORT_MS: '1000', ALLCHAT_TIKTOK_SILENT_MS: '4000', ALLCHAT_TWITCH_ID: F, ALLCHAT_TWITCH_API: F, ALLCHAT_TWITCH_IRC: `ws://127.0.0.1:${irc.address().port}` } });
  const { chromium } = await import('/' + (await playwrightPath())); const browser = await chromium.launch();
  t.after(async () => { await browser.close(); tik.close(); app.kill(); await new Promise((r) => app.on('exit', r)); fake.close(); fake.closeAllConnections(); for (const c of irc.clients) c.terminate(); irc.close(); fs.rmSync(data, { recursive: true }); });
  await until(() => fetch(A).then((r) => r.ok, () => false), 'app start');
  const errors = [], ctx = await browser.newContext({ deviceScaleFactor: 2 });
  await ctx.addInitScript(() => { window.beeps = 0; const o = OscillatorNode.prototype.start; OscillatorNode.prototype.start = function (...a) { window.beeps++; return o.apply(this, a); }; });
  const tab = async (p, w, h) => { const x = await ctx.newPage(); x.on('pageerror', (e) => errors.push(e.message)); x.on('console', (m) => { if (m.type() === 'error' && !/ERR_|Failed to load/.test(m.text())) errors.push(m.text()); }); await x.setViewportSize({ width: w, height: h }); await x.goto(A + p); return x; };
  const dock = await tab('/dock', 380, 420), over = await tab('/overlay', 500, 400), set = await tab('/', 760, 1500);
  await until(() => sock, 'irc');
  const say = (id, user, name, msg) => sock.send(`@badges=;color=#0000FF;display-name=${name};emotes=;id=${id};user-id=${user};tmi-sent-ts=${Date.now()} :${name}!a@b PRIVMSG #some_streamer :${msg}\r\n`);
  say('m1', '7', 'Troll', '<img src=x onerror=alert(1)> spam'); say('m2', '8', 'Nice', 'hello there'); say('m3', '7', 'Troll', 'more spam');

  await until(async () => await over.locator('.msg').count() === 6, 'all six messages');
  assert.equal(await over.getByText('both').count(), 1, 'a chat shared by two streams shows once');
  assert.match(await over.locator('[data-id="tw:m1"]').innerText(), /TW.*<img src=x/s);
  assert.equal(await over.locator('[data-id="yt:vertical_01"] .tag').innerText(), 'YT');
  await dock.hover('[data-id="tw:m2"]'); assert.equal(await dock.locator('.acts').count(), 0, 'no ban button before login');

  await set.fill('#cid', 'abcdefghij1234567890abcdefghij'); await set.click('#go');
  await set.getByText('ABCD').waitFor(); approve = true;
  await set.getByText('Logged in as').waitFor();

  await dock.hover('[data-id="tw:m1"]');
  await dock.click('[data-id="tw:m1"] .ban'); await sleep(200); assert.equal(calls.length, 0, 'one click must not ban');
  if (process.env.SHOTS) { await dock.screenshot({ path: process.env.SHOTS + '/dock.png' }); await over.evaluate(() => { document.body.style.background = '#40604a'; }); await over.screenshot({ path: process.env.SHOTS + '/overlay.png' }); await set.screenshot({ path: process.env.SHOTS + '/settings.png', fullPage: true }); }
  say('m4', '8', 'Nice', 'arrives while pointing'); await dock.getByText('1 new, show').waitFor();
  expired = true;
  await dock.click('[data-id="tw:m1"] .ban');
  await dock.getByText('Troll is banned on Twitch.').waitFor();
  assert.deepEqual(calls, ['refresh', 'POST /helix/moderation/bans?broadcaster_id=100&moderator_id=100 {"data":{"user_id":"7"}}']);
  await until(async () => await over.getByText('spam').count() === 0, 'banned messages leave the overlay');
  assert.equal(await dock.locator('.gone').count(), 2);
  await dock.click('#toast button'); await dock.getByText('can chat again').waitFor();
  assert.match(calls.at(-1), /^DELETE \/helix\/moderation\/bans\?.*user_id=7/);
  await dock.hover('[data-id="tw:m2"]'); await dock.click('[data-id="tw:m2"] .acts button:has-text("Delete")');
  await until(() => /moderation\/chat\?.*message_id=m2/.test(calls.at(-1)), 'delete');

  // Connection drops: chat must come back by itself.
  const old = sock; old.terminate(); await until(() => sock !== old && sock.readyState === 1, 'reconnect'); await sleep(200);
  say('m5', '8', 'Nice', 'after drop'); await over.getByText('after drop').waitFor();
  // Settings apply without restart, and messages fade.
  await set.fill('[name=fadeSeconds]', '1'); await set.fill('[name=fontSize]', '30'); await set.click('button.main:has-text("Save")');
  await set.getByText('Saved').waitFor(); await until(async () => await over.locator('.msg').count() === 0, 'fade');
  await set.click('#test'); await over.getByText('Test message from TikTok').waitFor();
  await set.fill('[name=tiktok]', 'https://livecenter.tiktok.com/producer'); await set.click('button.main:has-text("Save")'); await set.getByText('For TikTok, use').waitFor();

  // TikTok, over its real wire format. The quiet limit is 4 s here, so staying up 7 s proves a live room is left alone.
  await dock.mouse.move(5, 5); await dock.getByText('TT Needs username').waitFor();
  await set.fill('[name=tiktok]', '@tikker'); await set.fill('[name=fadeSeconds]', '0'); await set.click('button.main:has-text("Save")');
  await dock.getByText('TT Connected').waitFor();
  tik.chat('Tikki', 'hello from tiktok'); await dock.getByText('hello from tiktok').waitFor();
  tik.chat('Tikki', 'no id one', '0'); tik.chat('Tikki', 'no id two', '0'); await dock.getByText('no id two').waitFor(); await dock.getByText('no id one').waitFor();
  await sleep(7000);
  tik.chat('Tikki', 'still here'); await dock.getByText('still here').waitFor();
  assert.equal(tik.signs, 1, 'one connection, never cut');
  assert.match(await (await fetch(A + '/log')).text(), /\[TT\] room 777 sent: .*RoomUserSeq/);
  if (process.env.SHOTS) { await set.setViewportSize({ width: 1180, height: 860 }); await set.evaluate(() => scrollTo(0, 0)); await set.screenshot({ path: process.env.SHOTS + '/window.png' }); }
  // A wrong connection key is ignored, and clearing it works without a restart.
  await set.fill('[name=tiktokKey]', 'wrongkey'); await set.fill('[name=tiktok]', '@keyed'); await set.click('button.main:has-text("Save")');
  await set.getByText('Connected: @keyed').waitFor(); assert.equal(tik.refused, 1);
  await set.fill('[name=tiktokKey]', ''); await set.fill('[name=tiktok]', '@unkeyed'); await set.click('button.main:has-text("Save")');
  await set.getByText('Connected: @unkeyed').waitFor(); assert.equal(tik.refused, 1);
  // Connected but nothing arrives: say so and try again.
  tik.silent = true; await set.fill('[name=tiktok]', '@other'); await set.click('button.main:has-text("Save")');
  await set.getByText('TikTok sends no chat').waitFor({ timeout: 15000 });

  // Longer status words must not wrap the header, which would push the rows down.
  const tall = await dock.evaluate(() => { const h = document.getElementById('head'), was = h.offsetHeight; status({ TT: { state: 'off', detail: 'Add your' }, TW: { state: 'connecting' }, YT: { state: 'connecting' } }); return h.offsetHeight - was; });
  assert.equal(tall, 0);
  if (process.env.SHOTS) await dock.screenshot({ path: process.env.SHOTS + '/head.png' });

  // A name that does not exist, TikTok refusing the check, and only the web page working.
  tik.silent = false;
  const tt = async (name) => { await set.fill('[name=tiktok]', name); await set.click('button.main:has-text("Save")'); };
  await tt('@subs'); await set.getByText('Connected: @subs, but this live looks set to subscribers only').waitFor();
  await tt('@nobody'); await set.getByText('no TikTok account called @nobody').waitFor();
  tik.wait = true; await tt('@blocked'); await set.getByText('did not answer the live check').waitFor();
  // TikFinity steps in while the direct way is down, and steps back when it works again.
  const tf = new WebSocketServer({ host: '127.0.0.1', port: tfPort }); t.after(() => { for (const c of tf.clients) c.terminate(); tf.close(); });
  const link = await new Promise((r) => tf.once('connection', r)), feed = (event, data) => link.send(JSON.stringify({ event, data }));
  await sleep(200); assert.equal(await dock.getByText('TT Problem').count(), 1, 'TikFinity being open is not enough');
  feed('chat', { comment: 'via tikfinity', nickname: 'Fin', uniqueId: 'fin', userId: '3', msgId: '900', createTime: String(Date.now()) });
  await dock.getByText('via tikfinity').waitFor(); await set.getByText('Through TikFinity').waitFor();
  tik.wait = false; tik.pageOnly = true; await tt('@tikker'); await set.getByText('Connected: @tikker').waitFor();
  feed('chat', { comment: 'duplicate', nickname: 'Fin', userId: '3', msgId: '901' }); tik.chat('Tikki', 'direct again'); await dock.getByText('direct again').waitFor();
  assert.equal(await dock.getByText('duplicate').count(), 0, 'nothing shows twice');

  // All platforms at once fit in the dock, and the wording never changes the height.
  const four = (state) => dock.evaluate((state) => {
    const o = (name) => ({ name, state, kbps: 6200, detail: '', source: 'main' });
    outs({ problem: '', sources: {}, outputs: { tw: o('Twitch'), yt: o('YouTube'), ytv: o('YouTube vertical'), tt: o('TikTok') } });
    const h = document.getElementById('out'), box = h.getBoundingClientRect();
    return { height: h.offsetHeight, fits: [...h.children].every((c) => { const r = c.getBoundingClientRect(); return r.right <= box.right && r.bottom <= box.bottom && c.scrollWidth <= c.clientWidth; }), n: h.children.length };
  }, state);
  const a4 = await four('live'), b4 = await four('connecting'); assert.deepEqual([a4.fits, a4.n, b4.height], [true, 4, a4.height]);
  await four('live'); if (process.env.SHOTS) await dock.screenshot({ path: process.env.SHOTS + '/four.png' });

  // Alert: banner in every dock, sound in one, and rows under the mouse stay put.
  await set.setViewportSize({ width: 1180, height: 900 });
  const row = dock.locator('.msg').nth(-5); await row.hover(); const y = (await row.boundingBox()).y;
  await set.click('#testalert');
  await dock.getByText('This is a test.').waitFor(); await set.frameLocator('#side').getByText('This is a test.').waitFor();
  assert.equal((await row.boundingBox()).y, y, 'chat rows did not move');
  if (process.env.SHOTS) await dock.screenshot({ path: process.env.SHOTS + '/alert.png' });

  assert.equal(await dock.evaluate(() => window.beeps), 4);
  assert.equal(await set.frames().find((f) => f.url().endsWith('/dock')).evaluate(() => window.beeps), 0, 'only one dock makes the sound');
  await dock.click('#alert button'); await until(() => dock.locator('#alert').isHidden(), 'dismissed');
  // The bottom row is where the banner appears: the mouse must end up on the banner, never on someone else's row.
  await dock.evaluate(() => { const l = document.getElementById('list'); l.scrollTop = l.scrollHeight; });
  await dock.locator('.msg').last().hover(); const spot = await dock.locator('.msg').last().boundingBox();
  await set.click('#testalert'); await dock.getByText('This is a test.').waitFor(); await sleep(300);
  assert.ok(await dock.evaluate(([x, y]) => !!document.elementFromPoint(x, y).closest('#alert'), [spot.x + spot.width / 2, spot.y + spot.height / 2]), 'banner is under the mouse');

  // Other websites cannot press the buttons or read the login.
  const evil = (h) => new Promise((ok) => { const r = http.request({ port, host: '127.0.0.1', path: '/api/ban', method: 'POST', headers: { 'Content-Type': 'application/json', ...h } }, (x) => ok(x.statusCode)); r.end('{"userId":"8"}'); });
  assert.equal(await evil({ Host: `localhost:${port}`, Origin: 'https://evil.example' }), 403);
  assert.equal(await evil({ Host: 'evil.example' }), 403);
  assert.ok(!/R2|A2/.test(await (await fetch(A + '/api/settings')).text()));
  assert.deepEqual(errors, []);
});

async function playwrightPath() {
  const { createRequire } = await import('node:module'); const { execSync } = await import('node:child_process');
  const root = process.env.PLAYWRIGHT_ROOT || execSync('npm root -g').toString().trim();
  return createRequire(import.meta.url).resolve(root + '/playwright/index.mjs').slice(1);
}
