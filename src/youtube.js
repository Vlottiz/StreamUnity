// YouTube's official chat API has a small daily quota, so this reads the same feed the pop-out chat window uses.
const BASE = process.env.ALLCHAT_YOUTUBE || 'https://www.youtube.com';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
  Cookie: 'SOCS=CAI; PREF=hl=en', // skips the EU cookie consent page
};
const sleep = (ms, signal) => new Promise((r) => {
  if (signal.aborted) return r();
  const t = setTimeout(done, ms);
  function done() { clearTimeout(t); signal.removeEventListener('abort', done); r(); }
  signal.addEventListener('abort', done);
});
const limit = (signal) => AbortSignal.any([signal, AbortSignal.timeout(20_000)]);

async function page(path, signal) {
  const r = await fetch(BASE + path, { headers: HEADERS, signal: limit(signal) });
  if (!r.ok) throw new Error(`YouTube answered ${r.status}`);
  return r.text();
}

export function initialData(html) {
  const m = html.match(/ytInitialData["']?\]?\s*=\s*(\{.*?\})\s*;\s*<\/script>/s);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

export function findLiveVideos(data) {
  const ids = new Set();
  (function walk(o) {
    if (!o || typeof o !== 'object') return;
    const id = o.videoId || (o.contentId && String(o.contentType || '').includes('VIDEO') && o.contentId);
    if (typeof id === 'string' && id.length === 11
      && /"style":"LIVE"|BADGE_STYLE_TYPE_LIVE_NOW|THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE/.test(JSON.stringify(o))) { ids.add(id); return; }
    for (const v of Object.values(o)) walk(v);
  })(data);
  return [...ids];
}

export async function findStreams(channel, signal) {
  const [list, live] = await Promise.allSettled([page(`/${channel}/streams`, signal), page(`/${channel}/live`, signal)]);
  if (list.status === 'rejected' && live.status === 'rejected') throw list.reason;
  const ids = new Set(list.status === 'fulfilled' ? findLiveVideos(initialData(list.value)) : []);
  if (live.status === 'fulfilled') {
    const m = live.value.match(/<link rel="canonical" href="[^"]*watch\?v=([\w-]{11})"/);
    if (m && /"isLive":true/.test(live.value)) ids.add(m[1]);
  }
  return [...ids];
}

function runs(t) {
  if (!t) return [];
  if (t.simpleText) return [{ text: t.simpleText }];
  return (t.runs || []).map((r) => {
    if (!r.emoji) return { text: r.text || '' };
    const alt = r.emoji.shortcuts?.[0] || r.emoji.emojiId || '';
    if (!r.emoji.isCustomEmoji && r.emoji.emojiId) return { text: r.emoji.emojiId }; // a normal emoji character
    const img = r.emoji.image?.thumbnails?.at(-1)?.url;
    return img ? { img, alt } : { text: alt };
  });
}
const plain = (t) => runs(t).map((p) => p.text ?? p.alt).join('');

export function toMessage(item) {
  const r = item?.liveChatTextMessageRenderer || item?.liveChatPaidMessageRenderer || item?.liveChatMembershipItemRenderer;
  if (!r?.id) return null;
  const badges = [];
  for (const b of r.authorBadges || []) {
    const icon = b.liveChatAuthorBadgeRenderer?.icon?.iconType;
    if (icon === 'OWNER') badges.push('host');
    else if (icon === 'MODERATOR') badges.push('mod');
    else if (b.liveChatAuthorBadgeRenderer?.customThumbnail) badges.push('member');
  }
  const note = plain(r.purchaseAmountText) || (item.liveChatMembershipItemRenderer ? plain(r.headerSubtext) || plain(r.headerPrimaryText) || 'New member' : '');
  return {
    id: 'yt:' + r.id, platform: 'YT', userId: r.authorExternalChannelId || '',
    name: plain(r.authorName).replace(/^@/, '') || 'YouTube user',
    color: '', badges, parts: runs(r.message), note,
    ts: Math.floor(Number(r.timestampUsec) / 1000) || Date.now(),
  };
}

export function applyActions(actions, bus) {
  for (const a of actions || []) {
    // One entry in a shape nobody expected must not take the rest with it.
    try { apply(a, bus); } catch (e) { console.error('[YT] skipped an entry:', e.message, Object.keys(a || {}).join()); }
  }
}
function apply(a, bus) {
  // YouTube holds some messages for review: first an empty placeholder, then the real one as a replacement.
  const msg = toMessage(a.addChatItemAction?.item || a.replaceChatItemAction?.replacementItem);
  if (msg) bus.message(msg);
  const gone = a.removeChatItemAction || a.markChatItemAsDeletedAction;
  if (gone?.targetItemId) bus.remove({ id: 'yt:' + gone.targetItemId });
  const user = a.removeChatItemByAuthorAction || a.markChatItemsByAuthorAsDeletedAction;
  if (user?.externalChannelId) bus.remove({ platform: 'YT', userId: user.externalChannelId });
}

const nextOf = (chat) => {
  for (const c of chat?.continuations || []) {
    const d = c.invalidationContinuationData || c.timedContinuationData || c.reloadContinuationData;
    if (d?.continuation) return d;
  }
};

// Follows one stream's chat until it ends. onOpen fires once the chat is really readable.
export async function readChat(videoId, bus, signal, onOpen) {
  const html = await page(`/live_chat?is_popout=1&v=${videoId}`, signal);
  const chat = initialData(html)?.contents?.liveChatRenderer;
  const key = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1];
  const version = html.match(/"(?:INNERTUBE_CLIENT_VERSION|clientVersion)":"([^"]+)"/)?.[1];
  // The default view is "Top chat", which hides messages. The second menu entry is every message.
  const all = chat?.header?.liveChatHeaderRenderer?.viewSelector?.sortFilterSubMenuRenderer?.subMenuItems?.[1]?.continuation?.reloadContinuationData?.continuation;
  let next = all || nextOf(chat)?.continuation;
  if (!next || !version) return;
  onOpen();
  applyActions(chat.actions, bus);
  let fails = 0;
  while (!signal.aborted) {
    let wait = 2000;
    try {
      const r = await fetch(`${BASE}/youtubei/v1/live_chat/get_live_chat?prettyPrint=false${key ? '&key=' + encodeURIComponent(key) : ''}`, {
        method: 'POST', headers: { ...HEADERS, 'Content-Type': 'application/json' }, signal: limit(signal),
        body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: version, hl: 'en' } }, continuation: next }),
      });
      if (!r.ok) throw new Error(`YouTube answered ${r.status}`);
      const live = (await r.json()).continuationContents?.liveChatContinuation;
      applyActions(live?.actions, bus);
      const n = nextOf(live);
      if (!n) return; // stream over
      next = n.continuation;
      wait = Math.min(Math.max(n.timeoutMs || 2000, 1000), 2500);
      fails = 0;
    } catch (e) {
      if (signal.aborted) return;
      if (++fails >= 5) throw e;
      wait = 2000 * fails;
    }
    await sleep(wait, signal);
  }
}

