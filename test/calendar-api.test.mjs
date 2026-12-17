import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createApp } from '../src/index.mjs';
import { loadConfig } from '../src/config.mjs';
import { createMemoryStore } from '../src/store.mjs';
import { createMockConverse } from './helpers/mock-bedrock.mjs';
import { settingsFromProfile } from '../src/availability.mjs';
import { parseProfile } from '../src/profile.mjs';

const profileText = readFileSync(new URL('../examples/profile.md', import.meta.url), 'utf8');
const widgetSource = readFileSync(new URL('../widget/widget.js', import.meta.url), 'utf8');
const bookPage = readFileSync(new URL('../pages/book.html', import.meta.url), 'utf8');
const NOW = Date.UTC(2027, 1, 3, 9, 0); // Wed 3 Feb 2027 09:00 London (an ordinary week)
const SITE = 'https://example.com';
const FN_HOST = 'abc123.lambda-url.us-east-1.on.aws';
const SELF = `https://${FN_HOST}`;

function makeApp({ env = {}, clock = () => NOW } = {}) {
  const store = createMemoryStore({ clock });
  const published = [];
  const logs = [];
  const app = createApp({
    config: { ...loadConfig({ ALLOWED_ORIGINS: SITE, STACK_UUID: 'test-stack', ...env }), topicArn: 'arn:aws:sns:us-east-1:000000000000:t' },
    profileText, widgetSource, pages: { book: bookPage }, store,
    converseStream: createMockConverse([{ text: 'unused' }]),
    publish: async (input) => { published.push(input); }, clock,
    log: { log: (l) => logs.push(l), warn: (l) => logs.push(l), error: (l) => logs.push(l) },
  });
  const call = async ({ method = 'GET', path, body, origin = SITE, ip = '198.51.100.7', query = '', headers = {} } = {}) => {
    const s = { meta: null, chunks: [] };
    const open = (_rs, meta) => {
      s.meta = meta;
      return { write: (c) => { s.chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); return true; }, end: (cb) => cb?.() };
    };
    await app.handle({
      rawPath: path, rawQueryString: query, headers: { ...(origin ? { origin } : {}), ...headers },
      body: body === undefined ? '' : (typeof body === 'string' ? body : JSON.stringify(body)), isBase64Encoded: false,
      requestContext: { domainName: FN_HOST, http: { method, sourceIp: ip } },
    }, null, open);
    s.buffer = () => Buffer.concat(s.chunks);
    s.text = () => s.buffer().toString('utf8');
    s.json = () => JSON.parse(s.text());
    return s;
  };
  return { app, store, published, logs, call };
}

const details = (timeId, extra = {}) => ({
  timeId, name: 'Lee Park', email: 'lee@example.org', topic: 'Moving our API to Lambda', company: 'Optional Ltd',
  timeZone: 'America/New_York', locale: 'en-US', hp: '', elapsedMs: 41_250, ...extra,
});

test('GET /availability: open times only, no personal data', async () => {
  const { call } = makeApp();
  const r = await call({ path: '/availability', origin: null });
  assert.equal(r.meta.statusCode, 200);
  assert.equal(r.meta.headers['cache-control'], 'no-store');
  const a = r.json();
  assert.equal(a.bookings, true);
  assert.equal(a.ownerTimeZone, 'Europe/London');
  assert.equal(a.meetingMinutes, 30);
  assert.equal(a.horizonDays, 14);
  assert.ok(a.times.length > 20);
  assert.equal(a.times[0], '2027-02-04T10:00Z', 'Wed slots are inside the 12-hour notice; Thu 10:00 is first');
  assert.ok(a.times.every((t) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/.test(t)));
  assert.deepEqual(Object.keys(a).sort(), ['bookings', 'contactUrl', 'horizonDays', 'meetingMinutes', 'ownerName', 'ownerTimeZone', 'times']);
});

test('POST /book: origin rules', async () => {
  const { call } = makeApp();
  const t = (await call({ path: '/availability' })).json().times;
  assert.equal((await call({ method: 'POST', path: '/book', body: details(t[0]), origin: 'https://evil.example' })).meta.statusCode, 403);
  assert.equal((await call({ method: 'POST', path: '/book', body: details(t[0]), origin: null })).meta.statusCode, 403);
  assert.equal((await call({ method: 'POST', path: '/book', body: details(t[0]), origin: SITE })).meta.statusCode, 200, 'the site');
  assert.equal((await call({ method: 'POST', path: '/book', body: details(t[1], { email: 'b@example.org' }), origin: SELF, ip: '203.0.113.9' })).meta.statusCode, 200, 'the shareable page on the function URL');
});

