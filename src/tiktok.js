import { SignConfig, TikTokLiveConnection } from 'tiktok-live-connector';

export function toMessage(d) {
  const u = d.user || {};
  const name = u.nickname || u.displayId || 'TikTok user';
  // Each emote carries the position in the text where it belongs.
  const chars = [...(d.content || '')];
  const parts = [];
  let pos = 0;
  for (const e of [...(d.emotes || [])].sort((a, b) => a.index - b.index)) {
    const img = e.emote?.image?.urlList?.[0];
    if (!img) continue;
    if (e.index > pos) { parts.push({ text: chars.slice(pos, e.index).join('') }); pos = e.index; }
    parts.push({ img, alt: 'emote' });
  }
  if (pos < chars.length) parts.push({ text: chars.slice(pos).join('') });
  const t = Number(d.common?.createTime) || 0;
  return {
    id: 'tt:' + (Number(d.common?.msgId) ? d.common.msgId : `${u.id}-${Date.now()}-${Math.random()}`),
    platform: 'TT', userId: String(u.id || ''), name, color: '', badges: [], parts,
    ts: t > 1e12 ? t : t > 1e9 ? t * 1000 : Date.now(),
  };
}

// Asks TikTok whether someone is live. The chat library has its own check, but TikTok answers that one with a
// "Please wait" page most of the time; an ordinary request gets through.
const SITE = process.env.ALLCHAT_TIKTOK ? 'http://' + process.env.ALLCHAT_TIKTOK : 'https://www.tiktok.com';
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36', 'Accept-Language': 'en-US,en;q=0.9' };
export async function findLive(username) {
  const get = async (path) => {
    const r = await fetch(SITE + path, { headers: HEADERS, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.text();
  };
  const read = (x) => { if (x?.liveRoom?.status === undefined || !x.user) throw new Error('no live details in the answer'); return { live: x.liveRoom.status === 2 && !!x.user.roomId, room: x.user.roomId, subOnly: x.liveRoom.liveSubOnly === 1 }; };
  const tried = [];
  try {
    const j = JSON.parse(await get(`/api-live/user/room/?aid=1988&app_name=tiktok_web&device_platform=web_pc&sourceType=54&uniqueId=${encodeURIComponent(username)}`) || '{}');
    if (/user.?not.?found/i.test(j.message)) return { live: false, missing: true };
    return read(j.data);
  } catch (e) { tried.push('api: ' + e.message); }
  try {
    const m = (await get(`/@${encodeURIComponent(username)}/live`)).match(/<script id="SIGI_STATE"[^>]*>(.*?)<\/script>/s);
    if (!m) throw new Error('TikTok sent a page without live details');
    return read(JSON.parse(m[1]).LiveRoom?.liveRoomUserInfo);
  } catch (e) { tried.push('page: ' + e.message); }
  throw Object.assign(new Error('Live check failed. ' + tried.join(' | ')), { name: 'LiveCheckError' });
}

function explain(e) {
  const s = `${e?.name || ''} ${e?.message || e}`;
  if (/rate.?limit|too many|429/i.test(s)) return 'Too many connection tries, waiting before the next one';
  if (e?.name === 'LiveCheckError') return 'TikTok did not answer the live check, trying again';
  return 'Could not connect, trying again';
}
const why = (e) => [e?.message || String(e), ...(e?.requestErrs || []).map((x) => x.message)].join(' | ').slice(0, 600);

const REPORT = Number(process.env.ALLCHAT_TIKTOK_REPORT_MS) || 60_000;
const SILENT = Number(process.env.ALLCHAT_TIKTOK_SILENT_MS) || 180_000;

export function startTikTok(username, apiKey, bus, Connection = TikTokLiveConnection, find = findLive) {
  let key = apiKey, stopped = false, timer, conn, watch, delay = 60_000, patience = SILENT;
  const again = (ms) => { clearInterval(watch); if (!stopped) { clearTimeout(timer); timer = setTimeout(attempt, ms); } };
  const drop = (c) => { try { c?.disconnect?.()?.catch?.(() => {}); } catch {} };

  async function attempt() {
    // The library remembers the first key it ever got; make it use the current one, or none.
    SignConfig.apiKey = key || undefined;
    SignConfig.cachedInstances = undefined;
    const c = conn = new Connection(username, {
      fetchRoomInfoOnConnect: false, // only repeats the live check below, and TikTok tends to block it
    });
    let ended = false, heard = Date.now(), since = Infinity;
    const got = {}; // what TikTok sent since the last report, by kind
    c.on('error', (e) => console.error('[TT]', e?.info || '', why(e?.exception || e)));
    c.on('decodedData', (kind) => {
      heard = Date.now();
      patience = SILENT;
      const k = kind.replace(/^Webcast|Message$/g, '');
      got[k] = (got[k] || 0) + 1;
    });
    c.on('chat', (d) => {
      if (stopped) return;
      try { bus.message(toMessage(d)); } catch (e) { console.error('[TT] skipped a message:', e.message); }
    });
    c.on('imDelete', (d) => {
      for (const id of d.deleteMsgIds || []) bus.remove({ id: 'tt:' + id });
      for (const id of d.deleteUserIds || []) bus.remove({ platform: 'TT', userId: String(id) });
    });
    const over = (ms = 10_000, state = 'waiting', text = 'Disconnected, checking again') => {
      if (ended || stopped) return;
      ended = true;
      bus.setStatus('TT', state, text);
      again(ms);
    };
    c.on('streamEnd', () => { over(); drop(c); });
    try {
      // This check goes to TikTok itself, so waiting to go live barely uses the shared connection service.
      const { live, room, missing, subOnly } = await find(username);
      if (stopped) return;
      if (missing) { bus.setStatus('TT', 'error', `There is no TikTok account called @${username}. Check the username in Settings`); return again(60_000); }
      if (!live) { bus.setStatus('TT', 'waiting', `@${username} is not live yet`); return again(20_000); }
      await c.connect(room);
      if (stopped || ended) return void drop(c);
      c.on('disconnected', (d) => { console.log('[TT] TikTok closed the connection', d?.code ?? '', d?.reason ?? ''); over(Date.now() - since > 60_000 ? 1500 : 10_000); }); // messages are missed until it is back
      delay = 60_000;
      heard = since = Date.now();
      clearInterval(watch);
      const report = () => {
        const list = Object.entries(got).map(([k, n]) => `${k} ${n}`).join(', ');
        console.log(`[TT] room ${c.roomId || '?'} sent: ${list || 'nothing'}`);
        for (const k in got) delete got[k];
      };
      // The library notices a dead line by itself. This is for a line that is fine but stays empty,
      // because a live room always sends something, such as viewer counts.
      let ticks = 0;
      watch = setInterval(() => {
        ticks++;
        if (ticks === 1 || ticks % 10 === 0) report();
        if (Date.now() - heard < patience) return;
        patience = Math.min(patience * 2, 30 * 60_000); // reconnecting is limited, so try less and less often
        report();
        over(10_000, 'error', subOnly ? 'TikTok sends no chat, probably because this live is set to subscribers only' : 'Connected, but TikTok sends no chat. Trying again');
        drop(c);
      }, REPORT);
      bus.setStatus('TT', 'live', '@' + username + (subOnly ? ', but this live looks set to subscribers only, so TikTok may hide its chat' : ''));
    } catch (e) {
      if (stopped || ended) return;
      ended = true;
      drop(c);
      console.error('[TT]', why(e));
      // The key is optional, so a wrong one must not stop the chat.
      if (key && /api.?key/i.test(e?.message) && /\b40[13]\b|invalid/i.test(e.message)) {
        console.log('[TT] The saved TikTok connection key is not valid. Going on without it');
        key = '';
        return again(1000);
      }
      if (/isn't online|UserOffline/i.test(`${e?.name} ${e?.message}`)) { bus.setStatus('TT', 'waiting', 'Not live yet'); return again(20_000); }
      bus.setStatus('TT', 'error', explain(e));
      if (e?.name === 'LiveCheckError') return again(20_000); // costs nothing, unlike a connection try
      again(Math.max(delay, Math.min(Number(e?.retryAfter) || 0, 60 * 60_000)));
      delay = Math.min(delay * 2, 10 * 60_000);
    }
  }
  bus.setStatus('TT', 'connecting');
  attempt();
  return () => { stopped = true; clearTimeout(timer); clearInterval(watch); drop(conn); };
}
