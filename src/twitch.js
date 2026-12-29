const unescapeTag = (v) => v.replace(/\\(.?)/g, (_, c) => ({ s: ' ', ':': ';', r: '\r', n: '\n', '\\': '\\' }[c] ?? c));

export function parseIrc(line) {
  const m = line.match(/^(?:@(\S+) )?(?::(\S+) )?(\S+)(?: (.*))?$/s);
  if (!m) return null;
  const tags = {};
  for (const t of (m[1] || '').split(';')) {
    const i = t.indexOf('=');
    if (i > 0) tags[t.slice(0, i)] = unescapeTag(t.slice(i + 1));
  }
  const rest = m[4] || '';
  const at = rest.startsWith(':') ? 0 : rest.indexOf(' :');
  const text = at < 0 ? '' : rest.slice(at === 0 ? 1 : at + 2);
  return { tags, prefix: m[2] || '', command: m[3], text };
}

// Emote positions count whole characters (code points), not UTF-16 units.
export function emoteParts(text, emotes) {
  const chars = [...text];
  const spots = [];
  for (const e of (emotes || '').split('/')) {
    const [id, ranges] = e.split(':');
    for (const r of (ranges || '').split(',')) {
      const [a, b] = r.split('-').map(Number);
      if (id && Number.isInteger(b)) spots.push({ id, a, b });
    }
  }
  spots.sort((x, y) => x.a - y.a);
  const parts = [];
  let pos = 0;
  for (const { id, a, b } of spots) {
    if (a > pos) parts.push({ text: chars.slice(pos, a).join('') });
    parts.push({ img: `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(id)}/default/dark/2.0`, alt: chars.slice(a, b + 1).join('') });
    pos = b + 1;
  }
  if (pos < chars.length) parts.push({ text: chars.slice(pos).join('') });
  return parts;
}

export function ircToMessage({ tags, prefix, text }) {
  const action = text.match(/^\x01ACTION (.*?)\x01?$/s);
  const badges = [];
  for (const [key, label] of [['broadcaster', 'host'], ['moderator', 'mod'], ['vip', 'vip']]) {
    if ((tags.badges || '').split(',').some((b) => b.startsWith(key + '/'))) badges.push(label);
  }
  return {
    id: 'tw:' + (tags.id || Date.now() + '-' + Math.random()), platform: 'TW', userId: tags['user-id'],
    name: tags['display-name'] || tags.login || prefix.split('!')[0],
    color: /^#[0-9a-f]{6}$/i.test(tags.color || '') ? tags.color : '',
    badges, parts: emoteParts(action ? action[1] : text, tags.emotes),
    ts: Number(tags['tmi-sent-ts']) || Date.now(),
  };
}

// Reads chat anonymously; no login is needed for this part.
export function startTwitch(channel, bus, url = process.env.ALLCHAT_TWITCH_IRC || 'wss://irc-ws.chat.twitch.tv:443') {
  let ws, timer, watchdog, beat, joined = false, answers = false, asked = 0, stopped = false, delay = 1000;
  const EVERY = Number(process.env.ALLCHAT_TWITCH_PING_MS) || 15_000;

  const alive = () => {
    clearTimeout(watchdog);
    // Twitch pings about every 5 minutes, so longer silence means a dead connection.
    watchdog = setTimeout(retry, 6 * 60_000, 'silent for 6 minutes');
  };
  const retry = (why = 'the connection closed') => {
    if (stopped) return;
    console.log('[TW] reconnecting:', why);
    clearInterval(beat);
    const old = ws;
    ws = null;
    clearTimeout(watchdog);
    clearTimeout(timer);
    try { old?.close(); } catch {}
    bus.setStatus('TW', 'connecting', 'Reconnecting');
    timer = setTimeout(open, delay);
    delay = Math.min(delay * 2, 30_000);
  };
  const open = () => {
    const me = ws = new WebSocket(url);
    alive();
    joined = false; asked = 0;
    // Messages sent while the line is dead are gone for good, so ask Twitch regularly whether it is still there.
    const born = Date.now();
    clearInterval(beat);
    beat = setInterval(() => {
      if (!joined) { if (Date.now() - born > EVERY) retry('Twitch did not let us in'); return; }
      if (answers && asked >= 2) return retry('Twitch stopped answering');
      asked++;
      try { me.send('PING :streamunity'); } catch {}
    }, EVERY);
    me.onopen = () => {
      me.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      me.send('NICK justinfan' + (10000 + Math.floor(Math.random() * 80000)));
      me.send('JOIN #' + channel);
    };
    me.onmessage = (ev) => {
      if (me !== ws) return;
      alive(); asked = 0;
      for (const line of String(ev.data).split('\r\n')) if (line) handle(parseIrc(line), me);
    };
    me.onclose = me.onerror = () => { if (me === ws) retry(); };
  };
  const handle = (m, me) => {
    if (!m) return;
    if (m.command === 'PING') me.send('PONG :' + m.text);
    else if (m.command === 'PONG') answers = true;
    else if (m.command === 'ROOMSTATE') { joined = true; delay = 1000; bus.setStatus('TW', 'live', channel); }
    else if (m.command === 'RECONNECT') retry('Twitch asked for it');
    else if (m.command === 'NOTICE' && m.tags['msg-id'] === 'msg_channel_suspended') bus.setStatus('TW', 'error', `Channel "${channel}" is not available`);
    else if (m.command === 'PRIVMSG') bus.message(ircToMessage(m));
    else if (m.command === 'USERNOTICE' && m.text) bus.message({ ...ircToMessage(m), note: m.tags['system-msg'] || '' });
    else if (m.command === 'CLEARMSG') bus.remove({ id: 'tw:' + m.tags['target-msg-id'] });
    else if (m.command === 'CLEARCHAT') bus.remove({ platform: 'TW', userId: m.tags['target-user-id'] });
  };

  bus.setStatus('TW', 'connecting');
  open();
  return () => { stopped = true; clearTimeout(timer); clearTimeout(watchdog); clearInterval(beat); const old = ws; ws = null; try { old?.close(); } catch {} };
}