test('POST /book: bots and bad input are refused before anything is written', async () => {
  const { call, store, published } = makeApp();
  const t = (await call({ path: '/availability' })).json().times[0];
  const post = (body) => call({ method: 'POST', path: '/book', body });
  assert.equal((await post(details(t, { hp: 'http://spam.example' }))).json().code, 'rejected');
  assert.equal((await post(details(t, { elapsedMs: 800 }))).json().code, 'rejected');
  assert.equal((await post(details(t, { elapsedMs: undefined }))).json().code, 'rejected');
  const bad = await post(details(t, { email: 'not-an-email' }));
  assert.equal(bad.meta.statusCode, 400);
  assert.deepEqual([bad.json().code, bad.json().field], ['invalid', 'email']);
  assert.equal((await post(details(t, { name: '' }))).json().field, 'name');
  assert.equal((await post(details(t, { topic: 'x'.repeat(301) }))).json().field, 'topic');
  assert.equal((await post(details('tomorrow at 10'))).json().field, 'timeId');
  assert.equal((await call({ method: 'POST', path: '/book', body: '{nope' })).meta.statusCode, 400);
  assert.equal((await call({ method: 'POST', path: '/book', body: 'x'.repeat(5000) })).meta.statusCode, 413);
  assert.equal((await store.query('BOOKING')).length, 0);
  assert.equal(published.length, 0);
});

test('POST /book: books, notifies the owner with both links, and the time disappears', async () => {
  const { call, store, published } = makeApp();
  const t = (await call({ path: '/availability' })).json().times[0];
  const r = await call({ method: 'POST', path: '/book', body: details(t) });
  assert.equal(r.meta.statusCode, 200);
  const { booking } = r.json();
  assert.equal(booking.timeId, t);
  assert.equal(booking.title, 'Call with Sam Rivera');
  assert.match(booking.visitorLabel, /Thu, Feb 4, 5:00\s?AM EST/);
  assert.match(booking.ownerLabel, /10:00\s?AM GMT/);
  assert.match(booking.calendar.ics, /^BEGIN:VCALENDAR/);
  assert.match(booking.calendar.google, /^https:\/\/calendar\.google\.com\//);

  const item = await store.get('BOOKING', t);
  assert.equal(item.source, 'calendar');
  assert.equal(item.conversationId, '');
  assert.match(item.calKey, /^[A-Za-z0-9_-]{22}$/);

  assert.equal(published.length, 1);
  const mail = published[0].Message;
  assert.match(published[0].Subject, /^New meeting: Lee Park/);
  assert.match(mail, /through the booking calendar on your website/);
  assert.ok(mail.includes(`Calendar file (Apple, Outlook, any app): ${SELF}/booking.ics?t=${encodeURIComponent(t)}&k=${item.calKey}`));
  assert.ok(mail.includes(`cancel it on your owner page, then email the visitor: ${SELF}/owner`));
  assert.match(mail, /^\.\/manage\.sh cancel example\.com 2027-02-04T10:00Z$/m);
  assert.ok(!/Conversation:/.test(mail), 'no empty conversation line');

  assert.ok(!(await call({ path: '/availability' })).json().times.includes(t), 'gone for the next visitor');
});

test('POST /book: taken, per-visitor, per-email and daily total limits', async () => {
  const { call } = makeApp({ env: { LIMIT_BOOKINGS_PER_DAY_TOTAL: '3' } });
  const t = (await call({ path: '/availability' })).json().times;
  const post = (time, ip, email) => call({ method: 'POST', path: '/book', ip, body: details(time, { email }) });
  assert.equal((await post(t[0], '10.0.0.1', 'a@example.org')).meta.statusCode, 200);
  const taken = await post(t[0], '10.0.0.2', 'b@example.org');
  assert.deepEqual([taken.meta.statusCode, taken.json().code], [409, 'taken']);
  assert.equal(taken.json().contactUrl, 'https://example.com/#contact');
  const sameEmail = await post(t[5], '10.0.0.3', 'A@example.org');
  assert.deepEqual([sameEmail.meta.statusCode, sameEmail.json().code], [429, 'limit_email']);
  assert.equal((await post(t[6], '10.0.0.4', 'c@example.org')).meta.statusCode, 200);
  assert.equal((await post(t[7], '10.0.0.4', 'd@example.org')).meta.statusCode, 200, 'second booking for this visitor today: total is now 3');
  const total = await post(t[8], '10.0.0.5', 'e@example.org');
  assert.deepEqual([total.meta.statusCode, total.json().code], [429, 'limit_total']);
  const visitor = await post(t[9], '10.0.0.4', 'f@example.org');
  assert.equal(visitor.json().code, 'limit_visitor', 'third for one visitor');
});

test('POST /book: 20 simultaneous attempts on one time make exactly one booking', async () => {
  const { call, store, published } = makeApp({ env: { LIMIT_BOOKINGS_PER_DAY_TOTAL: '50' } });
  const t = (await call({ path: '/availability' })).json().times[3];
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => call({
    method: 'POST', path: '/book', ip: `192.0.2.${i + 1}`, body: details(t, { email: `v${i}@example.org` }),
  })));
  const codes = results.map((r) => r.meta.statusCode);
  assert.equal(codes.filter((c) => c === 200).length, 1);
  assert.equal(codes.filter((c) => c === 409).length, 19);
  assert.equal((await store.query('BOOKING')).length, 1);
  assert.equal(published.length, 1);
});

