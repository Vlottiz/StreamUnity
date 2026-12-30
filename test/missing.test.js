// Every way a chat message was once found to go missing without a word.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { WebSocketServer } from 'ws';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what, s = 8) => { for (let i = 0; i < s * 10; i++) { if (await fn()) return; await sleep(100); } assert.fail('timed out: ' + what); };
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

async function setup(t, look = {}) {
  const f = { yt: [], opens: 0, end: false, socks: [], mute: false };
  const irc = new WebSocketServer({ host: '127.0.0.1', port: 0 }); await new Promise((r) => irc.on('listening', r));
  irc.on('connection', (ws) => { f.socks.push(ws); ws.on('message', (d) => { d = String(d); if (ws.dead) return; if (d.startsWith('JOIN') && !f.mute) ws.send(':tmi.twitch.tv ROOMSTATE #x\r\n'); if (d.startsWith('PING')) ws.send(':tmi.twitch.tv PONG tmi.twitch.tv :x\r\n'); }); });
  const page = (o) => `<script>var ytInitialData = ${JSON.stringify(o)};</script>"INNERTUBE_API_KEY":"k","INNERTUBE_CLIENT_VERSION":"2.1"`;
  const hub = http.createServer((q, s) => {
    if (q.url.endsWith('/streams')) return s.end(page({ videoId: 'abcdefghijk', a: { style: 'LIVE' } }));
    if (q.url.startsWith('/live_chat')) { f.opens++; f.end = false; return s.end(page({ contents: { liveChatRenderer: { continuations: [{ timedContinuationData: { continuation: 'c' } }] } } })); }
    if (q.url.includes('get_live_chat')) return s.end(JSON.stringify({ continuationContents: { liveChatContinuation: { continuations: f.end ? [] : [{ timedContinuationData: { continuation: 'c', timeoutMs: 1000 } }], actions: f.yt.splice(0) } } }));
    s.end('');
  });
  await new Promise((r) => hub.listen(0, '127.0.0.1', r));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'su-missing-')), port = await freePort(), A = `http://localhost:${port}`;
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ twitch: 'some_streamer', youtube: '@some_streamer', ...look }));
  const app = spawn(...(process.env.APP ? [process.env.APP, ['--supervise']] : [process.execPath, ['dist/all-chat.cjs', '--supervise']]), { stdio: 'ignore', env: { ...process.env, ALLCHAT_NO_BROWSER: '1', ALLCHAT_PORT: port, ALLCHAT_RTMP_PORT: await freePort(), ALLCHAT_DATA: data, ALLCHAT_YOUTUBE: `http://127.0.0.1:${hub.address().port}`, ALLCHAT_TWITCH_IRC: `ws://127.0.0.1:${irc.address().port}`, ALLCHAT_TWITCH_PING_MS: '1000', ALLCHAT_STEADY_MS: '1000', ALLCHAT_TIKFINITY: 'ws://127.0.0.1:9' } });
  const root = process.env.PLAYWRIGHT_ROOT || execSync('npm root -g').toString().trim();
  const { chromium } = await import(createRequire(import.meta.url).resolve(root + '/playwright/index.mjs'));
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); app.kill(); await new Promise((r) => app.on('exit', r)); hub.close(); hub.closeAllConnections(); for (const c of irc.clients) c.terminate(); irc.close(); fs.rmSync(data, { recursive: true, force: true }); });
  await until(() => fetch(A).then((r) => r.ok, () => false), 'start'); await until(() => f.socks.length && f.opens, 'connected');
  const tab = async (p) => { const x = await browser.newPage({ viewport: { width: 380, height: 420 } }); await x.goto(A + p); return x; };
  let n = 0;
  const tw = (text, ts = Date.now()) => f.socks.at(-1).send(`@badges=;color=;display-name=Ann;emotes=;id=${++n};user-id=7;tmi-sent-ts=${ts} :ann!a@b PRIVMSG #some_streamer :${text}\r\n`);
  const item = (text, ts = Date.now()) => ({ liveChatTextMessageRenderer: { id: 'y' + ++n, authorName: { simpleText: '@bob' }, authorExternalChannelId: 'UC1', timestampUsec: String(ts * 1000), message: { runs: [{ text }] } } });
  return { A, f, tab, tw, item, say: (text, ts) => f.yt.push({ addChatItemAction: { item: item(text, ts) } }) };
}
const shows = (page, text) => until(() => page.getByText(text, { exact: true }).isVisible(), `"${text}" on screen`);

