// Everything the three platforms produce goes through here and out to the overlay and dock.
const MAX = 200;
export class Bus {
  history = [];
  seen = new Set();
  status = { TT: { state: 'off' }, TW: { state: 'off' }, YT: { state: 'off' } };
  clients = new Set();
  counts = { TT: 0, TW: 0, YT: 0 };

  send(type, data) { for (const c of this.clients) c(type, data); }

  // msg: { id, platform, userId, name, color, badges[], parts[], ts, note? }
  message(msg) {
    if (this.seen.has(msg.id)) return;
    this.seen.add(msg.id);
    if (this.seen.size > 5000) this.seen.delete(this.seen.values().next().value);
    msg.at = Date.now(); // when it got here; the platforms' own clocks can differ from this one
    this.counts[msg.platform]++;
    this.history.push(msg);
    if (this.history.length > MAX) this.history.shift();
    this.send('message', msg);
  }

  // Remove one message ({id}), everything by one person ({platform,userId}), or a platform ({platform}).
  remove(match) {
    for (const m of this.history) {
      if (match.id ? m.id === match.id : m.platform === match.platform && (!match.userId || m.userId === match.userId)) m.removed = true;
    }
    this.send('remove', match);
  }

  setStatus(platform, state, detail = '') {
    const old = this.status[platform];
    if (old.state === state && old.detail === detail) return;
    this.status[platform] = { state, detail };
    console.log(`[${platform}] ${state}${detail ? ' - ' + detail : ''}`);
    this.send('status', this.status);
  }
}
