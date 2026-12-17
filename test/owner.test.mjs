import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/index.mjs';
import { loadConfig } from '../src/config.mjs';
import { createMemoryStore } from '../src/store.mjs';
import { createMockConverse } from './helpers/mock-bedrock.mjs';
import { settingsFromProfile } from '../src/availability.mjs';
import { parseProfile } from '../src/profile.mjs';
import { linkItem } from '../src/owner.mjs';
import { ownerIcon } from '../src/index.mjs';

const profileText = readFileSync(new URL('../examples/profile.md', import.meta.url), 'utf8');
const widgetSource = readFileSync(new URL('../widget/widget.js', import.meta.url), 'utf8');
const pages = {
  book: readFileSync(new URL('../pages/book.html', import.meta.url), 'utf8'),
  owner: readFileSync(new URL('../pages/owner.html', import.meta.url), 'utf8'),
  ownerJs: readFileSync(new URL('../pages/owner.js', import.meta.url), 'utf8'),
};
const START = Date.UTC(2027, 1, 3, 9, 0);
const SITE = 'https://example.com';
const FN_HOST = 'abc123.lambda-url.us-east-1.on.aws';
const SELF = `https://${FN_HOST}`;

function makeApp({ profile = profileText } = {}) {
  let now = START;
  const clock = () => now;
  const store = createMemoryStore({ clock });
  const published = [];
  const logs = [];
  const app = createApp({
    config: { ...loadConfig({ ALLOWED_ORIGINS: SITE, STACK_UUID: 'test-stack' }), topicArn: 'arn:aws:sns:us-east-1:000000000000:t' },
    profileText: profile, widgetSource, pages, store, converseStream: createMockConverse([{ text: 'Hello.' }]),
    publish: async (input) => { published.push(input); }, clock,
    log: { log: (l) => logs.push(l), warn: (l) => logs.push(l), error: (l) => logs.push(l) },
  });
  const call = async ({ method = 'POST', path, body, origin = SELF, auth, ip = '198.51.100.7' } = {}) => {
    const s = { meta: null, chunks: [] };
    const open = (_rs, meta) => { s.meta = meta; return { write: (c) => { s.chunks.push(String(c)); return true; }, end: (cb) => cb?.() }; };
    await app.handle({
      rawPath: path, rawQueryString: '', headers: { ...(origin ? { origin } : {}), ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
      body: body === undefined ? '' : JSON.stringify(body), isBase64Encoded: false,
      requestContext: { domainName: FN_HOST, http: { method, sourceIp: ip } },
    }, null, open);
    s.text = () => s.chunks.join('');
    s.json = () => JSON.parse(s.text());
    return s;
  };
  const api = (action, body = {}, auth, extra = {}) => call({ path: `/owner/api/${action}`, body, auth, ...extra });
  const tokenFromEmail = (i = published.length - 1) => /\/owner#k=([A-Za-z0-9_-]{43})$/m.exec(published[i].Message)[1];
  const signIn = async () => {
    await api('link');
    const r = await api('session', { token: tokenFromEmail() });
    return r.json().session;
  };
  return { app, store, published, logs, call, api, tokenFromEmail, signIn, tick: (ms) => { now += ms; }, now: () => now };
}

const ACTIONS = ['state', 'preview', 'settings', 'reset', 'cancel', 'feed/replace', 'pause', 'signout', 'calendar/add', 'calendar/refresh', 'calendar/remove'];

test('owner API: only from the function\'s own pages, and nothing without a session', async () => {
  const { api } = makeApp();
  assert.equal((await api('state', {}, undefined, { origin: SITE })).meta.statusCode, 403, 'the public site can\'t call it');
  assert.equal((await api('link', {}, undefined, { origin: null })).meta.statusCode, 403);
  for (const action of ACTIONS) {
    const r = await api(action, { timeId: '2027-02-04T10:00Z', paused: true, settings: {} });
    assert.equal(r.meta.statusCode, 401, action);
    assert.deepEqual(r.json(), { error: 'signed_out' }, action);
  }
  const bad = await api('state', {}, 'x'.repeat(43));
  assert.equal(bad.meta.statusCode, 401, 'made-up session');
  assert.equal((await api('nope', {}, 'x'.repeat(43))).meta.statusCode, 404);
  assert.equal((await api('__proto__', {}, 'x'.repeat(43))).meta.statusCode, 404);
});

test('sign-in link: emailed to the topic only, stored as a hash, same answer when limited', async () => {
  const { api, published, store, tokenFromEmail } = makeApp();
  const r = await api('link');
  assert.deepEqual([r.meta.statusCode, r.json()], [202, { sent: true }]);
  assert.equal(published.length, 1);
  assert.equal(published[0].TopicArn, 'arn:aws:sns:us-east-1:000000000000:t');
  assert.match(published[0].Subject, /^Sign-in link for your website assistant \(example\.com\)$/);
  assert.ok(published[0].Message.includes(`${SELF}/owner#k=`));
  const t = tokenFromEmail();
  const items = [...store.items.values()].filter((i) => i.pk === 'OWNER');
  assert.equal(items.length, 1);
  assert.ok(!JSON.stringify(items).includes(t), 'the raw token is never stored');
  for (let i = 0; i < 4; i++) assert.deepEqual((await api('link')).json(), { sent: true });
  assert.equal(published.length, 3, 'at most 3 an hour');
});

test('sign-in link works once, expires after 15 minutes, and rejects tampering', async () => {
  const { api, tokenFromEmail, tick } = makeApp();
  await api('link');
  const t = tokenFromEmail();
  const [a, b] = await Promise.all([api('session', { token: t }), api('session', { token: t })]);
  assert.deepEqual([a.meta.statusCode, b.meta.statusCode].sort(), [200, 401], 'two simultaneous uses: one wins');
  const ok = a.meta.statusCode === 200 ? a : b;
  assert.match(ok.json().session, /^[A-Za-z0-9_-]{43}$/);
  assert.equal((await api('session', { token: t })).json().error, 'link_invalid', 'used');

  await api('link');
  const t2 = tokenFromEmail();
  assert.equal((await api('session', { token: `${t2.slice(0, -1)}${t2.endsWith('A') ? 'B' : 'A'}` })).json().error, 'link_invalid', 'tampered');
  assert.equal((await api('session', { token: 'short' })).json().error, 'link_invalid');
  assert.equal((await api('session', { token: { $ne: null } })).json().error, 'link_invalid');
  tick(15 * 60_000 + 1000);
  assert.equal((await api('session', { token: t2 })).json().error, 'link_invalid', 'expired');
});

test('sessions last 12 hours; sign out and sign out everywhere end them', async () => {
  const { api, signIn, tick, store } = makeApp();
  const s1 = await signIn();
  assert.equal((await api('state', {}, s1)).meta.statusCode, 200);
  tick(12 * 3_600_000 + 1000);
  assert.equal((await api('state', {}, s1)).meta.statusCode, 401, 'expired');

  const s2 = await signIn();
  await api('signout', {}, s2);
  assert.equal((await api('state', {}, s2)).meta.statusCode, 401);

  const s3 = await signIn();
  // A second device, signed in with a link made from the command line (manage.sh owner-link).
  await store.put(linkItem('c'.repeat(43), Date.UTC(2027, 1, 3, 21, 0)));
  const s4 = (await api('session', { token: 'c'.repeat(43) })).json().session;
  assert.equal((await api('state', {}, s4)).meta.statusCode, 200, 'a CLI link works like an emailed one');
  await api('signout', { everywhere: true }, s3);
  assert.equal((await api('state', {}, s3)).meta.statusCode, 401);
  assert.equal((await api('state', {}, s4)).meta.statusCode, 401);
});

test('state, preview, save, outside-hours warnings and reset', async () => {
  const { api, signIn, call } = makeApp();
  const t = (await call({ method: 'GET', path: '/availability', origin: null })).json().times;
  await call({ path: '/book', origin: SITE, body: { timeId: t[0], name: 'Lee Park', email: 'lee@example.org', topic: 'API move', hp: '', elapsedMs: 9000 } });
  const s = await signIn();
  const state = (await api('state', {}, s)).json();
  assert.equal(state.ownerName, 'Sam Rivera');
  assert.equal(state.source, 'profile');
  assert.equal(state.settings.timeZone, 'Europe/London');
  assert.deepEqual(state.bookings.map((b) => [b.timeId, b.name, b.email, b.source, b.outsideHours]), [[t[0], 'Lee Park', 'lee@example.org', 'calendar', false]]);
  assert.match(state.feedUrl, new RegExp(`^${SELF}/feed/[A-Za-z0-9_-]{43}\\.ics$`));
  assert.equal(state.bookUrl, `${SELF}/book`);
  assert.equal(state.paused, false);
  assert.deepEqual(Object.keys(state.spend).sort(), ['dailyCeilingUsd', 'dayUsd', 'monthUsd', 'monthlyCeilingUsd']);

  const next = structuredClone(state.settings);
  next.weekly[4] = [[780, 900]]; // Thursday afternoons only: the 10:00 booking is now outside hours
  const preview = (await api('preview', { settings: next }, s)).json();
  assert.ok(preview.times.length > 0);
  assert.ok(preview.times.every((x) => x <= '2027-02-10T09:00Z'), 'next 7 days only');
  assert.ok(preview.times.filter((x) => x.startsWith('2027-02-04')).every((x) => x >= '2027-02-04T13:00Z'));
  const badPreview = (await api('preview', { settings: { ...next, timeZone: 'nope' } }, s)).json();
  assert.deepEqual(badPreview.times, []);
  assert.ok(badPreview.errors.length);

  const bad = await api('settings', { settings: { ...next, meetingMinutes: 7 } }, s);
  assert.equal(bad.meta.statusCode, 400);
  assert.match(bad.json().errors.join(' '), /meetingMinutes/);
  const saved = await api('settings', { settings: next }, s);
  assert.equal(saved.meta.statusCode, 200);
  assert.deepEqual(saved.json().outsideHours, [t[0]], 'the booking stays and is flagged');
  const after = (await api('state', {}, s)).json();
  assert.equal(after.source, 'page');
  assert.equal(after.bookings[0].outsideHours, true);
  const avail = (await call({ method: 'GET', path: '/availability', origin: null })).json().times;
  assert.ok(avail.filter((x) => x.startsWith('2027-02-04')).every((x) => x >= '2027-02-04T13:00Z'), 'visitors see the new hours');

  const reset = (await api('reset', {}, s)).json();
  assert.equal(reset.source, 'profile');
  assert.deepEqual(reset.settings, settingsFromProfile(parseProfile(profileText).settings));
});

test('cancel frees the time and prepares an email; feed link replacement; pause', async () => {
  const { api, signIn, call, store } = makeApp();
  const t = (await call({ method: 'GET', path: '/availability', origin: null })).json().times;
  await call({ path: '/book', origin: SITE, body: { timeId: t[0], name: 'Lee Park', email: 'lee+x@example.org', topic: 'API move', timeZone: 'America/New_York', hp: '', elapsedMs: 9000 } });
  const s = await signIn();
  const c = await api('cancel', { timeId: t[0] }, s);
  assert.equal(c.meta.statusCode, 200);
  const mailto = c.json().mailto;
  assert.match(mailto, /^mailto:lee%2Bx%40example\.org\?subject=/);
  const bodyText = decodeURIComponent(mailto.split('&body=')[1]);
  assert.match(bodyText, /^Hi Lee Park,/);
  assert.ok(bodyText.includes(`${SELF}/book`));
  assert.match(decodeURIComponent(mailto.split('subject=')[1].split('&')[0]), /Our call on Thu 4 Feb, 05:00 GMT-5/);
  assert.equal(await store.get('BOOKING', t[0]), null);
  assert.ok((await call({ method: 'GET', path: '/availability', origin: null })).json().times.includes(t[0]), 'offered again');
  assert.equal((await api('cancel', { timeId: t[0] }, s)).meta.statusCode, 404);
  assert.equal((await api('cancel', { timeId: 'nope' }, s)).meta.statusCode, 400);

  const oldFeed = (await api('state', {}, s)).json().feedUrl;
  const oldPath = new URL(oldFeed).pathname;
  assert.equal((await call({ method: 'GET', path: oldPath, origin: null })).meta.statusCode, 200);
  const newFeed = (await api('feed/replace', {}, s)).json().feedUrl;
  assert.notEqual(newFeed, oldFeed);
  assert.equal((await call({ method: 'GET', path: oldPath, origin: null })).meta.statusCode, 404, 'old link stops at once');
  assert.equal((await call({ method: 'GET', path: new URL(newFeed).pathname, origin: null })).meta.statusCode, 200);

  assert.deepEqual((await api('pause', { paused: true }, s)).json(), { paused: true });
  assert.ok(await store.get('CONFIG', 'PAUSED'));
  assert.equal((await api('state', {}, s)).json().paused, true);
  await api('pause', { paused: false }, s);
  assert.equal(await store.get('CONFIG', 'PAUSED'), null);
});

test('owner logs hold no tokens, sessions or emails; pages have strict headers', async () => {
  const { api, signIn, logs, tokenFromEmail, call } = makeApp();
  const s = await signIn();
  const t = tokenFromEmail();
  await api('state', {}, s);
  const all = logs.join('\n');
  assert.ok(!all.includes(t) && !all.includes(s));
  assert.match(all, /"event":"owner","action":"state","outcome":"ok"/);
  for (const path of ['/owner', '/owner.js']) {
    const r = await call({ method: 'GET', path, origin: null });
    assert.equal(r.meta.statusCode, 200, path);
    assert.match(r.meta.headers['content-security-policy'], /script-src 'self'/);
    assert.equal(r.meta.headers['cache-control'], 'no-store');
  }
  assert.match((await call({ method: 'GET', path: '/owner', origin: null })).text(), /<script src="\/owner\.js" defer><\/script>/);
});

test('a cancelled booking stops counting toward the daily limits (one visitor, two bookings, one cancelled)', async () => {
  const { api, signIn, call } = makeApp();
  const t = (await call({ method: 'GET', path: '/availability', origin: null })).json().times;
  const book = (time, email) => call({ path: '/book', origin: SITE, body: { timeId: time, name: 'Lee Park', email, topic: 'API move', timeZone: 'Asia/Karachi', hp: '', elapsedMs: 9000 } });
  assert.equal((await book(t[0], 'one@example.org')).meta.statusCode, 200);
  assert.equal((await book(t[1], 'two@example.org')).meta.statusCode, 200);
  const third = await book(t[2], 'three@example.org');
  assert.deepEqual([third.meta.statusCode, third.json().code, third.json().limit], [429, 'limit_visitor', 2], 'limit reached, and the answer says what it is');
  const s = await signIn();
  assert.equal((await api('cancel', { timeId: t[1] }, s)).meta.statusCode, 200);
  assert.equal((await book(t[2], 'three@example.org')).meta.statusCode, 200, 'the cancelled booking gave its place back');
  assert.equal((await book(t[3], 'two@example.org')).json().code, 'limit_visitor', 'still two live bookings for this visitor');
  // the same email can book again after its booking is cancelled
  assert.equal((await api('cancel', { timeId: t[0] }, s)).meta.statusCode, 200);
  assert.equal((await book(t[4], 'one@example.org')).meta.statusCode, 200);
});

test('booking_page in profile.md: the owner page and the cancellation draft share the owner\'s own booking page', async () => {
  const profile = profileText.replace('contact: https://example.com/#contact\n', 'contact: https://example.com/#contact\nbooking_page: https://example.com/book/\n');
  const { api, signIn, call } = makeApp({ profile });
  const s = await signIn();
  assert.equal((await api('state', {}, s)).json().bookUrl, 'https://example.com/book/');
  const t = (await call({ method: 'GET', path: '/availability', origin: null })).json().times;
  await call({ path: '/book', origin: SITE, body: { timeId: t[0], name: 'Lee Park', email: 'lee@example.org', topic: 'API move', timeZone: 'UTC', hp: '', elapsedMs: 9000 } });
  const body = decodeURIComponent((await api('cancel', { timeId: t[0] }, s)).json().mailto.split('&body=')[1]);
  assert.ok(body.includes('pick another time here: https://example.com/book/'), body);
  assert.ok(!body.includes(SELF), 'no function address in the email');
  const bad = parseProfile(profileText.replace('contact:', 'booking_page: example.com/book\ncontact:'));
  assert.ok(bad.errors.some((e) => /^booking_page must be a full web address/.test(e)), bad.errors.join('; '));
});

test('owner page tab icon: the owner\'s initial on the accent color, inline, and safe for any name', async () => {
  const { call } = makeApp();
  const html = (await call({ method: 'GET', path: '/owner', origin: null })).text();
  const href = /<link rel="icon" type="image\/svg\+xml" href="(data:image\/svg\+xml,[^"]+)">/.exec(html);
  assert.ok(href, 'icon link present');
  const svg = decodeURIComponent(href[1].slice('data:image/svg+xml,'.length));
  assert.match(svg, /fill="#2563eb"/);
  assert.match(svg, />S<\/text>/, 'Sam Rivera -> S');
  assert.ok(!html.includes('__OWNER_ICON__'));
  const odd = decodeURIComponent(ownerIcon('<script>', 'not a color').split(',')[1]);
  assert.match(odd, />&lt;<\/text>/, 'markup in the name is escaped');
  assert.match(odd, /fill="#2563eb"/, 'a bad accent falls back');
  assert.ok(!/"/.test(ownerIcon('A "quoted" name', '#9d3fe0').split(',')[1]), 'no raw quote can end the href');
  assert.match(decodeURIComponent(ownerIcon('élodie', '#9d3fe0')), />É<\/text>/);
});
