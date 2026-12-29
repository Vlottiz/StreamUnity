// Real video from ffmpeg, through the real app, into ffmpeg acting as the platforms.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { Rtmp, amfDecode } from '../src/rtmp.js';
import { Alerts } from '../src/alerts.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what, n = 150) => { for (let i = 0; i < n; i++) { const v = await fn(); if (v) return v; await sleep(100); } assert.fail('timed out: ' + what); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allchat-out-'));
const F = (n) => path.join(dir, n);
const ff = (...a) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...a]);
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
const hashes = (f, map) => execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-map', map, '-c', 'copy', '-f', 'framemd5', '-']).toString().split('\n').filter((l) => l && l[0] !== '#').map((l) => l.split(',').at(-1).trim());
const kids = [];
const run = (cmd, args, opt = {}) => { const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'ignore'], ...opt }); kids.push(p); p.done = new Promise((r) => p.on('exit', r)); return p; };

async function app(extra = {}) {
  const port = await freePort(), rtmp = await freePort(), data = fs.mkdtempSync(F('data-')); fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ twitch: 'some_streamer', youtube: 'UCabcdefghijklmnopqrstuv' }));
  let log = '';
  const p = run(...(process.env.APP ? [process.env.APP, ['--supervise']] : [process.execPath, ['dist/all-chat.cjs', '--supervise']]), { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ALLCHAT_NO_BROWSER: '1', ALLCHAT_PORT: port, ALLCHAT_RTMP_PORT: rtmp, ALLCHAT_DATA: data, ALLCHAT_YOUTUBE: 'http://127.0.0.1:9', ALLCHAT_TWITCH_IRC: 'ws://127.0.0.1:9', ALLCHAT_TIKFINITY: 'ws://127.0.0.1:9', ...extra } });
  p.stdout.on('data', (d) => { log += d; }); p.stderr.on('data', (d) => { log += d; });
  const A = `http://localhost:${port}`;
  await until(() => fetch(A).then((r) => r.ok, () => false), 'app start');
  let state; const alerts = [];
  const ac = new AbortController();
  (async () => {
    const r = await fetch(A + '/api/events?as=dock', { signal: ac.signal }); let s = '';
    for await (const c of r.body) { s += Buffer.from(c); let i; while ((i = s.indexOf('\n\n')) >= 0) { const e = s.slice(0, i); s = s.slice(i + 2); const d = e.split('data: ')[1]; if (e.startsWith('event: init')) state = JSON.parse(d).out; if (e.startsWith('event: out')) state = JSON.parse(d); if (e.startsWith('event: alert')) alerts.push(JSON.parse(d)); } }
  })().catch(() => {});
  return { rtmp, A, port, data, log: () => fs.readFileSync(path.join(data, 'log.txt'), 'utf8'), state: () => state, alerts, set: (b) => fetch(A + '/api/outputs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(async (r) => ({ ok: r.ok, ...(await r.json()) })), stop() { ac.abort(); p.kill(); return p.done; } };
}
const platform = (port, file, key) => run('ffmpeg', ['-v', 'error', '-y', '-listen', '1', '-i', `rtmp://127.0.0.1:${port}/live/${key}`, '-c', 'copy', '-copyts', F(file)]);
const obs = (a, file, key = 'main', ...pre) => run('ffmpeg', ['-v', 'error', '-re', ...pre, '-i', F(file), '-c', 'copy', '-f', 'flv', `rtmp://127.0.0.1:${a.rtmp}/live/${key}`]);

test.before(() => {
  const make = (size, f, t) => ff('-f', 'lavfi', '-i', `testsrc2=s=${size}:r=30`, '-f', 'lavfi', '-i', 'sine=440:r=48000', '-t', t, '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '6000k', '-minrate', '6000k', '-maxrate', '6000k', '-bufsize', '6000k', '-nal-hrd', 'cbr', '-g', '30', '-c:a', 'aac', '-b:a', '160k', F(f));
  make('1920x1080', 'wide.flv', '12'); make('1080x1920', 'tall.flv', '8');
});
test.after(async () => { kids.forEach((k) => k.kill()); await sleep(2200); kids.forEach((k) => k.kill('SIGKILL')); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }); });

