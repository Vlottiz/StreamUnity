// Keeps the app up to date from this project's GitHub releases. A release needs a tag such as v1.6.0
// and the program itself, StreamUnity.exe, attached. Nothing is ever replaced while a stream is running.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { isSea } from 'node:sea';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { dataDir } from './config.js';

const TEST = process.env.ALLCHAT_UPDATES; // a stand-in for GitHub
const LATEST = TEST || 'https://api.github.com/repos/Vlottiz/StreamUnity/releases/latest';
const FILES = TEST ? new URL(TEST).origin + '/' : 'https://github.com/Vlottiz/StreamUnity/releases/download/';
const FIRST = TEST ? 500 : 20_000, EVERY = TEST ? 3000 : 6 * 3600_000, CALM = TEST ? 1000 : 5 * 60_000, PATIENCE = TEST ? 15_000 : 60_000;
const MAX = 300 * 1024 * 1024;

export const canUpdate = isSea() && (process.platform === 'win32' || !!TEST);
const EXE = process.execPath, NEW = EXE + '.new.exe', OLD = EXE + '.old';
const skipFile = path.join(dataDir, 'skipped-update.txt'); // the checksum of a download that did not work here

export function newer(a, b) {
  const [x, y] = [a, b].map((v) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v).trim())?.slice(1).map(Number));
  if (!x || !y) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}

async function checksum(file) {
  const h = crypto.createHash('sha256');
  for await (const part of fs.createReadStream(file)) h.update(part);
  return h.digest('hex');
}

// Puts the previous version back. Used when a new one does not start.
export async function rollBack() {
  if (!canUpdate || !fs.existsSync(OLD)) return false;
  const bad = await checksum(EXE);
  await fsp.writeFile(skipFile, bad);
  await fsp.rm(NEW, { force: true });
  await fsp.rename(EXE, NEW);
  await fsp.rename(OLD, EXE);
  console.log('The new version did not start, so the previous one is back');
  return true;
}

export class Updater {
  state = { can: canUpdate, version: VERSION, state: 'idle', text: '' };
  lastLive = 0;

  // isLive: is he streaming right now? isOn: may updates install by themselves?
  constructor({ isLive, isOn, onChange }) {
    Object.assign(this, { isLive, isOn, onChange });
    if (!canUpdate) return;
    // Getting this far means the new version works, so the old copy can go. It may take a moment to let go of it.
    setTimeout(() => { if (!this.installing) fsp.rm(OLD, { force: true, maxRetries: 10, retryDelay: 1000 }).catch(() => {}); }, FIRST / 2);
    setTimeout(() => this.auto(), FIRST);
    setInterval(() => this.auto(), EVERY);
    setInterval(() => { if (isLive()) this.lastLive = Date.now(); else if (this.ready && isOn() && Date.now() - this.lastLive > CALM) this.install().catch(() => {}); }, TEST ? 200 : 5000);
  }

  set(state, text = '') { this.state = { ...this.state, state, text }; this.onChange(this.state); }

  auto() { if (this.isOn() && !this.ready) this.check().catch(() => {}); }

