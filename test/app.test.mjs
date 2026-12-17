import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/index.mjs';
import { createToolbox } from '../src/tools.mjs';
import { loadConfig } from '../src/config.mjs';
import { createMemoryStore } from '../src/store.mjs';
import { parseProfile } from '../src/profile.mjs';
import { createMockConverse } from './helpers/mock-bedrock.mjs';

const profileText = readFileSync(new URL('../examples/profile.md', import.meta.url), 'utf8');
const widgetSource = readFileSync(new URL('../widget/widget.js', import.meta.url), 'utf8');
const NOW = Date.UTC(2026, 11, 17, 9, 0); // Thu 17 Dec 2026 09:00 UTC
const ORIGIN = 'https://example.com';
const quiet = { log() {}, warn() {}, error() {} };

function fakeStream() {
  const s = { meta: null, chunks: [], ended: false };
  const open = (_rs, meta) => {
    s.meta = meta;
    return { write: (c) => { s.chunks.push(String(c)); return true; }, end: (cb) => { s.ended = true; cb?.(); } };
  };
  s.events = () => s.chunks.join('').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { s, open };
}

function makeApp({ script, env = {}, profile = profileText, clock = () => NOW } = {}) {
  const store = createMemoryStore({ clock });
  const published = [];
  const logs = [];
  const converse = createMockConverse(script || [{ text: 'Hello.' }]);
  const app = createApp({
    config: { ...loadConfig({ ALLOWED_ORIGINS: `${ORIGIN},https://www.example.com`, STACK_UUID: 'test-stack', ...env }), topicArn: 'arn:aws:sns:us-east-1:000000000000:t' },
    profileText: profile, widgetSource, store, converseStream: converse,
    publish: async (input) => { published.push(input); }, clock,
    log: { log: (l) => logs.push(l), warn: (l) => logs.push(l), error: (l) => logs.push(l) },
  });
  const call = async ({ method = 'POST', path = '/chat', body, origin = ORIGIN, ip = '198.51.100.7', raw } = {}) => {
    const { s, open } = fakeStream();
    await app.handle({
      rawPath: path, headers: origin ? { Origin: origin } : {}, body: raw ?? (body ? JSON.stringify(body) : ''), isBase64Encoded: false,
      requestContext: { http: { method, sourceIp: ip } },
    }, null, open);
    return s;
  };
  return { app, store, published, logs, converse, call };
}

const conv = '3f1c3d1e-8b0a-4c43-9a51-2d3b9f0f6a77';
const msg = (message, extra = {}) => ({ conversationId: conv, message, timeZone: 'America/New_York', locale: 'en-US', ...extra });

test('GET /widget.js injects public settings safely; GET /health', async () => {
  const evil = profileText.replace(/greeting: .*/, 'greeting: Hi </script><script>alert(1)</script>');
  const { call } = makeApp({ profile: evil });
  const js = await call({ method: 'GET', path: '/widget.js' });
  assert.equal(js.meta.statusCode, 200);
  assert.match(js.meta.headers['content-type'], /javascript/);
  const body = js.chunks.join('');
  assert.ok(!body.includes('</script>'), 'no raw closing script tag');
  assert.match(body, /"ownerName":"Sam Rivera"/);
  assert.ok(!body.includes('sam@example.com'), 'no owner email in public config');
  const health = await call({ method: 'GET', path: '/health' });
  assert.deepEqual(JSON.parse(health.chunks.join('')), { ok: true, model: 'global.amazon.nova-2-lite-v1:0' });
  assert.equal((await call({ method: 'GET', path: '/nope' })).meta.statusCode, 404);
});

test('POST /chat rejects bad requests before spending anything', async () => {
  const { call, converse } = makeApp();
  assert.equal((await call({ body: msg('hi'), origin: 'https://evil.example' })).meta.statusCode, 403);
  assert.equal((await call({ body: msg('hi'), origin: null })).meta.statusCode, 403);
  assert.equal((await call({ raw: '{nope' })).meta.statusCode, 400);
  assert.equal((await call({ raw: 'x'.repeat(9000) })).meta.statusCode, 413);
  assert.equal((await call({ body: { ...msg('hi'), conversationId: 'abc' } })).meta.statusCode, 400);
  assert.equal((await call({ body: msg('x'.repeat(1001)) })).meta.statusCode, 400);
  assert.equal((await call({ body: msg('   ') })).meta.statusCode, 400);
  assert.equal(converse.calls.length, 0);
});