test('one stream reaches every platform unchanged, vertical stays separate', { concurrency: true }, async () => {
  const [p1, p2, p3] = [await freePort(), await freePort(), await freePort()];
  platform(p1, 'tw.flv', 'k1'); platform(p2, 'yt.flv', 'k2'); const tt = platform(p3, 'tt.flv', 'k3');
  const a = await app({ ALLCHAT_OUT_URLS: JSON.stringify({ tw: `rtmp://127.0.0.1:${p1}/live`, yt: `rtmp://127.0.0.1:${p2}/live`, tt: `rtmp://127.0.0.1:${p3}/live`, other: 'rtmp://127.0.0.1:9/dead' }) });
  await sleep(500);
  assert.match((await a.set({ tw: { on: true } })).error, /stream key/);
  assert.match((await a.set({ tt: { on: true, key: 'x', url: 'livecenter.tiktok.com' } })).error, /server address/);
  assert.ok((await a.set({ tw: { on: true, key: 'k1' }, yt: { on: true, key: 'k2' }, tt: { on: true, key: 'k3', url: 'rtmp://x/y', source: 'vertical' }, other: { on: true, key: 'deadsecret', url: 'rtmp://x/y' } })).ok);
  assert.ok(!/k1|deadsecret/.test(await (await fetch(a.A + '/api/settings')).text()), 'keys never go back to the page');
  const wide = obs(a, 'wide.flv'), tall = obs(a, 'tall.flv', 'vertical');
  await until(() => ['tw', 'yt', 'tt'].every((k) => a.state().outputs[k].state === 'live' && a.state().outputs[k].kbps > 3000), 'live');
  assert.equal(a.state().outputs.other.state === 'error' || a.state().outputs.other.state === 'connecting', true);
  assert.equal(a.state().sources.main.keySeconds, 1);
  // Saving the page again mid-stream with blank keys must not interrupt anyone.
  await a.set({ tw: { on: true }, yt: { on: true }, tt: { on: true, url: 'rtmp://x/y', source: 'vertical' }, other: { on: false, url: 'rtmp://x/y' } });
  assert.equal(a.state().outputs.tw.state, 'live');
  await Promise.all([wide.done, tall.done, tt.done]); await sleep(800);
  assert.equal(a.state().outputs.tw.state, 'waiting');
  for (const [got, src] of [['tw.flv', 'wide.flv'], ['yt.flv', 'wide.flv'], ['tt.flv', 'tall.flv']]) {
    const g = hashes(F(got), '0:v'), s = hashes(F(src), '0:v');
    // Frame 1 is compared from the second on: ffmpeg folds the stream header into the first one.
    const i = s.indexOf(g[1]);
    assert.ok(i > 0 && i <= 61, `${got} starts within 2 s (frame ${i})`);
    assert.deepEqual(g.slice(1), s.slice(i), got + ' video identical to the end');
    const ga = hashes(F(got), '0:a'), sa = hashes(F(src), '0:a');
    assert.deepEqual(ga, sa.slice(sa.indexOf(ga[0])), got + ' sound identical');
  }
  assert.ok(!/deadsecret/.test(a.log()), 'keys stay out of the log');
  a.stop();
});

test('platform drops and comes back; streams past 4h39m keep their clock', { concurrency: true }, async () => {
  const port = await freePort();
  const first = platform(port, 'drop1.flv', 'k');
  const a = await app({ ALLCHAT_OUT_URLS: JSON.stringify({ yt: `rtmp://127.0.0.1:${port}/live` }) });
  await sleep(400);
  await a.set({ yt: { on: true, key: 'k' } });
  // Start just before the 24-bit clock runs out, as after 4 h 39 min.
  const src = run('ffmpeg', ['-v', 'error', '-re', '-i', F('wide.flv'), '-c', 'copy', '-output_ts_offset', '16774', '-flvflags', 'no_duration_filesize', '-f', 'flv', `rtmp://127.0.0.1:${a.rtmp}/live/main`]);
  await until(() => a.state().outputs.yt.state === 'live', 'live'); await sleep(1500);
  first.kill('SIGKILL'); await first.done;
  const second = platform(port, 'drop2.flv', 'k');
  await until(() => a.state().outputs.yt.state === 'error', 'notices the drop');
  await until(() => a.state().outputs.yt.state === 'live', 'comes back');
  assert.equal(a.alerts.length, 0, 'a two-second hiccup is not worth an alarm');
  await src.done; await second.done;
  const g = hashes(F('drop2.flv'), '0:v'), s = hashes(F('wide.flv'), '0:v'), i = s.indexOf(g[1]);
  assert.ok(g.length > 60 && i > 0); assert.deepEqual(g.slice(1), s.slice(i));
  a.stop();
});

test('long timestamps survive our own reader and writer', async () => {
  const got = [];
  const srv = net.createServer((s) => new Rtmp(s, false).on('message', (m) => got.push(m))).listen(0, '127.0.0.1');
  await new Promise((r) => srv.on('listening', r));
  const c = net.connect(srv.address().port, '127.0.0.1'), r = new Rtmp(c, true);
  await new Promise((ok) => r.on('ready', ok));
  r.setChunkSize(4096);
  const big = Buffer.alloc(20000, 7);
  for (const ts of [5, 0xfffffe, 0xffffff, 0x1000010, 0xffffffff]) r.write(9, ts, 1, big);
  await until(() => got.length === 5, 'messages');
  assert.deepEqual(got.map((m) => m.ts), [5, 0xfffffe, 0xffffff, 0x1000010, 0xffffffff]);
  assert.ok(got.every((m) => m.data.equals(big)));
  c.destroy(); srv.close();
});

