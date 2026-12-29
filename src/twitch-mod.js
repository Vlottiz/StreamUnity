import { config, save } from './config.js';
import { parseTwitch } from './parse.js';

const ID = process.env.ALLCHAT_TWITCH_ID || 'https://id.twitch.tv';
const API = process.env.ALLCHAT_TWITCH_API || 'https://api.twitch.tv';
const SCOPES = 'moderator:manage:banned_users moderator:manage:chat_messages';

const timeout = () => AbortSignal.timeout(15_000);
async function form(url, fields) {
  const r = await fetch(url, { method: 'POST', body: new URLSearchParams(fields), signal: timeout() });
  return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) };
}

export class TwitchMod {
  attempt = 0;
  channelIds = {};
  constructor(onChange) { this.onChange = onChange; }

  get state() {
    return { loggedInAs: config.auth?.login || '', pending: this.pending || null, error: this.error || '' };
  }
  changed() { this.onChange(this.state); }

  // Device login: Twitch shows a code page, and no password or secret touches this app.
  async login(clientId) {
    const mine = ++this.attempt;
    this.error = '';
    const { ok, body } = await form(ID + '/oauth2/device', { client_id: clientId, scopes: SCOPES });
    if (!ok) throw new Error(body.message ? `Twitch said: ${body.message}` : 'Twitch did not accept that Client ID');
    if (mine !== this.attempt) return this.state;
    this.pending = { code: body.user_code, url: body.verification_uri };
    this.poll(mine, clientId, body).catch((e) => {
      if (mine !== this.attempt) return;
      this.pending = null; this.error = e.message; this.changed();
    });
    this.changed();
    return this.state;
  }

  async poll(mine, clientId, dev) {
    const until = Date.now() + dev.expires_in * 1000;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, (dev.interval || 5) * 1000));
      if (mine !== this.attempt) return;
      let res;
      try {
        res = await form(ID + '/oauth2/token', {
          client_id: clientId, scopes: SCOPES, device_code: dev.device_code,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        });
      } catch { continue; } // brief network trouble
      if (mine !== this.attempt) return;
      if (res.ok) {
        const headers = { Authorization: 'Bearer ' + res.body.access_token, 'Client-Id': clientId };
        const me = await (await fetch(API + '/helix/users', { headers, signal: timeout() })).json();
        if (!me.data?.[0]) throw new Error('Logged in, but Twitch did not say who you are. Try again.');
        save({ twitchClientId: clientId, auth: { access: res.body.access_token, refresh: res.body.refresh_token, userId: me.data[0].id, login: me.data[0].login } });
        this.pending = null;
        this.changed();
        return;
      }
      if (!/authorization_pending|slow_down/i.test(res.body.message || '')) throw new Error(`Twitch login failed: ${res.body.message || res.status}`);
    }
    throw new Error('The login code expired. Press Log in to get a new one.');
  }

  logout() { this.attempt++; this.pending = null; this.error = ''; save({ auth: null }); this.changed(); }

  // Refresh tokens work only once, so simultaneous requests must share one refresh.
  refresh() {
    return this.refreshing ??= (async () => {
      const used = config.auth;
      const { ok, status, body } = await form(ID + '/oauth2/token', {
        client_id: config.twitchClientId, grant_type: 'refresh_token', refresh_token: used.refresh,
      });
      if (config.auth !== used) return; // logged out or in again meanwhile
      if (ok) return save({ auth: { ...used, access: body.access_token, refresh: body.refresh_token || used.refresh } });
      if (status === 400 || status === 401) {
        save({ auth: null });
        this.error = 'Your Twitch login expired. Log in again.';
        this.changed();
        throw new Error('Your Twitch login expired. Log in again in Settings.');
      }
      throw new Error('Twitch is not responding right now. Try again.');
    })().finally(() => { this.refreshing = null; });
  }

  async call(method, path, query, body, retried) {
    if (!config.auth) throw new Error('Log in to Twitch in Settings first.');
    const r = await fetch(`${API}/helix/${path}?${new URLSearchParams(query)}`, {
      method, signal: timeout(),
      headers: { Authorization: 'Bearer ' + config.auth.access, 'Client-Id': config.twitchClientId, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    if (r.status === 401 && !retried) { await this.refresh(); return this.call(method, path, query, body, true); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Twitch said: ${data.message || r.status}`);
    return data;
  }

  async who() {
    const login = parseTwitch(config.twitch);
    if (!config.auth) throw new Error('Log in to Twitch in Settings first.');
    if (login === config.auth.login) return { broadcaster_id: config.auth.userId, moderator_id: config.auth.userId };
    this.channelIds[login] ??= (await this.call('GET', 'users', { login })).data?.[0]?.id;
    if (!this.channelIds[login]) throw new Error(`Twitch channel "${login}" was not found.`);
    return { broadcaster_id: this.channelIds[login], moderator_id: config.auth.userId };
  }

  async ban(userId, seconds) {
    await this.call('POST', 'moderation/bans', await this.who(), { data: { user_id: userId, ...(seconds && { duration: seconds }) } });
  }
  async unban(userId) { await this.call('DELETE', 'moderation/bans', { ...await this.who(), user_id: userId }); }
  async deleteMessage(id) { await this.call('DELETE', 'moderation/chat', { ...await this.who(), message_id: id }); }
}
