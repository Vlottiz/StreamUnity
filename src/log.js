// Everything goes to a file, written in the background. A console window can freeze the whole
// program when someone clicks in it, so nothing here ever waits on one.
import fs from 'node:fs';
import path from 'node:path';
import { format } from 'node:util';
import { dataDir } from './config.js';

export const logFile = path.join(dataDir, 'log.txt');
let queue = '', busy = false;

function flush() {
  if (busy || !queue) return;
  busy = true;
  const text = queue;
  queue = '';
  fs.appendFile(logFile, text, () => { busy = false; flush(); });
}

export function logToFile(part) {
  try { fs.mkdirSync(dataDir, { recursive: true }); } catch {}
  const write = (...a) => {
    if (queue.length > 200_000) return; // the disk is stuck; keep running without a log
    queue += `${new Date().toISOString().slice(0, 19).replace('T', ' ')} [${part}] ${format(...a)}\n`;
    flush();
  };
  console.log = console.error = console.warn = write;
}

export function trimLog() {
  fs.stat(logFile, (e, s) => { if (!e && s.size > 1_000_000) fs.rename(logFile, logFile + '.old', () => {}); });
}