test('a stuck platform does not disturb the others or OBS', { concurrency: true }, async () => {
  const port = await freePort();
  platform(port, 'ok.flv', 'k');
  // Accepts the stream, then never reads another byte.
  const jam = net.createServer((s) => {
    s.on('error', () => {});
    const r = new Rtmp(s, false);
    r.on('message', (m) => {
      const [cmd, id] = m.type === 20 ? amfDecode(m.data) : [];
      if (cmd === 'connect') r.command(0, '_result', id, {}, {});
      if (cmd === 'createStream') r.command(0, '_result', id, null, 1);
      if (cmd === 'publish') { r.command(1, 'onStatus', 0, null, { level: 'status', code: 'NetStream.Publish.Start' }); s.pause(); }
    });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => jam.on('listening', r));
  const a = await app({ ALLCHAT_OUT_URLS: JSON.stringify({ tw: `rtmp://127.0.0.1:${jam.address().port}/live`, yt: `rtmp://127.0.0.1:${port}/live` }) });
  await sleep(400);
  await a.set({ tw: { on: true, key: 'j' }, yt: { on: true, key: 'k' } });
  // Sent at 4x speed so the stuck one fills up quickly.
  const src = obs(a, 'wide.flv', 'main', '-readrate', '4', '-stream_loop', '5');
  await until(() => a.state().outputs.tw.state === 'slow', 'slow is reported', 250);
  const alarm = await until(() => a.alerts.find((x) => x.sound), 'alert');
  assert.match(alarm.list[0].text, /Twitch: your upload/); assert.equal(alarm.list.length, 1); assert.equal(alarm.volume, 0.5);
  assert.equal(a.state().outputs.yt.state, 'live');
  await src.done; await sleep(800);
  const g = hashes(F('ok.flv'), '0:v');
  assert.ok(g.length >= 360 * 6 - 130, `healthy platform got ${g.length} of 2160 frames`);
  a.stop(); jam.close();
});

test('encrypted: a fake server is refused, a trusted one works; strangers cannot watch', { concurrency: true }, async () => {
  const cert = (n) => execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', F(n + '.key'), '-out', F(n + '.crt'), '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-days', '2'], { stdio: 'ignore' });
  cert('good'); cert('fake');
  const tls = await import('node:tls'); const seen = { good: [], fake: [] };
  const serve = (n) => new Promise((ok) => { const s = tls.createServer({ key: fs.readFileSync(F(n + '.key')), cert: fs.readFileSync(F(n + '.crt')) }, (c) => { c.on('error', () => {}); const r = new Rtmp(c, false); r.on('message', (m) => { const [cmd, id, , x] = m.type === 20 ? amfDecode(m.data) : ['media']; seen[n].push(cmd === 'publish' ? 'publish ' + x : cmd); if (cmd === 'connect') r.command(0, '_result', id, {}, {}); if (cmd === 'createStream') r.command(0, '_result', id, null, 1); if (cmd === 'publish') r.command(1, 'onStatus', 0, null, { level: 'status', code: 'NetStream.Publish.Start' }); }); }); s.on('tlsClientError', () => {}); s.listen(0, () => ok(s)); });
  const good = await serve('good'), fake = await serve('fake');
  const a = await app({ NODE_EXTRA_CA_CERTS: F('good.crt'), ALLCHAT_OUT_URLS: JSON.stringify({ tw: `rtmps://localhost:${good.address().port}/app`, tt: `rtmps://localhost:${fake.address().port}/game` }) });
  await a.set({ tw: { on: true, key: 'live_1' }, tt: { on: true, key: 'stream-1?expire=1&sign=a', url: 'rtmp://x/y', source: 'main' } });
  obs(a, 'tall.flv');
  await until(() => seen.good.includes('media'), 'encrypted video'); assert.ok(seen.good.includes('publish live_1'));
  await until(() => /security check/.test(a.state().outputs.tt.detail), 'fake refused'); assert.equal(seen.fake.length, 0);
  let out = ''; try { execFileSync('ffprobe', ['-v', 'error', `rtmp://127.0.0.1:${a.rtmp}/live/main`], { timeout: 5000, stdio: 'pipe' }); out = 'watched'; } catch { out = 'refused'; }
  assert.equal(out, 'refused');
  // A second OBS on the same picture is turned away without hurting the first.
  assert.notEqual(await obs(a, 'tall.flv').done, 0); assert.equal(a.state().outputs.tw.state, 'live');
  a.stop(); good.close(); fake.close();
});

test('watchdog: frozen chat leaves the stream alone; a frozen stream part comes back', { concurrency: true }, async () => {
  const port = await freePort();
  const first = platform(port, 'w1.flv', 'k');
  const a = await app({ ALLCHAT_TEST: '1', ALLCHAT_OUT_URLS: JSON.stringify({ tw: `rtmp://127.0.0.1:${port}/live` }) });
  const freeze = (part) => fetch(a.A + '/api/freeze', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ part }), signal: AbortSignal.timeout(2000) }).catch(() => {});
  const health = () => fetch(a.A + '/health', { signal: AbortSignal.timeout(1000) }).then((r) => r.json(), () => null);
  await sleep(500);
  await a.set({ tw: { on: true, key: 'k' } });
  const src = obs(a, 'wide.flv', 'main', '-stream_loop', '2');
  await until(() => a.state().outputs.tw.state === 'live', 'live');
  const size = () => (fs.existsSync(F('w1.flv')) ? fs.statSync(F('w1.flv')).size : 0);
  await until(() => size() > 500_000, 'video arriving');
  const before = await health();
  await freeze('web'); await sleep(500);
  assert.equal(await health(), null, 'chat part is frozen');
  const s1 = size(); await sleep(4000); assert.ok(size() - s1 > 1_500_000, 'video keeps flowing meanwhile');
  const after = await until(health, 'chat part back', 250);
  assert.notEqual(after.pid, before.pid);
  assert.equal(src.exitCode, null, 'OBS never noticed');
  await freeze('relay');
  await until(() => src.exitCode !== null, 'frozen stream part is killed', 200);
  await first.done; platform(port, 'w2.flv', 'k'); await sleep(400);
  obs(a, 'tall.flv'); await until(() => fs.existsSync(F('w2.flv')) && fs.statSync(F('w2.flv')).size > 500_000, 'streams again');
  assert.match(a.log(), /web froze/); assert.match(a.log(), /relay froze/);
  assert.doesNotMatch(a.log(), /Could not start|Unexpected problem/);
  // The stop file is what "Stop StreamUnity" uses.
  fs.writeFileSync(path.join(a.data, 'stop'), ''); await until(async () => !await health(), 'stops');
});