test('calendar bookings work while the assistant is paused or over budget; owner can switch bookings off', async () => {
  const { call, store, app } = makeApp({ env: { DAILY_BUDGET_USD: '0' } });
  await store.put({ pk: 'CONFIG', sk: 'PAUSED', at: 'now' });
  const t = (await call({ path: '/availability' })).json().times[0];
  assert.equal((await call({ method: 'POST', path: '/book', body: details(t) })).meta.statusCode, 200);

  const s = settingsFromProfile(parseProfile(profileText).settings);
  await app.availability.save({ ...s, bookings: false });
  const off = (await call({ path: '/availability' })).json();
  assert.deepEqual(off, { bookings: false, ownerName: 'Sam Rivera', contactUrl: 'https://example.com/#contact' });
  const r = await call({ method: 'POST', path: '/book', ip: '10.9.9.9', body: details(t, { email: 'z@example.org' }) });
  assert.deepEqual([r.meta.statusCode, r.json().code], [200, 'off']);
});

test('owner-saved hours change what /availability offers within the cache time', async () => {
  let now = NOW;
  const { call, app } = makeApp({ clock: () => now });
  const s = settingsFromProfile(parseProfile(profileText).settings);
  s.weekly = [[], [], [], [], [[540, 600]], [], []]; // only Thursday 09:00-10:00
  assert.deepEqual((await app.availability.save(s)).errors, []);
  const a = (await call({ path: '/availability' })).json();
  assert.deepEqual(a.times, ['2027-02-04T09:00Z', '2027-02-11T09:00Z']);
});

test('GET /booking.ics needs the key from the owner email', async () => {
  const { call, store } = makeApp();
  const t = (await call({ path: '/availability' })).json().times[0];
  await call({ method: 'POST', path: '/book', body: details(t) });
  const { calKey } = await store.get('BOOKING', t);
  const ok = await call({ path: '/booking.ics', query: `t=${encodeURIComponent(t)}&k=${calKey}`, origin: null });
  assert.equal(ok.meta.statusCode, 200);
  assert.match(ok.meta.headers['content-type'], /^text\/calendar/);
  assert.match(ok.text(), /SUMMARY:Call with Lee Park/);
  assert.match(ok.text(), /Email: lee@example\.org/);
  assert.equal((await call({ path: '/booking.ics', query: `t=${encodeURIComponent(t)}&k=${calKey.slice(0, -1)}x` })).meta.statusCode, 404);
  assert.equal((await call({ path: '/booking.ics', query: `t=${encodeURIComponent(t)}` })).meta.statusCode, 404);
  assert.equal((await call({ path: '/booking.ics', query: `t=nope&k=${calKey}` })).meta.statusCode, 404);
});

test('GET /feed/<secret>.ics lists bookings only with the current secret', async () => {
  const { call, store } = makeApp();
  const secret = 'f'.repeat(43);
  assert.equal((await call({ path: `/feed/${secret}.ics` })).meta.statusCode, 404, 'no feed until the owner page creates one');
  await store.put({ pk: 'CONFIG', sk: 'FEED', token: secret });
  const t = (await call({ path: '/availability' })).json().times[0];
  await call({ method: 'POST', path: '/book', body: details(t) });
  const feed = await call({ path: `/feed/${secret}.ics`, origin: null });
  assert.equal(feed.meta.statusCode, 200);
  assert.match(feed.text(), /X-WR-CALNAME:Bookings: example\.com/);
  assert.match(feed.text(), /REFRESH-INTERVAL;VALUE=DURATION:PT1H/);
  assert.match(feed.text(), /DTSTART:20270204T100000Z/);
  assert.equal((await call({ path: `/feed/${'g'.repeat(43)}.ics` })).meta.statusCode, 404);
  assert.equal((await call({ path: '/feed/short.ics' })).meta.statusCode, 404);
});