test('POST /chat streams an answer, saves the conversation with expiry, logs no personal data', async () => {
  const { call, store, logs, converse } = makeApp({ script: [{ text: ['Sam is ', 'a cloud developer.'] }] });
  const r = await call({ body: msg('Who is Sam? My email is jane@example.org') });
  assert.equal(r.meta.statusCode, 200);
  assert.match(r.meta.headers['content-type'], /ndjson/);
  const ev = r.events();
  assert.equal(ev[0].type, 'start');
  assert.equal(ev.at(-1).type, 'done');
  assert.equal(ev.filter((e) => e.type === 'text').map((e) => e.delta).join(''), 'Sam is a cloud developer.');
  const saved = await store.get(`CONV#${conv}`, 'META');
  assert.equal(saved.visitorTurns, 1);
  assert.equal(saved.expiresAt, Math.floor(NOW / 1000) + 7 * 86400);
  assert.equal(JSON.parse(saved.messages).length, 2);
  const dump = JSON.stringify([...store.items.values()]);
  assert.ok(!dump.includes('198.51.100.7'), 'IP never stored');
  const logText = logs.join('\n');
  assert.ok(!logText.includes('jane@example.org') && !logText.includes('Who is Sam'), 'no message text in logs');
  assert.match(logText, /"outcome":"ok"/);
  // system prompt: static part first, cache point, then context with today's date
  const sys = converse.calls[0].system;
  assert.ok(sys[1].cachePoint);
  assert.match(sys[0].text, /<profile>[\s\S]*Parcel Pulse[\s\S]*<\/profile>/);
  assert.match(sys[2].text, /Thursday, December 17, 2026/);
  assert.match(sys[2].text, /America\/New_York/);
});

test('rate limit per visitor, then a different visitor still works', async () => {
  const { call } = makeApp({ script: () => ({ text: 'ok' }), env: { LIMIT_MESSAGES_PER_HOUR: '2' } });
  assert.equal((await call({ body: msg('1') })).events()[1].type, 'text');
  assert.equal((await call({ body: msg('2') })).events()[1].type, 'text');
  const third = (await call({ body: msg('3') })).events();
  assert.equal(third[1].type, 'notice');
  assert.equal(third[1].code, 'rate_limited');
  assert.equal(third[1].contactUrl, 'https://example.com/#contact');
  assert.equal((await call({ body: msg('4'), ip: '198.51.100.8' })).events()[1].type, 'text');
});

test('paused flag stops answers without a model call', async () => {
  const { call, store, converse } = makeApp();
  await store.put({ pk: 'CONFIG', sk: 'PAUSED' });
  const ev = (await call({ body: msg('hi') })).events();
  assert.equal(ev[1].code, 'paused');
  assert.equal(converse.calls.length, 0);
});

test('spending ceiling: fallback notice and exactly one owner email per period', async () => {
  const { call, published, converse } = makeApp({ env: { DAILY_BUDGET_USD: '0.00001' } });
  for (const ip of ['1.1.1.1', '2.2.2.2', '3.3.3.3']) {
    const ev = (await call({ body: msg('hi'), ip })).events();
    assert.equal(ev[1].code, 'budget');
  }
  assert.equal(converse.calls.length, 0);
  assert.equal(published.length, 1);
  assert.match(published[0].Subject, /spending ceiling/);
  assert.match(published[0].Message, /^\.\/manage\.sh logs example\.com$/m);
  assert.match(published[0].Message, /^DAILY_BUDGET_USD=2 MONTHLY_BUDGET_USD=10 \.\/deploy\.sh example\.com$/m);
});

test('conversation length limit', async () => {
  const { call } = makeApp({ script: () => ({ text: 'ok' }), env: { LIMIT_TURNS_PER_CONVERSATION: '2' } });
  await call({ body: msg('1') });
  await call({ body: msg('2') });
  assert.equal((await call({ body: msg('3') })).events()[1].code, 'conversation_full');
});

test('model throttling shows busy, not an internal error', async () => {
  const { call, logs } = makeApp({ script: [{ error: 'ThrottlingException' }] });
  const ev = (await call({ body: msg('hi') })).events();
  assert.equal(ev[1].type, 'error');
  assert.equal(ev[1].code, 'busy');
  assert.match(logs.join(''), /"outcome":"busy"/);
});