test('missing chat', { concurrency: true }, async (t) => {
  await Promise.all([
    t.test('the dock keeps following when a stream starts or the panel changes size', async (t) => {
      const a = await setup(t), dock = await a.tab('/dock');
      for (let i = 0; i < 40; i++) a.tw('line ' + i);
      await shows(dock, 'line 39');
      const o = (name) => ({ name, state: 'live', kbps: 6000, detail: '', source: 'main' });
      await dock.evaluate((outputs) => outs({ problem: '', sources: {}, outputs }), { a: o('Twitch'), b: o('YouTube'), c: o('TikTok') });
      a.tw('after going live'); await shows(dock, 'after going live');
      await dock.setViewportSize({ width: 380, height: 250 }); a.tw('after resizing'); await shows(dock, 'after resizing');
      await dock.evaluate(() => list.lastChild.append(Object.assign(document.createElement('div'), { style: 'height:90px' }))); a.tw('after a tall row'); await shows(dock, 'after a tall row');
    }),
    t.test('reading back still pauses the dock', async (t) => {
      const a = await setup(t), dock = await a.tab('/dock');
      for (let i = 0; i < 40; i++) a.tw('line ' + i);
      await shows(dock, 'line 39'); await dock.hover('#list'); await dock.mouse.wheel(0, -300); await sleep(300); await dock.mouse.move(5, 5);
      a.tw('new one'); await dock.getByText('1 new, show').waitFor({ timeout: 4000 }); await dock.click('#new'); await shows(dock, 'new one');
      a.tw('following again'); await shows(dock, 'following again');
    }),
    t.test('newest on top: both pages, following, reading back, and switching while running', async (t) => {
      const a = await setup(t, { dockOrder: 'down', streamOrder: 'down', dockSize: 30 }), dock = await a.tab('/dock'), over = await a.tab('/overlay');
      const texts = (p) => p.locator('.msg .body').allInnerTexts(), first = async (p, x) => until(async () => (await texts(p))[0] === x, `"${x}" first`);
      for (let i = 0; i < 40; i++) a.tw('line ' + i);
      await first(dock, 'line 39'); await first(over, 'line 39'); assert.equal((await texts(dock))[39], 'line 0');
      assert.equal(await dock.locator('.msg').first().evaluate((e) => getComputedStyle(e).fontSize), '30px');
      assert.ok((await over.locator('.msg').first().boundingBox()).y < 30, 'starts at the top');
      await dock.setViewportSize({ width: 380, height: 300 }); a.tw('newest'); await first(dock, 'newest'); assert.equal(await dock.evaluate(() => list.scrollTop), 0);
      await dock.hover('#list'); await dock.mouse.wheel(0, 300); await sleep(300); await dock.mouse.move(5, 5);
      a.tw('waits'); await dock.getByText('1 new, show').waitFor({ timeout: 4000 });
      const b = await dock.locator('#new').boundingBox(); assert.ok(b.y < 120, 'the button is where the new messages are'); await dock.click('#new'); await first(dock, 'waits');
      const c = await (await fetch(a.A + '/api/settings')).json();
      const r = await fetch(a.A + '/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...c, dockOrder: 'up', streamOrder: 'up', dockSize: 14 }) }); assert.ok(r.ok);
      for (const p of [dock, over]) { await until(async () => (await texts(p)).at(-1) === 'waits', 'switched'); }
      await shows(dock, 'waits'); a.tw('bottom again'); await shows(dock, 'bottom again'); await shows(over, 'bottom again');
    }),
    t.test('a mouse left lying on the dock does not hold chat back for good', async (t) => {
      const a = await setup(t), dock = await a.tab('/dock');
      a.tw('one'); await shows(dock, 'one'); await dock.hover('#list'); a.tw('two');
      await dock.getByText('1 new, show').waitFor({ timeout: 4000 });
      await until(() => dock.getByText('two', { exact: true }).isVisible(), 'released', 20);
    }),
    t.test('a wrong clock or a late message is not a reason to hide it', async (t) => {
      const a = await setup(t, { fadeSeconds: 10 }), over = await a.tab('/overlay');
      a.tw('twitch late', Date.now() - 60_000); a.say('youtube late', Date.now() - 60_000);
      await shows(over, 'twitch late'); await shows(over, 'youtube late');
    }),
    t.test('youtube: messages held for review, and one odd entry', async (t) => {
      const a = await setup(t), over = await a.tab('/overlay');
      a.f.yt.push({ addChatItemAction: { item: { liveChatPlaceholderItemRenderer: { id: 'h' } } } }, { replaceChatItemAction: { targetItemId: 'h', replacementItem: a.item('approved later') } });
      await shows(over, 'approved later');
      a.f.yt.push({ addChatItemAction: { item: { liveChatTextMessageRenderer: { id: 'odd', message: { runs: [null] } } } } }); a.say('after the odd one');
      await shows(over, 'after the odd one');
    }),
    t.test('youtube: a chat that ends early is picked up again quickly', async (t) => {
      const a = await setup(t), over = await a.tab('/overlay');
      a.say('before'); await shows(over, 'before'); await sleep(1500); a.f.end = true;
      await until(() => a.f.opens > 1, 'opened again', 10); a.say('after'); await shows(over, 'after');
    }),
    t.test('twitch: a dead line and an unanswered join are noticed', async (t) => {
      const a = await setup(t), over = await a.tab('/overlay');
      a.tw('before'); await shows(over, 'before'); await sleep(2500); assert.equal(a.f.socks.length, 1, 'a quiet but healthy line is kept');
      a.f.mute = true; a.f.socks[0].dead = true;
      await until(() => a.f.socks.length > 1, 'new connection', 10); a.f.mute = false; await until(() => a.f.socks.length > 2, 'joined again', 10);
      await sleep(300); a.tw('back\u2028again'); await until(() => over.getByText(/back\s*again/).isVisible(), 'after');
    }),
  ]);
});
