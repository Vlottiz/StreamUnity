// "Start with Windows": one entry in the current user's own startup list, only when it is turned on in the settings.
import { execFile } from 'node:child_process';
import { isSea } from 'node:sea';

const KEY = ['HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'StreamUnity'];
const OLD = [KEY[0], '/v', 'AllChat'];
export const canAutostart = process.platform === 'win32' && isSea();
const reg = (...args) => new Promise((ok) => execFile('reg', args, { windowsHide: true, timeout: 5000 }, (e, out) => ok(e ? null : out)));

export const getAutostart = async () => canAutostart && !!(await reg('query', ...KEY))?.includes(process.execPath);
export async function setAutostart(on) {
  if (!canAutostart) throw new Error('This only works in the Windows app.');
  const done = on ? await reg('add', ...KEY, '/t', 'REG_SZ', '/d', `"${process.execPath}" --background`, '/f') : (await reg('delete', ...KEY, '/f'), 'ok');
  if (done === null) throw new Error('Windows did not allow that change.');
}

// Someone who had "Start with Windows" on under the old name keeps it, pointing at this program.
export async function moveAutostart() {
  if (!canAutostart || await reg('query', ...OLD) === null) return;
  await setAutostart(true);
  await reg('delete', ...OLD, '/f');
  console.log('Start with Windows now opens StreamUnity');
}