test('GET /book serves the shareable page with strict headers; widget.js is gzipped when accepted', async () => {
  const { call } = makeApp();
  const page = await call({ path: '/book', origin: null });
  assert.equal(page.meta.statusCode, 200);
  assert.match(page.meta.headers['content-security-policy'], /script-src 'self'/);
  assert.match(page.meta.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.match(page.text(), /data-portfolio-calendar/);
  assert.match(page.text(), /src="\/widget\.js" data-chat="off"/);

  const plain = await call({ path: '/widget.js' });
  const gz = await call({ path: '/widget.js', headers: { 'accept-encoding': 'gzip, deflate, br' } });
  assert.equal(gz.meta.headers['content-encoding'], 'gzip');
  assert.equal(gz.meta.headers.vary, 'accept-encoding');
  assert.equal(gunzipSync(gz.buffer()).toString('utf8'), plain.text());
  assert.ok(gz.buffer().length < plain.buffer().length / 2);
});

// ---- meeting links (Jitsi room per booking, fixed link, none) ----

test('meeting_link: jitsi gives every booking its own hard-to-guess Jitsi room, in the card, email and calendar files', async () => {
  const { call, store, published } = makeApp(); // examples/profile.md has meeting_link: jitsi
  const t = (await call({ path: '/availability' })).json().times;
  const a = (await call({ method: 'POST', path: '/book', body: details(t[0]) })).json().booking;
  const b = (await call({ method: 'POST', path: '/book', ip: '10.1.1.1', body: details(t[5], { email: 'b@example.org' }) })).json().booking;
  assert.match(a.meetingLink, /^https:\/\/meet\.jit\.si\/SamRivera-[a-z0-9]{12}$/);
  assert.notEqual(a.meetingLink, b.meetingLink, 'a new room per booking');
  assert.ok(a.calendar.ics.includes(`LOCATION:${a.meetingLink}`.slice(0, 70)));
  assert.match(decodeURIComponent(a.calendar.google), /meet\.jit\.si\/SamRivera-/);
  const item = await store.get('BOOKING', t[0]);
  assert.equal(item.meetingLink, a.meetingLink, 'stored with the booking');
  const mail = published[0].Message;
  assert.ok(mail.includes(`Meeting link: ${a.meetingLink}`));
  assert.match(mail, /sign in with Google, GitHub or Facebook to start it; the visitor needs no account/);
});

test('meeting link from the owner page: a fixed link, or none; older saved settings keep the profile choice', async () => {
  const { call, app, store, published } = makeApp();
  const s = settingsFromProfile(parseProfile(profileText).settings);
  assert.deepEqual(s.meeting, { type: 'jitsi', url: '' });
  assert.deepEqual((await app.availability.save({ ...s, meeting: { type: 'link', url: 'http://zoom.example/x' } })).errors, ['Meeting link: enter a full address that starts with https://.']);
  assert.deepEqual((await app.availability.save({ ...s, meeting: { type: 'video' } })).errors, ['Meeting link: choose one of the options.']);
  await app.availability.save({ ...s, meeting: { type: 'link', url: 'https://zoom.example/j/123' } });
  const t = (await call({ path: '/availability' })).json().times;
  const fixed = (await call({ method: 'POST', path: '/book', body: details(t[0]) })).json().booking;
  assert.equal(fixed.meetingLink, 'https://zoom.example/j/123');
  await app.availability.save({ ...s, meeting: { type: 'none', url: '' } });
  const none = (await call({ method: 'POST', path: '/book', ip: '10.2.2.2', body: details(t[5], { email: 'n@example.org' }) })).json().booking;
  assert.equal(none.meetingLink, '');
  assert.match(published.at(-1).Message, /Meeting link: none set; send one when you reply/);
  // Settings saved before the meeting option existed fall back to the profile's choice.
  const { meeting, ...old } = s;
  await store.put({ pk: 'CONFIG', sk: 'AVAILABILITY', settings: JSON.stringify(old), savedAt: 'x' });
  app.availability.invalidate();
  assert.deepEqual((await app.availability.current()).meeting, { type: 'jitsi', url: '' });
});