  // Looks for a newer release and downloads it. Installing is a separate step.
  check() {
    this.checking ??= this.#check().catch((e) => {
      console.error('[update]', e.message, e.cause?.message || '');
      this.set('error', e.shown || 'Could not check for updates. Trying again later.');
      throw new Error(this.state.text);
    }).finally(() => { this.checking = null; });
    return this.checking;
  }

  async #check() {
    if (!canUpdate) throw Object.assign(new Error('not the packaged app'), { shown: 'Updates only work in the Windows app.' });
    if (this.ready || this.installing) return;
    this.set('checking', 'Checking for updates');
    const headers = { 'User-Agent': 'StreamUnity' };
    const res = await fetch(LATEST, { headers: { ...headers, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20_000) });
    if (res.status === 404) return this.set('idle', 'You have the latest version.');
    if (!res.ok) throw new Error('GitHub answered ' + res.status);
    const release = await res.json(), version = String(release.tag_name).replace(/^v/, '');
    if (!newer(version, VERSION)) return this.set('idle', 'You have the latest version.');
    const file = (release.assets || []).find((a) => a.name === 'StreamUnity.exe');
    const want = /^sha256:([0-9a-f]{64})$/.exec(file?.digest || '')?.[1];
    if (!want || !String(file.browser_download_url).startsWith(FILES) || !(file.size < MAX)) {
      console.log(`[update] ${version} has no usable StreamUnity.exe attached`);
      return this.set('idle', `Version ${version} is out, but it can't be installed automatically. Get it from the Releases page.`);
    }
    if ((await fsp.readFile(skipFile, 'utf8').catch(() => '')).trim() === want) {
      await fsp.rm(NEW, { force: true }).catch(() => {});
      return this.set('idle', `Version ${version} did not work on this PC, so you are staying on this one.`);
    }

    if (!fs.existsSync(NEW) || await checksum(NEW) !== want) {
      this.set('checking', `Downloading ${version}`);
      const get = await fetch(file.browser_download_url, { headers, signal: AbortSignal.timeout(30 * 60_000) });
      if (!get.ok) throw new Error('The download answered ' + get.status);
      let size = 0;
      const limit = new Transform({ transform(c, _, cb) { size += c.length; cb(size > MAX ? new Error('The download is too big') : null, c); } });
      try { await pipeline(Readable.fromWeb(get.body), limit, fs.createWriteStream(NEW, { mode: 0o755 })); }
      catch (e) {
        await fsp.rm(NEW, { force: true });
        if (['EACCES', 'EPERM', 'EROFS'].includes(e.code)) e.shown = "Windows does not let StreamUnity save files in its folder. Move StreamUnity.exe to Documents, for example, and open it from there.";
        throw e;
      }
      if (await checksum(NEW) !== want) { await fsp.rm(NEW, { force: true }); throw new Error('The download did not match its checksum'); }
    }
    // Does it run here at all, and is it really newer?
    const says = await new Promise((ok) => execFile(NEW, ['--version'], { windowsHide: true, timeout: 30_000 }, (e, out) => ok(e ? '' : String(out).trim())));
    if (!newer(says, VERSION)) {
      await fsp.writeFile(skipFile, want); await fsp.rm(NEW, { force: true });
      console.log(`[update] ${version} was refused, it says it is "${says}"`);
      return this.set('idle', `Version ${version} can't be used on this PC, so you are staying on this one.`);
    }
    this.ready = says;
    console.log(`[update] ${says} is ready`);
    this.set('ready', `Version ${says} is ready.`);
  }

  async install() {
    if (!this.ready || this.installing) return;
    if (this.isLive()) throw new Error('Not while you are live. It can be installed after the stream.');
    this.installing = true;
    this.set('installing', `Installing ${this.ready}`);
    console.log(`[update] installing ${this.ready}`);
    try {
      await fsp.rm(OLD, { force: true });
      await fsp.rename(EXE, OLD); // a running program can be renamed, but not overwritten
      try { await fsp.rename(NEW, EXE); } catch (e) { await fsp.rename(OLD, EXE); throw e; }
    } catch (e) {
      console.error('[update]', e.message);
      this.installing = false; this.ready = '';
      this.set('error', 'Windows did not allow replacing StreamUnity.exe. Close StreamUnity and replace it by hand.');
      throw new Error(this.state.text);
    }
    // The new version closes this one and takes over. If this is still running later, it never got that far.
    spawn(EXE, ['--updated'], { detached: true, windowsHide: true, stdio: 'ignore' }).on('error', () => {}).unref();
    setTimeout(async () => {
      try { await rollBack(); } catch (e) { console.error('[update]', e.message); }
      this.installing = false; this.ready = '';
      this.set('error', 'The new version did not start, so you are staying on this one.');
    }, PATIENCE);
  }
}
