// Decides when a stream problem deserves a sound and a red banner. Short hiccups are ignored.
const WAIT = { error: 3000, slow: 4000, connecting: 15_000 }; // how long each may last first
const CALM = 8000;    // this long without trouble before it counts as fixed
const REPEAT = 60_000; // sound again if it is still broken and nobody pressed "Got it"

export class Alerts {
  problems = new Map(); // id -> { name, text, since, okSince, raised, dismissed, sounded }

  constructor(onChange) { this.onChange = onChange; }

  // What is wrong right now, going by the streaming part's own report.
  static read(out) {
    const bad = new Map(), good = new Map();
    const outputs = Object.entries(out.outputs).filter(([, o]) => o.state !== 'off');
    if (out.problem && outputs.length) bad.set('app', { name: 'Streaming', kind: 'error', text: out.problem });
    for (const [id, o] of outputs) {
      if (!out.sources[o.source]?.active) continue; // not streaming, so nothing can be broken
      if (o.state === 'live') good.set(id, o.name);
      else if (o.state === 'slow') bad.set(id, { name: o.name, kind: 'slow', text: `${o.name}: your upload can't keep up, so frames are being skipped. Lower the bitrate in OBS or untick a platform.` });
      else if (o.state === 'error') bad.set(id, { name: o.name, kind: 'error', text: `${o.name} is not live. ${o.detail}` });
      else if (o.state === 'connecting') bad.set(id, { name: o.name, kind: 'connecting', text: `${o.name} is not live. ${o.detail || 'Still connecting'}` });
    }
    return { bad, good };
  }

  check(out, now = Date.now()) {
    const { bad } = Alerts.read(out), fixed = [];
    let sound = false, changed = false;
    for (const [id, b] of bad) {
      const p = this.problems.get(id) || { since: now };
      this.problems.set(id, p);
      p.okSince = 0;
      p.name = b.name;
      // While it retries, the state flips between "error" and "connecting"; keep the first explanation.
      if (!p.raised || (b.kind !== 'connecting' && p.text !== b.text)) { changed ||= !!p.raised; p.text = b.text; }
      if (b.kind !== 'connecting') p.wait = Math.min(p.wait ?? Infinity, WAIT[b.kind]);
      if (!p.raised && now - p.since >= (p.wait ?? WAIT.connecting)) { p.raised = true; p.sounded = now; sound = changed = true; }
      else if (p.raised && !p.dismissed && now - p.sounded >= REPEAT) { p.sounded = now; sound = changed = true; }
    }
    for (const [id, p] of this.problems) {
      if (bad.has(id)) continue;
      const stopped = id !== 'app' && !out.sources[out.outputs[id]?.source]?.active;
      p.okSince ||= now;
      if (!stopped && p.raised && now - p.okSince < CALM) continue;
      if (!stopped && !p.raised && now - p.okSince < 1000) continue;
      this.problems.delete(id);
      if (p.raised) { changed = true; if (!stopped) fixed.push(`${p.name} is working again.`); }
    }
    if (changed) this.onChange({ list: this.list, fixed, sound });
  }

  get list() { return [...this.problems].filter(([, p]) => p.raised && !p.dismissed).map(([id, p]) => ({ id, text: p.text })); }

  dismiss() {
    for (const p of this.problems.values()) if (p.raised) p.dismissed = true;
    this.onChange({ list: this.list, fixed: [], sound: false });
  }
}