test('full booking flow through the handler: the model proposes, only the visitor click books', async () => {
  let offered;
  const script = (req, i) => {
    const last = req.messages.at(-1);
    if (i === 0) return { text: 'Let me check.', toolUses: [{ name: 'find_open_times', input: {} }] };
    if (i === 1) { offered = last.content[0].toolResult.content[0].json.times; return { text: 'Here are some times.' }; }
    if (i === 2) {
      assert.match(last.content[0].text, /\[Selected time_id: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z\]/);
      return { text: 'What is your name, email and topic?' };
    }
    if (i === 3) return { toolUses: [{ name: 'book_meeting', input: { time_id: offered[0].time_id, name: 'Jane Doe', email: 'jane@example.org', topic: 'Cloud migration' } }] };
    if (i === 4) { assert.equal(last.content[0].toolResult.content[0].json.status, 'NOT_BOOKED_YET'); return { text: 'Please check the card and click Confirm booking.' }; }
    throw new Error(`unexpected model call ${i}`);
  };
  const { call, store, published, converse } = makeApp({ script });
  const t1 = (await call({ body: msg('Can we book a call?') })).events();
  const times = t1.find((e) => e.type === 'times').times;
  assert.equal(times[0].id, '2026-12-18T10:00Z');
  assert.match(times[0].label, /Fri, Dec 18, 5:00\sAM/);
  await call({ body: msg('Fri 5:00 AM works for me.', { selectedTimeId: times[0].id }) });
  const t3 = (await call({ body: msg('Jane Doe, jane@example.org, cloud migration') })).events();
  const card = t3.find((e) => e.type === 'confirm').confirm;
  assert.equal(card.kind, 'booking');
  assert.ok(card.lines.some((l) => l.includes('jane@example.org')));
  assert.ok(!t3.some((e) => e.type === 'booking'));
  assert.equal(await store.get('BOOKING', '2026-12-18T10:00Z'), null, 'nothing booked by the model');
  assert.equal(published.length, 0);

  // a made-up confirmation ID does nothing
  const fake = (await call({ body: msg('Confirmed.', { confirm: 'deadbeef' }) })).events();
  assert.match(fake.find((e) => e.type === 'text').delta, /no longer valid/);
  assert.equal(await store.get('BOOKING', '2026-12-18T10:00Z'), null);

  const calls = converse.calls.length;
  const t4 = (await call({ body: msg('Confirmed.', { confirm: card.id }) })).events();
  assert.equal(converse.calls.length, calls, 'confirming makes no model call');
  const booking = t4.find((e) => e.type === 'booking').booking;
  assert.equal(booking.timeId, '2026-12-18T10:00Z');
  assert.match(booking.ownerLabel, /10:00\sAM GMT/);
  assert.match(booking.calendar.ics, /DTSTART:20261218T100000Z/);
  assert.equal(new URL(booking.calendar.google).hostname, 'calendar.google.com');
  assert.equal((await store.get('BOOKING', '2026-12-18T10:00Z')).email, 'jane@example.org');
  assert.equal(published.length, 1);
  assert.match(published[0].Subject, /^New meeting: Jane Doe/);
  const mail = published[0].Message;
  assert.match(mail, /^\.\/manage\.sh cancel example\.com 2026-12-18T10:00Z$/m, 'cancel command includes the domain');
  assert.ok(!/^[A-Za-z ()]+:\s{2,}\S/m.test(mail), 'no space-padded columns');
  assert.match(mail, /^Reply to jane@example\.org[^\n]*by email\.$/m, 'paragraph on one line');
  // the same card can't be used twice
  const again = (await call({ body: msg('Confirmed.', { confirm: card.id }) })).events();
  assert.match(again.find((e) => e.type === 'text').delta, /no longer valid/);
  assert.equal(published.length, 1);
});

// ---- tools in isolation ----

function toolbox({ convId = 'c1aaaaaa', store = createMemoryStore({ clock: () => NOW }), visitorIp = 'k1', limits = {}, published = [], clock = () => NOW } = {}) {
  const { settings } = parseProfile(profileText);
  const events = [];
  const conv = { id: convId, offeredTimes: new Set(), booked: null, pending: null };
  const tb = createToolbox({
    settings, store, conv, emit: (e) => events.push(e), clock, log: quiet, stackUuid: 's',
    notifier: { send: async (subject, body) => published.push({ subject, body }) },
    limits: { bookingsPerDay: 2, bookingsPerEmailPerDay: 1, ownerMessagesPerDay: 3, ...limits },
    retention: { bookingDaysAfter: 30, ownerMessageDays: 90 },
    visitor: { timeZone: 'Europe/Berlin', timeZoneValid: true, locale: 'en-GB', key: visitorIp },
  });
  return { tb, events, conv, store, published };
}
const pendingId = (events) => events.filter((e) => e.type === 'confirm').at(-1).confirm.id;

test('tools: proposals need an offered time and valid details, and never book by themselves', async () => {
  const { tb, conv, store, events, published } = toolbox();
  const r0 = await tb.execute('book_meeting', { time_id: '2026-12-18T10:00Z', name: 'Jane', email: 'jane@example.org', topic: 'x' });
  assert.match(r0.error, /not offered/);
  const found = await tb.execute('find_open_times', {});
  assert.equal(found.times.length, 6);
  assert.ok(conv.offeredTimes.has(found.times[0].time_id));
  assert.match((await tb.execute('book_meeting', { time_id: found.times[0].time_id, name: 'Jane', email: 'not-an-email', topic: 'x' })).error, /email/);
  assert.ok((await tb.execute('book_meeting', { time_id: found.times[0].time_id, name: 'Jane', email: 'jane@example.org\r\nBcc: x@y.com', topic: 'x' })).error);
  assert.match((await tb.execute('delete_everything', {})).error, /Unknown tool/);
  const proposal = await tb.execute('book_meeting', { time_id: found.times[0].time_id, name: 'Jane', email: 'jane@example.org', topic: 'x' });
  assert.equal(proposal.status, 'NOT_BOOKED_YET');
  assert.equal((await store.query('BOOKING')).length, 0);
  assert.equal(published.length, 0);
  assert.ok(events.some((e) => e.type === 'confirm'));
  const done = await tb.confirmPending(pendingId(events));
  assert.equal(done.ok, true);
  assert.equal((await store.query('BOOKING')).length, 1);
  assert.equal(published.length, 1);
});

