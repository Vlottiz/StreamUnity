// The streaming part. It runs alone, at high priority, so nothing in chat can interrupt a stream.
import os from 'node:os';
import { config } from './config.js';
import { joinSupervisor, setPriority, tell } from './part.js';
import { Restream } from './restream.js';

setPriority(os.constants.priority.PRIORITY_HIGH);
const out = new Restream(Number(process.env.ALLCHAT_RTMP_PORT) || 1935, (s) => tell({ t: 'out', state: s }));
joinSupervisor((m) => {
  if (m.t === 'outputs') out.configure(m.outputs);
  if (m.t === 'quit') out.quit();
  if (m.t === 'freeze' && process.env.ALLCHAT_TEST) for (;;);
});
out.start(config.outputs);
out.changed();
