// Turns whatever someone pastes in the settings page into what each platform needs.
export function parseTwitch(input) {
  const s = String(input || '').trim();
  const m = s.match(/twitch\.tv\/(?:popout\/|moderator\/|u\/)?([A-Za-z0-9_]+)/i) || s.match(/^[@#]?([A-Za-z0-9_]{2,25})$/);
  return m ? m[1].toLowerCase() : '';
}

export function parseTikTok(input) {
  const s = String(input || '').trim();
  const m = s.match(/tiktok\.com\/@([\w.]+)/i) || s.match(/^@?([\w.]{2,30})$/);
  return m && !/tiktok\.com$/i.test(m[1]) ? m[1].toLowerCase() : '';
}

// Returns a youtube.com path for the channel: "channel/UC..." or "@handle".
export function parseYouTubeChannel(input) {
  const s = String(input || '').trim();
  const id = s.match(/UC[\w-]{22}/);
  if (id) return 'channel/' + id[0];
  const h = s.match(/youtube\.com\/@([\w.-]+)/i) || s.match(/^@([\w.-]+)$/);
  return h ? '@' + h[1] : '';
}

export function parseYouTubeVideos(input) {
  const out = [];
  for (const part of String(input || '').split(/[\s,]+/)) {
    const m = part.match(/(?:[?&]v=|youtu\.be\/|\/live\/|\/shorts\/|\/video\/)([\w-]{11})(?![\w-])/) || part.match(/^([\w-]{11})$/);
    if (m && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}