test('tools: a confirmation older than 30 minutes is refused', async () => {
  let now = NOW;
  const t = toolbox({ clock: () => now });
  const found = await t.tb.execute('find_open_times', {});
  await t.tb.execute('book_meeting', { time_id: found.times[0].time_id, name: 'Jane', email: 'jane@example.org', topic: 'x' });
  now += 31 * 60_000;
  assert.equal((await t.tb.confirmPending(pendingId(t.events))).ok, false);
});

test('tools: no double booking across conversations, even when both click at the same moment', async () => {
  const store = createMemoryStore({ clock: () => NOW });
  const a = toolbox({ convId: 'aaaaaaaa', store, visitorIp: 'ka' });
  const b = toolbox({ convId: 'bbbbbbbb', store, visitorIp: 'kb' });
  const [fa, fb] = await Promise.all([a.tb.execute('find_open_times', {}), b.tb.execute('find_open_times', {})]);
  assert.equal(fa.times[0].time_id, fb.times[0].time_id);
  const id = fa.times[0].time_id;
  await a.tb.execute('book_meeting', { time_id: id, name: 'A', email: 'a@example.org', topic: 't' });
  await b.tb.execute('book_meeting', { time_id: id, name: 'B', email: 'b@example.org', topic: 't' });
  const [ra, rb] = await Promise.all([a.tb.confirmPending(pendingId(a.events)), b.tb.confirmPending(pendingId(b.events))]);
  assert.equal([ra, rb].filter((r) => r.ok).length, 1);
  const loser = ra.ok ? b : a;
  assert.match((ra.ok ? rb : ra).text, /taken|booked that time/);
  const fresh = loser.events.filter((e) => e.type === 'times').at(-1).times;
  assert.ok(fresh.length > 0 && !fresh.some((t) => t.id === id), 'loser is offered other times');
  assert.equal((await store.query('BOOKING')).length, 1);
});

test('tools: per-email booking limit; owner messages need the click too', async () => {
  const store = createMemoryStore({ clock: () => NOW });
  const one = toolbox({ convId: 'cccccccc', store, visitorIp: 'k1' });
  const two = toolbox({ convId: 'dddddddd', store, visitorIp: 'k2' });
  const f1 = await one.tb.execute('find_open_times', {});
  await one.tb.execute('book_meeting', { time_id: f1.times[0].time_id, name: 'A', email: 'same@example.org', topic: 't' });
  assert.equal((await one.tb.confirmPending(pendingId(one.events))).ok, true);
  const f2 = await two.tb.execute('find_open_times', {});
  await two.tb.execute('book_meeting', { time_id: f2.times[0].time_id, name: 'A', email: 'SAME@example.org', topic: 't' });
  assert.match((await two.tb.confirmPending(pendingId(two.events))).text, /already booked/);

  const m = toolbox({ limits: { ownerMessagesPerDay: 1 } });
  const prop = await m.tb.execute('message_owner', { name: 'Lee', email: 'lee@example.net', message: 'Do you speak at conferences?' });
  assert.equal(prop.status, 'NOT_SENT_YET');
  assert.equal(m.published.length, 0);
  assert.ok(!m.events.some((e) => e.type === 'message_sent'));
  assert.equal((await m.tb.confirmPending(pendingId(m.events))).ok, true);
  assert.ok(m.events.some((e) => e.type === 'message_sent'));
  assert.match(m.published[0].subject, /Message from Lee/);
  await m.tb.execute('message_owner', { name: 'Lee', email: 'lee@example.net', message: 'again' });
  assert.match((await m.tb.confirmPending(pendingId(m.events))).text, /limit/);
});

test('tools: bookings off leaves only message_owner', () => {
  const { settings } = parseProfile(profileText.replace('bookings: on', 'bookings: off'));
  const tb = createToolbox({ settings, store: createMemoryStore(), conv: { id: 'x', offeredTimes: new Set() }, emit() {}, notifier: {}, limits: {}, retention: {}, visitor: {} });
  assert.deepEqual(tb.specs.map((s) => s.toolSpec.name), ['message_owner']);
});
