// Optional Google Calendar connection (specs/003-google-calendar-invites/contracts/google.md).
// The owner creates their own Google Cloud OAuth client and connects it on the owner page. With the connection:
// busy times come from Google free/busy, and each booking becomes an event in the owner's primary calendar with a
// Google Meet link, Google emailing the visitor the invitation. Called with fetch; no SDK.
//
// Secrets (client secret, refresh token, access tokens) live only in the table and in memory: never in responses,
// logs or emails. Nothing a visitor wrote goes to Google except their name (in the title) and email (as the guest).

import { token, sha256 } from './calendar-api.mjs';
import { firstTime, utcDay } from './limits.mjs';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const API = 'https://www.googleapis.com/calendar/v3';
export const GOOGLE_SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.freebusy'];
const STATE_MS = 15 * 60_000;
const CLIENT_ID = /^[A-Za-z0-9._-]{10,200}\.apps\.googleusercontent\.com$/;

export class GoogleError extends Error {
  constructor(code, detail = '') { super(`${code}${detail ? `: ${detail}` : ''}`); this.code = code; }
}

export const maskClientId = (id) => (id ? `${id.slice(0, 8)}…${id.slice(id.indexOf('.apps.'))}` : '');

function emailFromIdToken(idToken) {
  try {
    const payload = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8'));
    return typeof payload.email === 'string' ? payload.email : '';
  } catch {
    return '';
  }
}