test('alerts: when they fire, repeat, clear and stay quiet', () => {
  const got = [], al = new Alerts((a) => got.push(a));
  const out = (state, detail = '', active = true, problem = '') => ({ problem, sources: { main: { active } }, outputs: { tw: { name: 'Twitch', source: 'main', state, detail }, yt: { name: 'YouTube', source: 'main', state: 'off', detail: '' } } });
  const run = (from, to, o) => { for (let t = from; t <= to; t += 1000) al.check(o, t); };
  run(0, 9000, out('error', 'Stream key is missing', false)); assert.equal(got.length, 0, 'silent when not streaming');
  run(10_000, 20_000, out('connecting')); run(21_000, 30_000, out('live')); assert.equal(got.length, 0, 'a normal start is silent');
  run(31_000, 32_000, out('error', 'Connection dropped')); run(33_000, 40_000, out('live')); assert.equal(got.length, 0, 'a blip is silent');
  // Retrying flips between error and connecting; that must still count as one problem.
  for (let t = 50_000; t < 56_000; t += 1000) al.check(out(t % 2000 ? 'connecting' : 'error', 'Connection dropped'), t);
  assert.equal(got.length, 1); assert.ok(got[0].sound); assert.match(got[0].list[0].text, /Twitch is not live. Connection dropped/);
  run(56_000, 114_000, out('error', 'Connection dropped')); assert.equal(got.filter((x) => x.sound).length, 2, 'sounds again after a minute');
  al.dismiss(); assert.deepEqual(got.at(-1).list, []);
  run(115_000, 300_000, out('error', 'Connection dropped')); assert.equal(got.filter((x) => x.sound).length, 2, 'quiet after Got it');
  run(301_000, 312_000, out('live')); assert.deepEqual(got.at(-1).fixed, ['Twitch is working again.']);
  run(320_000, 326_000, out('error', 'Connection dropped')); assert.equal(got.filter((x) => x.sound).length, 3, 'a new drop alerts again');
  al.check(out('waiting', '', false), 327_000); assert.deepEqual([got.at(-1).list, got.at(-1).fixed], [[], []], 'ending the stream clears it');
  run(330_000, 335_000, out('live', '', true, 'Streaming is restarting.')); assert.match(got.at(-1).list[0].text, /restarting/);
});
