// Backup for TikTok chat: the TikFinity desktop app repeats the live chat on this computer (its "Event API").
// It is only used while the direct connection is not working, so nothing shows twice.
import WebSocket from 'ws';

const URL_ = process.env.ALLCHAT_TIKFINITY || 'ws://127.0.0.1:21213/';
const RETRY = Number(process.env.ALLCHAT_TIKFINITY_MS) || 15_000;
const FRESH = 90_000; // a live room always sends something, so silence means its stream is over

export function fromTikFinity(d) {
  const u = d.user || {}, text = String(d.comment ?? d.content ?? '');
  const userId = String(d.userId || u.userId || u.id || ''), t = Number(d.createTime || d.common?.createTime) || 0;
  const msgId = d.msgId || d.common?.msgId;
  const parts = text ? [{ text }] : [];
  for (const e of Array.isArray(d.emotes) ? d.emotes : []) { const img = e.emoteImageUrl || e.emote?.image?.urlList?.[0]; if (img) parts.push({ img, alt: 'emote' }); }
  return {
    id: 'tt:' + (Number(msgId) ? msgId : `${userId}-${Date.now()}-${Math.random()}`),
    platform: 'TT', userId, name: String(d.nickname || u.nickname || d.uniqueId || u.uniqueId || 'TikTok user'), color: '', badges: [], parts,
    ts: t > 1e12 ? t : t > 1e9 ? t * 1000 : Date.now(),
  };
}

// Returns a stand-in bus for the direct connection, which steps aside for TikFinity when needed.
export function withTikFinity(bus) {
  let direct = { state: 'off', detail: '' }, heard = 0, stopped = false, timer, ws;
  const publish = () => {
    if (stopped) return;
    if (direct.state !== 'live' && Date.now() - heard < FRESH) bus.setStatus('TT', 'live', 'Through TikFinity');
    else bus.setStatus('TT', direct.state, direct.detail);
  };
  const connect = () => {
    if (stopped) return;
    ws = new WebSocket(URL_, { handshakeTimeout: 5000 });
    ws.on('open', () => console.log('[TT] TikFinity is running here and can step in'));
    ws.on('error', () => {}); // not running, which is normal
    ws.on('close', () => { heard = 0; publish(); timer = setTimeout(connect, RETRY); });
    ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (!['chat', 'gift', 'share', 'follow', 'like', 'roomUser', 'subscribe', 'member'].includes(m?.event)) return;
      heard = Date.now();
      publish();
      if (m.event !== 'chat' || direct.state === 'live' || !m.data) return;
      const msg = fromTikFinity(m.data);
      if (msg.parts.length) bus.message(msg);
    });
  };
  connect();
  const check = setInterval(publish, 10_000);
  return {
    message: (m) => bus.message(m), remove: (m) => bus.remove(m),
    setStatus(_, state, detail = '') { direct = { state, detail }; publish(); },
    stop() { stopped = true; clearTimeout(timer); clearInterval(check); ws?.on('error', () => {}); ws?.terminate(); },
  };
}
