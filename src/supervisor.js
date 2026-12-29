// The watchdog. Starts the chat and streaming parts, and restarts either one if it stops or freezes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { dataDir } from './config.js';
import { trimLog } from './log.js';
import { selfArgs, setPriority } from './part.js';

export const stopFile = path.join(dataDir, 'stop');
const parts = {
  web: { patience: 15_000 },
  relay: { patience: 6_000 }, // OBS and the platforms give up on a silent stream quickly
};
let quitting = false, outState = null;

const say = (name, m) => { const c = parts[name].child; if (c?.connected) c.send(m, () => {}); };

function start(name) {
  const p = parts[name];
  if (quitting) return;
  p.beat = Date.now() + 15_000; // time to start up
  const child = p.child = spawn(process.execPath, selfArgs('--' + name), { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true, env: { ...process.env, ALLCHAT_RESTARTS: String(p.restarts || 0) } });
  child.on('message', (m) => {
    if (m.t === 'beat') p.beat = Math.max(p.beat, Date.now());
    else if (m.t === 'ready') { p.beat = Date.now(); if (!parts.relay.child) start('relay'); if (outState) say('web', { t: 'out', state: outState }); }
    else if (m.t === 'out') { outState = m.state; say('web', m); }
    else if (m.t === 'outputs') say('relay', m);
    else if (m.t === 'freeze' && process.env.ALLCHAT_TEST) say(m.part, m);
    else if (m.t === 'quit') quit();
  });
  child.on('error', (e) => console.error(name, 'could not start:', e.message));
  child.on('exit', (code) => {
    if (p.child !== child || quitting) return;
    if (name === 'web' && code === 3 && !p.restarts) { console.log('Another StreamUnity already has the port'); process.exit(3); }
    const now = Date.now();
    p.restarts = (p.restarts || 0) + 1;
    p.recent = (p.recent || []).filter((t) => now - t < 60_000).concat(now);
    // Restart at once, but slow down if it keeps failing.
    const wait = p.recent.length > 5 ? 10_000 : 200;
    console.log(`${name} stopped (${code ?? 'killed'}), restarting in ${wait} ms`);
    if (name === 'relay' && outState) { outState = { ...outState, problem: 'Streaming is restarting. OBS reconnects by itself.' }; say('web', { t: 'out', state: outState }); }
    setTimeout(() => start(name), wait);
  });
}

function quit() {
  if (quitting) return;
  quitting = true;
  console.log('Closing');
  say('relay', { t: 'quit' }); // lets the platforms end the stream properly
  setTimeout(() => {
    for (const p of Object.values(parts)) p.child?.kill('SIGKILL');
    setTimeout(() => process.exit(0), 200);
  }, 1500);
}

setPriority(os.constants.priority.PRIORITY_HIGH);
fs.rmSync(stopFile, { force: true });
process.on('SIGTERM', quit);
process.on('SIGINT', quit);
process.on('uncaughtException', (e) => console.error('Watchdog problem, still running:', e));
trimLog();
setInterval(trimLog, 600_000);
let last = Date.now();
setInterval(() => {
  const now = Date.now();
  // After the PC sleeps, everyone's clock jumped. Give the parts a fresh start instead of killing them.
  if (now - last > 5000) for (const p of Object.values(parts)) p.beat = now + 5000;
  last = now;
  for (const [name, p] of Object.entries(parts)) {
    if (p.child && p.child.exitCode === null && !p.child.killed && now - p.beat > p.patience) {
      console.log(`${name} froze for ${Math.round((now - p.beat) / 1000)} s, restarting it`);
      p.child.kill('SIGKILL');
    }
  }
  fs.access(stopFile, (e) => { if (!e) { fs.rm(stopFile, () => {}); quit(); } });
}, 1000);
start('web');
