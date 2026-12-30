// What "Start StreamUnity" runs: starts the background app, opens the settings page, and goes away.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { dataDir, legacyDir } from './config.js';
import { selfArgs } from './part.js';
import { rollBack } from './update.js';

const HOME = `http://localhost:${Number(process.env.ALLCHAT_PORT) || 4747}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The version that is running, 'old' for one that cannot say (or does not answer), or null for none.
function running() {
  return new Promise((ok) => {
    const req = http.get(HOME + 'health', { agent: false, timeout: 2000 }, (res) => {
      let s = '';
      res.on('data', (d) => { s += d; });
      res.on('end', () => { try { ok(JSON.parse(s).version || 'old'); } catch { ok('old'); } });
    });
    req.on('timeout', () => { ok('old'); req.destroy(); });
    req.on('error', () => ok(null));
  });
}

function openBrowser() {
  if (process.env.ALLCHAT_NO_BROWSER) return;
  let [cmd, args] = [process.platform === 'darwin' ? 'open' : 'xdg-open', [HOME]];
  if (process.platform === 'win32') {
    // Edge comes with Windows and can show the page as a plain app window, without tabs or an address bar.
    const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean)
      .map((d) => path.join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find((f) => fs.existsSync(f));
    [cmd, args] = edge ? [edge, ['--app=' + HOME, '--window-size=1360,900']] : ['rundll32', ['url.dll,FileProtocolHandler', HOME]];
  }
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

// There is no console, so problems need a message box.
function show(text) {
  console.log(text);
  if (process.platform !== 'win32' || process.env.ALLCHAT_NO_BROWSER) return;
  spawn('powershell', ['-NoProfile', '-Command', "Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.MessageBox]::Show($env:ALLCHAT_TEXT, 'StreamUnity')"],
    { windowsHide: true, detached: true, stdio: 'ignore', env: { ...process.env, ALLCHAT_TEXT: text } }).on('error', () => {}).unref();
}

async function stop(old) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(dataDir + '/stop', '');
  if (old && legacyDir && fs.existsSync(legacyDir)) fs.writeFileSync(legacyDir + '/stop', ''); // All Chat, the old name
  for (let i = 0; i < 12; i++) { await sleep(500); if (!await running()) return true; }
  return false;
}

export async function launch(role) {
  const wantStop = role === '--stop', quiet = role !== '' && !wantStop;
  const now = await running();
  if (wantStop) {
    if (!now) return void console.log('StreamUnity is not running.');
    if (await stop(now !== VERSION)) return void console.log('StreamUnity is closed.');
    show('StreamUnity did not close. Restart the PC, or end it in Task Manager.');
    process.exitCode = 1;
    return;
  }
  if (now === VERSION) { console.log('StreamUnity is already running.'); return quiet || openBrowser(); }
  if (now && !await stop(true)) {
    show('An older version (All Chat) is still open. Close it, then start StreamUnity again.');
    process.exitCode = 1;
    return;
  }
  console.log('Starting StreamUnity...');
  spawn(process.execPath, selfArgs('--supervise'), { detached: true, windowsHide: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    if (await running() === VERSION) { console.log('StreamUnity is running in the background.'); return quiet || openBrowser(); }
  }
  if (role === '--updated') {
    fs.writeFileSync(dataDir + '/stop', '');
    await sleep(4000); // the watchdog of the broken version closes itself
    if (await rollBack().catch((e) => console.error('[update]', e.message))) return void spawn(process.execPath, ['--background'], { detached: true, windowsHide: true, stdio: 'ignore' }).unref();
  }
  show('StreamUnity did not start. Details are in ' + path.join(dataDir, 'log.txt'));
  process.exitCode = 1;
}
