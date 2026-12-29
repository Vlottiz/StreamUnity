// Real updates between real builds, with a stand-in for GitHub. Needs three packaged builds:
// APP (this version), NEXT (a newer one that works) and BROKEN (a newer one whose chat part cannot start).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const { APP, NEXT, BROKEN } = process.env, skip = !(APP && NEXT && BROKEN) && 'needs APP, NEXT and BROKEN';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
const until = async (fn, what, seconds = 40) => { for (let i = 0; i < seconds * 5; i++) { const v = await fn(); if (v) return v; await sleep(200); } assert.fail('timed out: ' + what); };

async function setup(t, { file, tag, digest }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-update-')), exe = path.join(dir, 'StreamUnity'), data = path.join(dir, 'data');
  fs.copyFileSync(APP, exe); fs.chmodSync(exe, 0o755); fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ outputs: { tw: { on: false, key: 'keepme', url: '', source: 'main' } } }));
  const body = typeof file === 'string' ? fs.readFileSync(file) : file, hits = { api: 0, file: 0 };
  const hub = http.createServer((q, s) => {
    if (q.url === '/latest') { hits.api++; return s.end(JSON.stringify({ tag_name: tag, assets: [{ name: 'StreamUnity.exe', size: body.length, digest: 'sha256:' + (digest || crypto.createHash('sha256').update(body).digest('hex')), browser_download_url: `http://127.0.0.1:${hub.address().port}/file` }] })); }
    hits.file++; s.end(body);
  });
  await new Promise((r) => hub.listen(0, '127.0.0.1', r));
  const port = await freePort(), rtmp = await freePort(), A = `http://localhost:${port}`;
  const env = { ...process.env, ALLCHAT_UPDATES: `http://127.0.0.1:${hub.address().port}/latest`, ALLCHAT_NO_BROWSER: '1', ALLCHAT_PORT: port, ALLCHAT_RTMP_PORT: rtmp, ALLCHAT_DATA: data, ALLCHAT_TIKFINITY: 'ws://127.0.0.1:9' };
  t.after(async () => { spawnSync(exe, ['--stop'], { env }); hub.close(); hub.closeAllConnections(); await sleep(2500); fs.rmSync(dir, { recursive: true, force: true }); });
  spawnSync(exe, ['--background'], { env });
  const version = () => fetch(A + '/health').then((r) => r.json()).then((x) => x.version, () => '');
  const post = (p, b = {}) => fetch(A + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(async (r) => ({ ok: r.ok, ...(await r.json()) }));
  return { dir, exe, data, env, rtmp, hits, version, post, log: () => fs.readFileSync(path.join(data, 'log.txt'), 'utf8'), says: () => spawnSync(exe, ['--version']).stdout.toString().trim() };
}
const v = (f) => spawnSync(f, ['--version']).stdout.toString().trim();

test('updates', { skip, concurrency: true }, async (t) => {
  await Promise.all([
    t.test('a good release installs itself and keeps the settings', async (t) => {
      const a = await setup(t, { file: NEXT, tag: 'v' + v(NEXT) });
      await until(async () => await a.version() === v(NEXT), 'new version running');
      assert.equal(a.says(), v(NEXT));
      assert.equal(JSON.parse(fs.readFileSync(path.join(a.data, 'config.json'))).outputs.tw.key, 'keepme');
      await until(() => fs.readdirSync(a.dir).sort().join() === 'StreamUnity,data', 'no leftovers');
      const n = a.hits.file; await sleep(7000); assert.equal(a.hits.file, n, 'no second download'); assert.equal(await a.version(), v(NEXT));
    }),
    t.test('a download that was tampered with is thrown away', async (t) => {
      const a = await setup(t, { file: NEXT, tag: 'v' + v(NEXT), digest: 'a'.repeat(64) });
      await until(() => /did not match its checksum/.test(a.log()), 'refused'); await sleep(2000);
      assert.equal(await a.version(), v(APP)); assert.equal(a.says(), v(APP));
    }),
    t.test('a file that does not run is refused once and not fetched again', async (t) => {
      const a = await setup(t, { file: Buffer.from('#!/bin/sh\nexit 1\n'), tag: 'v9.0.0' });
      await until(() => /was refused/.test(a.log()), 'refused'); await sleep(7000);
      assert.equal(a.hits.file, 1); assert.ok(a.hits.api > 2); assert.equal(await a.version(), v(APP));
    }),
    t.test('a release that starts but does not work is undone', async (t) => {
      const a = await setup(t, { file: BROKEN, tag: 'v' + v(BROKEN) });
      await until(() => /the previous one is back/.test(a.log()), 'rolled back', 50);
      await until(async () => await a.version() === v(APP), 'old version running');
      assert.equal(a.says(), v(APP)); await sleep(6000); assert.equal(a.hits.file, 1, 'not tried again'); assert.equal(fs.readdirSync(a.dir).sort().join(), 'StreamUnity,data', 'no leftovers'); assert.equal(await a.version(), v(APP));
    }),
    t.test('a file that proves itself but never takes over is undone', async (t) => {
      const a = await setup(t, { file: Buffer.from('#!/bin/sh\n[ "$1" = --version ] && echo 9.0.0\nexit 0\n'), tag: 'v9.0.0' });
      await until(() => /the previous one is back/.test(a.log()), 'rolled back'); await sleep(3000);
      assert.equal(await a.version(), v(APP)); assert.equal(a.says(), v(APP));
    }),
    t.test('nothing is replaced during a stream, and it installs afterwards', async (t) => {
      const a = await setup(t, { file: NEXT, tag: 'v' + v(NEXT) });
      await a.post('/api/update/auto', { on: false });
      const obs = spawn('ffmpeg', ['-v', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=30', '-t', '12', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-f', 'flv', `rtmp://127.0.0.1:${a.rtmp}/live/main`], { stdio: 'ignore' });
      const done = new Promise((r) => obs.on('exit', r));
      await until(() => /\[OBS\] main started/.test(a.log()), 'streaming'); await sleep(1500);
      await a.post('/api/update/auto', { on: true });
      await until(() => /is ready/.test(a.log()), 'downloaded');
      const now = await a.post('/api/update/install'); assert.equal(now.ok, false); assert.match(now.error, /Not while you are live/);
      assert.equal(await done, 0, 'the stream ran to its end'); assert.doesNotMatch(a.log(), /installing/);
      await until(async () => await a.version() === v(NEXT), 'installed after the stream');
    }),
  ]);
});