export function startYouTube(channel, extraVideos, bus) {
  const stop = new AbortController();
  const open = new Map(); // videoId -> is its chat open
  const every = Number(process.env.ALLCHAT_RESCAN_MS) || 45_000;
  const steady = Number(process.env.ALLCHAT_STEADY_MS) || 30_000;
  let problem = '';

  const report = () => {
    const n = [...open.values()].filter(Boolean).length;
    if (stop.signal.aborted) return;
    if (n) bus.setStatus('YT', 'live', n === 1 ? '1 stream' : `${n} streams`);
    else if (problem) bus.setStatus('YT', 'error', problem);
    else bus.setStatus('YT', 'waiting', 'Not live yet');
  };
  const follow = (id) => {
    if (open.has(id)) return;
    open.set(id, false);
    let since = Infinity;
    readChat(id, bus, stop.signal, () => { since = Date.now(); open.set(id, true); report(); })
      .catch((e) => { if (!stop.signal.aborted) console.error('[YT]', id, e.message); })
      .finally(() => {
        open.delete(id); report();
        if (stop.signal.aborted) return;
        // A chat that was working may only have hiccuped. Look again now, not at the next scan.
        const lasted = Date.now() - since;
        console.log(`[YT] chat ${id} ended`);
        if (lasted > steady) setTimeout(() => { if (!stop.signal.aborted) follow(id); }, 2000);
      });
  };
  (async () => {
    bus.setStatus('YT', 'connecting');
    while (!stop.signal.aborted) {
      extraVideos.forEach(follow);
      problem = '';
      if (channel) {
        try { (await findStreams(channel, stop.signal)).forEach(follow); }
        catch (e) { problem = /^YouTube/.test(e.message) ? e.message : 'Could not reach YouTube, trying again'; }
      }
      if (![...open.values()].includes(false)) report();
      await sleep(every, stop.signal);
    }
  })();
  return () => stop.abort();
}
