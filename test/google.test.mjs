import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/index.mjs';
import { loadConfig } from '../src/config.mjs';
import { createMemoryStore } from '../src/store.mjs';
import { createMockConverse } from './helpers/mock-bedrock.mjs';
import { maskClientId } from '../src/google.mjs';

const profileText = readFileSync(new URL('../examples/profile.md', import.meta.url), 'utf8');
const widgetSource = readFileSync(new URL('../widget/widget.js', import.meta.url), 'utf8');
const pages = { owner: readFileSync(new URL('../pages/owner.html', import.meta.url), 'utf8'), ownerJs: '/* js */', book: '<html></html>' };
const FN_HOST = 'abc123.lambda-url.us-east-1.on.aws';
const SELF = `https://${FN_HOST}`;
const SITE = 'https://example.com';
const CLIENT_ID = '1234567890-abcdefghijklmnop.apps.googleusercontent.com';
const CLIENT_SECRET = 'GOCSPX-super-secret-value';
const MEET = 'https://meet.google.com/abc-defg-hij';
const idToken = (email) => `x.${Buffer.from(JSON.stringify({ email })).toString('base64url')}.y`;

// A stand-in for Google's OAuth and Calendar endpoints.
function fakeGoogle() {
  const g = { calls: [], revoked: false, eventFail: false, fbFail: false, fbBusy: [], codes: { good: true } };
  g.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const body = opts.body ? (String(opts.headers?.['content-type'] || '').includes('json') ? JSON.parse(opts.body) : Object.fromEntries(new URLSearchParams(opts.body))) : null;
    g.calls.push({ method: opts.method || 'GET', path: u.pathname, query: u.search, body, auth: opts.headers?.authorization || '' });
    const reply = (status, json) => ({ ok: status >= 200 && status < 300, status, json: async () => json });
    if (u.host === 'oauth2.googleapis.com' && u.pathname === '/token') {
      if (body.grant_type === 'authorization_code') {
        if (body.code === 'good') return reply(200, { access_token: 'at-1', expires_in: 3600, refresh_token: 'rt-1', scope: 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.freebusy', id_token: idToken('sam@gmail.example') });
        if (body.code === 'norefresh') return reply(200, { access_token: 'at-1', expires_in: 3600, scope: 'openid' });
        return reply(400, { error: 'invalid_grant' });
      }
      if (body.grant_type === 'refresh_token') return g.revoked ? reply(400, { error: 'invalid_grant' }) : reply(200, { access_token: `at-${g.calls.length}`, expires_in: 3600 });
    }
    if (u.host === 'oauth2.googleapis.com' && u.pathname === '/revoke') return reply(200, {});
    if (u.pathname === '/calendar/v3/calendars/primary/events' && opts.method === 'POST') {
      if (g.eventFail) return reply(500, { error: { message: 'backend error' } });
      return reply(200, { id: 'ev-1', hangoutLink: body.conferenceData ? MEET : undefined });
    }
    if (u.pathname.startsWith('/calendar/v3/calendars/primary/events/') && opts.method === 'DELETE') return reply(204, {});
    if (u.pathname === '/calendar/v3/freeBusy') {
      if (g.fbFail) return reply(500, {});
      return reply(200, { calendars: { primary: { busy: g.fbBusy } } });
    }
    return reply(404, {});
  };
  return g;
}

function makeApp() {
  let now = Date.UTC(2027, 1, 1, 8, 0); // Mon 1 Feb 2027, London
  const clock = () => now;
  const store = createMemoryStore({ clock });
  const published = [];
  const logs = [];
  const g = fakeGoogle();
  const app = createApp({
    config: { ...loadConfig({ ALLOWED_ORIGINS: SITE, STACK_UUID: 'test-stack' }), topicArn: 'arn:aws:sns:us-east-1:000000000000:t' },
    profileText, widgetSource, pages, store, converseStream: createMockConverse([{ text: 'Hello.' }]), fetchImpl: g.fetch,
    publish: async (input) => { published.push(input); }, clock, log: { log: (l) => logs.push(l), warn: (l) => logs.push(l), error: (l) => logs.push(l) },
  });
  const call = async ({ method = 'POST', path, body, origin = SELF, auth, query = '', ip = '198.51.100.7' } = {}) => {
    const s = { meta: null, chunks: [] };
    const open = (_rs, meta) => { s.meta = meta; return { write: (c) => { s.chunks.push(String(c)); return true; }, end: (cb) => cb?.() }; };
    await app.handle({
      rawPath: path, rawQueryString: query, headers: { ...(origin ? { origin } : {}), ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
      body: body === undefined ? '' : JSON.stringify(body), isBase64Encoded: false,
      requestContext: { domainName: FN_HOST, http: { method, sourceIp: ip } },
    }, null, open);
    s.text = () => s.chunks.join('');
    s.json = () => JSON.parse(s.text());
    return s;
  };
  const api = (action, body = {}, auth) => call({ path: `/owner/api/${action}`, body, auth });
  const signIn = async (remember = false) => {
    await api('link');
    const t = /#k=([A-Za-z0-9_-]{43})/.exec(published.at(-1).Message)[1];
    return (await api('session', { token: t, remember })).json();
  };
  const connect = async (session, code = 'good') => {
    const start = await api('google/start', { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET }, session);
    const state = new URL(start.json().authUrl).searchParams.get('state');
    return call({ method: 'GET', path: '/owner/google/callback', origin: null, query: `state=${state}&code=${code}` });
  };
  const book = (timeId, extra = {}) => call({ path: '/book', origin: SITE, ip: extra.ip || '198.51.100.7', body: { timeId, name: 'Lee Park', email: 'lee@example.org', topic: 'SECRET TOPIC about our API', hp: '', elapsedMs: 9000, timeZone: 'America/New_York', ...extra } });
  const times = async () => (await call({ method: 'GET', path: '/availability', origin: null })).json().times;
  return { app, store, published, logs, g, call, api, signIn, connect, book, times, tick: (ms) => { now += ms; } };
}

test('sessions: "Keep me signed in" lasts 30 days, otherwise 12 hours; the owner page carries public branding only', async () => {
  const t = makeApp();
  const short = await t.signIn(false);
  const long = await t.signIn(true);
  const hours = (s) => Math.round((Date.parse(s.expiresAt) - Date.UTC(2027, 1, 1, 8, 0)) / 3_600_000);
  assert.equal(hours(short), 12);
  assert.equal(hours(long), 30 * 24);
  t.tick(13 * 3_600_000);
  assert.equal((await t.api('state', {}, short.session)).meta.statusCode, 401);
  assert.equal((await t.api('state', {}, long.session)).meta.statusCode, 200);
  const page = (await t.call({ method: 'GET', path: '/owner', origin: null })).text();
  assert.match(page, /<script type="application\/json" id="owner-config">\{"ownerName":"Sam Rivera","domain":"example.com","site":"https:\/\/example.com\/","accent":"#2563eb"\}<\/script>/);
});

test('connect: start checks the client details and builds Google\'s consent URL; only a signed-in owner can start', async () => {
  const t = makeApp();
  assert.equal((await t.api('google/start', { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET })).meta.statusCode, 401);
  const { session } = await t.signIn();
  assert.match((await t.api('google/start', { clientId: 'nope', clientSecret: CLIENT_SECRET }, session)).json().error, /apps\.googleusercontent\.com/);
  assert.match((await t.api('google/start', { clientId: CLIENT_ID, clientSecret: 'x' }, session)).json().error, /secret/);
  const r = (await t.api('google/start', { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET }, session)).json();
  const u = new URL(r.authUrl);
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(u.searchParams.get('client_id'), CLIENT_ID);
  assert.equal(u.searchParams.get('redirect_uri'), `${SELF}/owner/google/callback`);
  assert.equal(u.searchParams.get('access_type'), 'offline');
  assert.equal(u.searchParams.get('prompt'), 'consent');
  assert.deepEqual(u.searchParams.get('scope').split(' '), ['openid', 'email', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.freebusy']);
  assert.match(u.searchParams.get('state'), /^[A-Za-z0-9_-]{43}$/);
  assert.ok(!r.authUrl.includes(CLIENT_SECRET));
});

test('callback: connects once per state; denied, forged, reused and refresh-less answers are refused; no secret reaches the page', async () => {
  const t = makeApp();
  const { session } = await t.signIn();
  const ok = await t.connect(session);
  assert.equal(ok.meta.statusCode, 302);
  assert.equal(ok.meta.headers.location, '/owner#google=connected');
  const token = t.g.calls.find((c) => c.body?.grant_type === 'authorization_code').body;
  assert.equal(token.redirect_uri, `${SELF}/owner/google/callback`);
  assert.equal(token.client_secret, CLIENT_SECRET);
  const state = (await t.api('state', {}, session)).json();
  assert.equal(state.google.connected, true);
  assert.equal(state.google.email, 'sam@gmail.example');
  assert.equal(state.google.clientIdMasked, maskClientId(CLIENT_ID));
  assert.equal(state.google.redirectUri, `${SELF}/owner/google/callback`);
  const visible = JSON.stringify(state);
  for (const secret of [CLIENT_SECRET, 'rt-1', 'at-1']) assert.ok(!visible.includes(secret), secret);

  const start = (await t.api('google/start', { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET }, session)).json();
  const st = new URL(start.authUrl).searchParams.get('state');
  const cb = (q) => t.call({ method: 'GET', path: '/owner/google/callback', origin: null, query: q });
  assert.equal((await cb(`state=${st}&error=access_denied`)).meta.headers.location, '/owner#google=error&reason=denied');
  assert.equal((await cb(`state=${st}&code=good`)).meta.headers.location, '/owner#google=error&reason=state', 'the denied attempt used the state up');
  assert.equal((await cb(`state=${'a'.repeat(43)}&code=good`)).meta.headers.location, '/owner#google=error&reason=state');
  assert.equal((await t.connect(session, 'norefresh')).meta.headers.location, '/owner#google=error&reason=no_refresh_token');
  assert.equal((await t.connect(session, 'bad')).meta.headers.location, '/owner#google=error&reason=exchange');
  assert.ok(!t.logs.join('\n').match(/GOCSPX|rt-1|at-1/), 'no secrets in logs');
});

test('a booking becomes a Google event with a Meet link and an invitation; the topic stays out of it', async () => {
  const t = makeApp();
  const { session } = await t.signIn();
  await t.connect(session);
  const slot = (await t.times()).find((x) => x.startsWith('2027-02-03'));
  const r = await t.book(slot);
  assert.equal(r.meta.statusCode, 200);
  assert.equal(r.json().booking.meetingLink, MEET);
  const ev = t.g.calls.find((c) => c.path === '/calendar/v3/calendars/primary/events');
  assert.equal(ev.query, '?conferenceDataVersion=1&sendUpdates=all');
  assert.equal(ev.body.summary, 'Sam Rivera and Lee Park: 30-minute call');
  assert.deepEqual(ev.body.attendees, [{ email: 'lee@example.org', displayName: 'Lee Park' }]);
  assert.equal(ev.body.conferenceData.createRequest.conferenceSolutionKey.type, 'hangoutsMeet');
  assert.equal(ev.body.start.dateTime, `${slot.replace('Z', ':00.000Z')}`);
  assert.equal(ev.body.guestsCanInviteOthers, false);
  assert.ok(!JSON.stringify(ev.body).includes('SECRET TOPIC'), 'what the visitor wrote never goes to Google');
  const item = await t.store.get('BOOKING', slot);
  assert.equal(item.googleEventId, 'ev-1');
  assert.equal(item.meetingLink, MEET);
  const mail = t.published.at(-1).Message;
  assert.match(mail, /Added to your Google Calendar with a Google Meet link\. Google emailed lee@example\.org an invitation\./);
  assert.ok(mail.includes(`Meeting link: ${MEET}`));
  assert.match(mail, /SECRET TOPIC/, 'the owner still sees the topic');

  const c = (await t.api('cancel', { timeId: slot }, session)).json();
  assert.equal(c.googleCancelled, true);
  const del = t.g.calls.find((x) => x.method === 'DELETE');
  assert.equal(del.path, '/calendar/v3/calendars/primary/events/ev-1');
  assert.equal(del.query, '?sendUpdates=all');
});

test('Google trouble never costs the booking: errors fall back to the Jitsi room and revoked access asks to reconnect once a day', async () => {
  const t = makeApp();
  const { session } = await t.signIn();
  await t.connect(session);
  const slots = await t.times();
  t.g.eventFail = true;
  const r = await t.book(slots[3]);
  assert.equal(r.meta.statusCode, 200);
  assert.match(r.json().booking.meetingLink, /^https:\/\/meet\.jit\.si\/SamRivera-/);
  assert.match(t.published.at(-1).Message, /Couldn't add this to your Google Calendar \(event\)\. The visitor didn't get a Google invitation\./);

  t.g.eventFail = false;
  t.g.revoked = true;
  t.tick(2 * 3_600_000); // the cached access token is still fine for an hour; expire it
  const r2 = await t.book(slots[9], { ip: '10.0.0.9', email: 'b@example.org' });
  assert.equal(r2.meta.statusCode, 200);
  assert.match(r2.json().booking.meetingLink, /meet\.jit\.si/);
  const reconnect = t.published.filter((p) => /reconnect Google Calendar/.test(p.Subject));
  assert.equal(reconnect.length, 1);
  assert.match((await t.api('state', {}, session)).json().google.error, /reconnect needed: invalid_grant/);
  await t.book(slots[12], { ip: '10.0.0.10', email: 'c@example.org' });
  assert.equal(t.published.filter((p) => /reconnect Google Calendar/.test(p.Subject)).length, 1, 'at most one a day');
});

test('free/busy from Google blocks times, at most one call a minute, and can be switched off', async () => {
  const t = makeApp();
  const { session } = await t.signIn();
  await t.connect(session);
  t.g.fbBusy = [{ start: '2027-02-03T09:30:00Z', end: '2027-02-03T12:00:00Z' }];
  const first = await t.times();
  const wed = first.filter((x) => x.startsWith('2027-02-03'));
  assert.equal(wed[0], '2027-02-03T12:15Z', 'busy morning plus the break');
  await t.times();
  assert.equal(t.g.calls.filter((c) => c.path === '/calendar/v3/freeBusy').length, 1, 'cached');
  await t.api('google/settings', { busy: false, invites: true }, session);
  t.tick(31_000);
  assert.equal((await t.times()).filter((x) => x.startsWith('2027-02-03'))[0], '2027-02-03T10:00Z');
});

test('own fixed link with Google: the event uses that link and no Meet; disconnect revokes and forgets', async () => {
  const t = makeApp();
  const { session } = await t.signIn();
  await t.connect(session);
  const s = (await t.api('state', {}, session)).json().settings;
  await t.api('settings', { settings: { ...s, meeting: { type: 'link', url: 'https://zoom.example/j/9' } } }, session);
  const slot = (await t.times())[0];
  const b = (await t.book(slot)).json().booking;
  assert.equal(b.meetingLink, 'https://zoom.example/j/9');
  const ev = t.g.calls.find((c) => c.path === '/calendar/v3/calendars/primary/events');
  assert.equal(ev.body.conferenceData, undefined);
  assert.equal(ev.body.location, 'https://zoom.example/j/9');

  const d = (await t.api('google/disconnect', {}, session)).json();
  assert.equal(d.google.connected, false);
  assert.ok(t.g.calls.some((c) => c.path === '/revoke' && c.body.token === 'rt-1'));
  assert.equal(await t.store.get('CONFIG', 'GOOGLE'), null);
});
