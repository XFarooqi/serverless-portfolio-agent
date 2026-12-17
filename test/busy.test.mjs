import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/index.mjs';
import { loadConfig } from '../src/config.mjs';
import { createMemoryStore } from '../src/store.mjs';
import { createMockConverse } from './helpers/mock-bedrock.mjs';
import { maskUrl } from '../src/busy.mjs';

const profileText = readFileSync(new URL('../examples/profile.md', import.meta.url), 'utf8');
const widgetSource = readFileSync(new URL('../widget/widget.js', import.meta.url), 'utf8');
const googleIcs = readFileSync(new URL('./fixtures/ical/google.ics', import.meta.url), 'utf8');
const FN_HOST = 'abc123.lambda-url.us-east-1.on.aws';
const SELF = `https://${FN_HOST}`;
const CAL_URL = 'https://calendar.google.com/calendar/ical/sam%40example.com/private-0123456789abcdef/basic.ics';

function makeApp() {
  let now = Date.UTC(2027, 1, 1, 8, 0); // Mon 1 Feb 2027, 08:00 London
  const clock = () => now;
  const store = createMemoryStore({ clock });
  const published = [];
  const fetches = [];
  let response = { text: googleIcs };
  const fetchCalendar = async (url) => { fetches.push(url); await new Promise((r) => setTimeout(r, 5)); return response; };
  const app = createApp({
    config: { ...loadConfig({ ALLOWED_ORIGINS: 'https://example.com', STACK_UUID: 'test-stack' }), topicArn: 'arn:aws:sns:us-east-1:000000000000:t' },
    profileText, widgetSource, store, converseStream: createMockConverse([{ text: 'Hello.' }]), fetchCalendar,
    publish: async (input) => { published.push(input); }, clock, log: { log() {}, warn() {}, error() {} },
  });
  const call = async ({ method = 'POST', path, body, origin = SELF, auth } = {}) => {
    const s = { meta: null, chunks: [] };
    const open = (_rs, meta) => { s.meta = meta; return { write: (c) => { s.chunks.push(String(c)); return true; }, end: (cb) => cb?.() }; };
    await app.handle({
      rawPath: path, rawQueryString: '', headers: { ...(origin ? { origin } : {}), ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
      body: body === undefined ? '' : JSON.stringify(body), isBase64Encoded: false,
      requestContext: { domainName: FN_HOST, http: { method, sourceIp: '198.51.100.7' } },
    }, null, open);
    s.json = () => JSON.parse(s.chunks.join(''));
    return s;
  };
  const api = (action, body = {}, auth) => call({ path: `/owner/api/${action}`, body, auth });
  const signIn = async () => {
    await api('link');
    const t = /#k=([A-Za-z0-9_-]{43})/.exec(published.at(-1).Message)[1];
    return (await api('session', { token: t })).json().session;
  };
  const times = async () => (await call({ method: 'GET', path: '/availability', origin: null })).json().times;
  return { call, api, signIn, times, store, published, fetches, setResponse: (r) => { response = r; }, tick: (ms) => { now += ms; } };
}

test('a connected calendar hides exactly its busy periods (with the buffer)', async () => {
  const { api, signIn, times, store } = makeApp();
  const before = await times();
  assert.ok(before.includes('2027-02-03T10:00Z') && before.includes('2027-02-11T10:00Z'));
  const s = await signIn();
  const added = await api('calendar/add', { label: 'Personal', url: CAL_URL }, s);
  assert.equal(added.meta.statusCode, 200);
  const cal = added.json().calendar;
  assert.equal(cal.label, 'Personal');
  assert.equal(cal.maskedUrl, 'https://calendar.google.com/….ics');
  assert.equal(cal.status.busyInWindow > 0, true);
  assert.equal(cal.status.error, '');

  const after = await times();
  const day = (d) => after.filter((t) => t.startsWith(d)).map((t) => t.slice(11, 16));
  assert.deepEqual(day('2027-02-03'), ['10:45', '11:30', '12:15', '13:00', '13:45'], 'stand-up 09:30-10:00 and dentist 14:30-15:30');
  assert.deepEqual(day('2027-02-04'), ['10:00', '10:45', '11:30', '12:15', '13:00', '13:45', '14:30', '15:15'], 'the 16:00 call is after hours');
  assert.deepEqual(day('2027-02-08'), ['10:00', '12:15', '13:00', '13:45', '14:30', '15:15'], 'stand-up moved to 11:00');
  assert.ok(day('2027-02-05').includes('10:00'), 'Friday stand-up excluded by EXDATE');
  assert.ok(day('2027-02-10').includes('10:00'), 'Wednesday stand-up cancelled');
  assert.deepEqual(day('2027-02-11'), []);
  assert.deepEqual(day('2027-02-12'), []);

  const stored = JSON.stringify([...store.items.values()]);
  for (const secret of ['Dentist', 'insurance', 'High Street', 'stand-up']) assert.ok(!stored.includes(secret), `${secret} is not stored`);
  const state = (await api('state', {}, s)).json();
  assert.equal(state.calendars.length, 1);
  assert.ok(!JSON.stringify(state).includes('private-0123456789abcdef'), 'the secret address never goes back to the page');
});

test('connect refuses bad addresses and files, and saves nothing', async () => {
  const { api, signIn, setResponse, store } = makeApp();
  const s = await signIn();
  assert.match((await api('calendar/add', { label: 'X', url: 'http://example.com/a.ics' }, s)).json().error, /https:\/\//);
  assert.match((await api('calendar/add', { label: 'X', url: 'https://10.0.0.8/a.ics' }, s)).json().error, /private/);
  setResponse({ error: 'not_icalendar' });
  assert.match((await api('calendar/add', { label: 'X', url: CAL_URL }, s)).json().error, /didn't return a calendar file/);
  assert.equal(await store.get('CONFIG', 'CALENDARS'), null);
  setResponse({ text: googleIcs });
  assert.equal((await api('calendar/add', { label: 'A', url: CAL_URL }, s)).meta.statusCode, 200);
  assert.match((await api('calendar/add', { label: 'B', url: CAL_URL }, s)).json().error, /already connected/);
  await api('calendar/add', { label: 'B', url: `${CAL_URL}?b` }, s);
  await api('calendar/add', { label: 'C', url: `${CAL_URL}?c` }, s);
  assert.match((await api('calendar/add', { label: 'D', url: `${CAL_URL}?d` }, s)).json().error, /up to 3/);
});

test('refresh after 10 minutes, one fetch at a time; failures keep the last good copy and email once a day', async () => {
  const { api, signIn, times, fetches, setResponse, tick, published } = makeApp();
  const s = await signIn();
  await api('calendar/add', { label: 'Personal', url: CAL_URL }, s);
  assert.equal(fetches.length, 1);
  await times();
  assert.equal(fetches.length, 1, 'fresh: no fetch');

  tick(11 * 60_000);
  await Promise.all([times(), times(), times()]);
  assert.equal(fetches.length, 2, 'stale: exactly one of three requests refreshes');

  setResponse({ error: 'http_404' });
  tick(11 * 60_000);
  const t = await times();
  assert.equal(fetches.length, 3);
  assert.ok(!t.includes('2027-02-03T14:30Z'), 'the last good busy periods still apply');
  const st = (await api('state', {}, s)).json().calendars[0].status;
  assert.match(st.error, /404/);
  assert.ok(st.errorSince && st.lastGoodAt);
  const emailsBefore = published.length;

  tick(61 * 60_000);
  await times();
  assert.equal(published.length, emailsBefore + 1, 'failing for over an hour: one email');
  assert.match(published.at(-1).Subject, /can't read your calendar "Personal"/);
  assert.ok(published.at(-1).Message.includes(`${SELF}/owner`));
  assert.ok(!published.at(-1).Message.includes('private-0123456789abcdef'));
  tick(11 * 60_000);
  await times();
  assert.equal(published.length, emailsBefore + 1, 'no second email the same day');

  setResponse({ text: googleIcs });
  const refreshed = (await api('calendar/refresh', { id: (await api('state', {}, s)).json().calendars[0].id }, s)).json().calendar;
  assert.equal(refreshed.status.error, '');
  assert.equal(refreshed.status.errorSince, '');
});

test('disconnecting a calendar frees its times', async () => {
  const { api, signIn, times } = makeApp();
  const s = await signIn();
  const { calendar } = (await api('calendar/add', { label: 'Personal', url: CAL_URL }, s)).json();
  assert.ok(!(await times()).includes('2027-02-11T10:00Z'));
  assert.deepEqual((await api('calendar/remove', { id: calendar.id }, s)).json(), { removed: true });
  assert.ok((await times()).includes('2027-02-11T10:00Z'));
  assert.equal((await api('calendar/remove', { id: calendar.id }, s)).meta.statusCode, 404);
});

test('a booking request for a time a connected calendar blocks is refused', async () => {
  const { api, signIn, call } = makeApp();
  const s = await signIn();
  await api('calendar/add', { label: 'Personal', url: CAL_URL }, s);
  // The visitor calendar never shows 14:30 on 3 Feb, but a scripted request is re-checked too.
  const r = await call({ path: '/book', origin: 'https://example.com', body: { timeId: '2027-02-03T14:30Z', name: 'Lee', email: 'lee@example.org', topic: 'x', hp: '', elapsedMs: 9000 } });
  assert.deepEqual([r.meta.statusCode, r.json().code], [409, 'taken']);
});

test('masking keeps the host and the last characters only', () => {
  assert.equal(maskUrl('https://outlook.office365.com/owa/calendar/abc/def/calendar.ics'), 'https://outlook.office365.com/….ics');
  assert.equal(maskUrl('nonsense'), '…');
});

test('the chat tools offer no time that a busy period blocks', async () => {
  const { createToolbox } = await import('../src/tools.mjs');
  const { parseProfile } = await import('../src/profile.mjs');
  const { settings } = parseProfile(profileText);
  const NOW = Date.UTC(2027, 1, 1, 8, 0);
  const make = (busy) => createToolbox({
    settings, store: createMemoryStore({ clock: () => NOW }), conv: { id: 'c1', offeredTimes: new Set() }, emit() {}, clock: () => NOW,
    log: { log() {}, warn() {}, error() {} }, notifier: { send: async () => {} }, limits: { bookingsPerDay: 2, bookingsPerEmailPerDay: 1 },
    retention: { bookingDaysAfter: 30 }, stackUuid: 's', visitor: { timeZone: 'Europe/London', timeZoneValid: true, locale: 'en-GB', key: 'k' },
    getBusy: async () => busy,
  });
  const free = await make([]).execute('find_open_times', { from_date: '2027-02-03' });
  assert.equal(free.times[0].time_id, '2027-02-03T10:00Z');
  const blocked = await make([{ startMs: Date.UTC(2027, 1, 3, 9, 30), endMs: Date.UTC(2027, 1, 3, 12, 0) }]).execute('find_open_times', { from_date: '2027-02-03' });
  assert.equal(blocked.times[0].time_id, '2027-02-03T12:15Z', 'first time after the busy morning plus the buffer');
});