export function createGoogle({ store, clock = () => Date.now(), log = console, fetchImpl = globalThis.fetch, notify = async () => {}, domain = '' }) {
  let cfgCache = { at: -Infinity, value: null };
  let access = { token: '', exp: 0 };
  let fb = { at: -Infinity, periods: [], key: '' };

  async function cfg() {
    const now = clock();
    if (now - cfgCache.at < 30_000) return cfgCache.value;
    const item = await store.get('CONFIG', 'GOOGLE');
    cfgCache = { at: now, value: item && item.refreshToken ? item : null };
    return cfgCache.value;
  }
  async function saveCfg(value) {
    if (value) await store.put({ ...value, pk: 'CONFIG', sk: 'GOOGLE' });
    else await store.delete('CONFIG', 'GOOGLE');
    cfgCache = { at: clock(), value: value || null };
  }

  const form = (obj) => new URLSearchParams(obj).toString();
  async function post(url, body, timeoutMs = 8000) {
    const res = await fetchImpl(url, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form(body), signal: AbortSignal.timeout(timeoutMs),
    });
    let json = {};
    try { json = await res.json(); } catch { json = {}; }
    return { status: res.status, ok: res.ok, json };
  }

  async function status(baseUrl = '') {
    const c = await cfg();
    return {
      connected: Boolean(c),
      email: c?.email || '',
      clientIdMasked: maskClientId(c?.clientId || ''),
      busy: c ? c.busy !== false : false,
      invites: c ? c.invites !== false : false,
      error: c?.error || '',
      errorSince: c?.errorSince || '',
      redirectUri: baseUrl ? `${baseUrl}/owner/google/callback` : '',
    };
  }

  // Step 1 (signed-in owner): remember the client details under a one-time state and send the owner to Google.
  async function start({ clientId, clientSecret, baseUrl }) {
    const id = String(clientId || '').trim();
    const secret = String(clientSecret || '').trim();
    if (!CLIENT_ID.test(id)) return { error: 'The client ID should end in .apps.googleusercontent.com. Copy it from Google Auth platform > Clients.' };
    if (!/^[\x21-\x7e]{10,200}$/.test(secret)) return { error: 'The client secret looks wrong. Copy it again from the client you created (or its downloaded JSON).' };
    if (!baseUrl) return { error: 'The owner page address is unknown.' };
    const state = token(32);
    const redirectUri = `${baseUrl}/owner/google/callback`;
    await store.put({ pk: 'OWNER', sk: `GSTATE#${sha256(state)}`, clientId: id, clientSecret: secret, redirectUri, expiresAt: Math.floor((clock() + STATE_MS) / 1000) });
    const u = new URL(AUTH_URL);
    u.search = new URLSearchParams({
      client_id: id, redirect_uri: redirectUri, response_type: 'code', scope: GOOGLE_SCOPES.join(' '),
      access_type: 'offline', prompt: 'consent', state,
    }).toString();
    return { authUrl: u.href };
  }

  // Step 2 (Google redirects the browser back): returns the outcome for the page's address fragment.
  async function callback({ code, state, error }) {
    const item = state ? await store.take('OWNER', `GSTATE#${sha256(state)}`) : null;
    if (error) return 'error&reason=denied';
    if (!item) return 'error&reason=state';
    if (!code) return 'error&reason=exchange';
    let r;
    try {
      r = await post(TOKEN_URL, { code, client_id: item.clientId, client_secret: item.clientSecret, redirect_uri: item.redirectUri, grant_type: 'authorization_code' });
    } catch (err) {
      log.warn?.(JSON.stringify({ event: 'google_exchange_failed', error: err?.name }));
      return 'error&reason=exchange';
    }
    if (!r.ok) {
      log.warn?.(JSON.stringify({ event: 'google_exchange_failed', status: r.status, error: String(r.json.error || '').slice(0, 40) }));
      return 'error&reason=exchange';
    }
    if (!r.json.refresh_token) return 'error&reason=no_refresh_token';
    const granted = String(r.json.scope || '').split(' ');
    const missing = GOOGLE_SCOPES.filter((s) => s.startsWith('https://') && !granted.includes(s));
    await saveCfg({
      clientId: item.clientId, clientSecret: item.clientSecret, refreshToken: r.json.refresh_token,
      email: emailFromIdToken(r.json.id_token), scope: granted.join(' '), busy: true, invites: true,
      connectedAt: new Date(clock()).toISOString(), error: missing.length ? `Google didn't grant: ${missing.map((s) => s.split('/').pop()).join(', ')}. Connect again and tick every box.` : '', errorSince: '',
    });
    access = { token: r.json.access_token || '', exp: clock() + (Number(r.json.expires_in) || 0) * 1000 };
    fb = { at: -Infinity, periods: [], key: '' };
    log.log?.(JSON.stringify({ event: 'google_connected', missingScopes: missing.length }));
    return 'connected';
  }

  async function markError(message, { reconnect = false } = {}) {
    const c = await cfg();
    if (!c) return;
    const now = clock();
    await saveCfg({ ...c, error: message, errorSince: c.errorSince || new Date(now).toISOString() });
    if (reconnect && (await firstTime(store, `GOOGLE#${utcDay(now)}`, now, 2))) {
      await notify(`Website assistant: reconnect Google Calendar (${domain})`,
        `Google stopped accepting the website assistant's access to your calendar (${message}). Bookings still work, but they don't go into Google Calendar and visitors don't get Google invitations until you connect again on your owner page.`).catch(() => {});
    }
  }
  async function clearError() {
    const c = await cfg();
    if (c && (c.error || c.errorSince)) await saveCfg({ ...c, error: '', errorSince: '' });
  }

  async function accessToken() {
    const c = await cfg();
    if (!c) throw new GoogleError('not_connected');
    if (access.token && access.exp - 60_000 > clock()) return access.token;
    const r = await post(TOKEN_URL, { client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken, grant_type: 'refresh_token' });
    if (!r.ok) {
      if (r.json.error === 'invalid_grant' || r.json.error === 'invalid_client' || r.json.error === 'unauthorized_client') {
        await markError(`reconnect needed: ${r.json.error}`, { reconnect: true });
        throw new GoogleError('reconnect', r.json.error);
      }
      throw new GoogleError('token', `HTTP ${r.status}`);
    }
    access = { token: r.json.access_token, exp: clock() + (Number(r.json.expires_in) || 3600) * 1000 };
    return access.token;
  }

  async function api(method, path, body, timeoutMs = 6000) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetchImpl(`${API}${path}`, {
        method,
        headers: { authorization: `Bearer ${await accessToken()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 401 && attempt === 0) { access = { token: '', exp: 0 }; continue; }
      let json = {};
      try { json = res.status === 204 ? {} : await res.json(); } catch { json = {}; }
      return { status: res.status, ok: res.ok, json };
    }
    throw new GoogleError('unauthorized');
  }

  async function invitesOn() {
    const c = await cfg();
    return Boolean(c && c.invites !== false);
  }

  // An event for a confirmed booking. Returns { id, meetLink } or throws GoogleError.
  async function createEvent({ startMs, endMs, title, description, guest, requestId, location = '', withMeet = true }) {
    const body = {
      summary: title,
      description,
      start: { dateTime: new Date(startMs).toISOString() },
      end: { dateTime: new Date(endMs).toISOString() },
      attendees: [{ email: guest.email, displayName: guest.name }],
      guestsCanInviteOthers: false,
      guestsCanSeeOtherGuests: false,
      ...(location ? { location } : {}),
      ...(withMeet ? { conferenceData: { createRequest: { requestId, conferenceSolutionKey: { type: 'hangoutsMeet' } } } } : {}),
    };
    const r = await api('POST', `/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all`, body);
    if (!r.ok) throw new GoogleError('event', `HTTP ${r.status} ${String(r.json?.error?.message || '').slice(0, 120)}`);
    await clearError();
    const video = (r.json.conferenceData?.entryPoints || []).find((e) => e.entryPointType === 'video');
    return { id: r.json.id, meetLink: r.json.hangoutLink || video?.uri || '' };
  }

  async function cancelEvent(id) {
    const r = await api('DELETE', `/calendars/primary/events/${encodeURIComponent(id)}?sendUpdates=all`);
    if (!r.ok && r.status !== 404 && r.status !== 410) throw new GoogleError('cancel', `HTTP ${r.status}`);
    return true;
  }

  // Busy periods from Google free/busy, at most one call a minute; the last good answer when Google fails.
  async function busyPeriods(fromMs, toMs) {
    const c = await cfg();
    if (!c || c.busy === false) return [];
    const now = clock();
    if (now - fb.at < 60_000) return fb.periods;
    try {
      const r = await api('POST', '/freeBusy', { timeMin: new Date(fromMs).toISOString(), timeMax: new Date(toMs).toISOString(), items: [{ id: 'primary' }] }, 4000);
      if (!r.ok) throw new GoogleError('freebusy', `HTTP ${r.status}`);
      const cal = r.json.calendars?.primary || Object.values(r.json.calendars || {})[0] || {};
      if (cal.errors?.length) throw new GoogleError('freebusy', String(cal.errors[0].reason || ''));
      fb = { at: now, periods: (cal.busy || []).map((b) => ({ startMs: Date.parse(b.start), endMs: Date.parse(b.end) })).filter((b) => b.endMs > b.startMs) };
      await clearError();
    } catch (err) {
      log.warn?.(JSON.stringify({ event: 'google_freebusy_failed', error: err?.code || err?.name }));
      if (err?.code !== 'reconnect') await markError(`couldn't read busy times (${err?.code || err?.name || 'error'})`);
      fb = { ...fb, at: now - 30_000 }; // try again in about 30 s, keep the last good periods meanwhile
    }
    return fb.periods;
  }

  async function settings({ busy, invites }) {
    const c = await cfg();
    if (!c) return null;
    await saveCfg({ ...c, busy: busy !== false, invites: invites !== false });
    fb = { at: -Infinity, periods: [], key: '' };
    return true;
  }

  async function disconnect() {
    const c = await cfg();
    if (c) {
      try { await post(REVOKE_URL, { token: c.refreshToken }, 5000); } catch { /* deleting our copy still disconnects */ }
    }
    await saveCfg(null);
    access = { token: '', exp: 0 };
    fb = { at: -Infinity, periods: [], key: '' };
  }

  return { status, start, callback, invitesOn, createEvent, cancelEvent, busyPeriods, settings, disconnect };
}
