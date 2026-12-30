import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Kept outside the app folder, so the folder can be shared or replaced without leaking the Twitch login.
const home = process.env.APPDATA || path.join(os.homedir(), '.config');
export const dataDir = process.env.ALLCHAT_DATA
  || path.join(home, 'StreamUnity');
// The app used to be called All Chat. Bring its settings along once; the old copy is left alone.
export const legacyDir = process.env.ALLCHAT_DATA ? '' : path.join(home, 'AllChat');
const file = path.join(dataDir, 'config.json');

const defaults = {
  twitch: '',
  youtube: '',
  youtubeLinks: '',
  tiktok: '',
  tiktokKey: '',
  twitchClientId: '',
  fontSize: 22,
  fadeSeconds: 0,
  background: 0,
  streamOrder: 'up', // up: newest message at the bottom. down: newest at the top
  dockSize: 18,
  dockOrder: 'up',
  alertVolume: 50,
  autoUpdate: true,
  auth: null,
  outputs: {},
};

if (legacyDir && !fs.existsSync(file)) {
  try { fs.mkdirSync(dataDir, { recursive: true }); fs.copyFileSync(path.join(legacyDir, 'config.json'), file, fs.constants.COPYFILE_EXCL); } catch {}
}

export const firstRun = !fs.existsSync(file);
export const config = { ...defaults };
if (!firstRun) {
  try { Object.assign(config, JSON.parse(fs.readFileSync(file, 'utf8'))); }
  catch (e) { console.error('Settings file could not be read, using defaults:', e.message); }
}

export function save(patch) {
  Object.assign(config, patch);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(config, null, 2), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}
