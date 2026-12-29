// Shared by the two worker parts (chat and streams): heartbeat, priority, and staying alive.
import os from 'node:os';
import { isSea } from 'node:sea';

// How to start another copy of this program: the single exe needs no script path.
export const selfArgs = (role) => (isSea() ? [role] : [process.argv[1], role]);

export function setPriority(level) {
  try { os.setPriority(level); } catch (e) { console.log('Could not raise priority:', e.message); }
}

export const tell = (m) => { if (process.connected) process.send(m, () => {}); };

export function joinSupervisor(onMessage) {
  // One platform misbehaving mid-stream must not take the others down.
  process.on('uncaughtException', (e) => console.error('Unexpected problem, still running:', e));
  process.on('unhandledRejection', (e) => console.error('Unexpected problem, still running:', e?.message || e));
  process.on('message', onMessage);
  process.on('disconnect', () => process.exit(0)); // never linger without the watchdog
  let last = Date.now();
  setInterval(() => {
    const late = Date.now() - last - 1000;
    last = Date.now();
    if (late > 2000) console.log(`Was frozen for ${(late / 1000).toFixed(1)} s`);
    tell({ t: 'beat' });
  }, 1000);
}
