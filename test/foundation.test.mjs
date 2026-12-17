import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as v from '../src/validate.mjs';
import { parseProfile, parseFront } from '../src/profile.mjs';
import { costMicroUsd, priceFor, worstCaseMicroUsd } from '../src/pricing.mjs';
import { createMemoryStore, _internal } from '../src/store.mjs';
import { loadConfig, normalizeOrigin } from '../src/config.mjs';
import { buildIcs, escapeIcs, foldLine, googleCalendarUrl, outlookCalendarUrl } from '../src/ics.mjs';

const example = readFileSync(new URL('../examples/profile.md', import.meta.url), 'utf8');

test('validators accept normal input and reject hostile input', () => {
  assert.equal(v.isUuidV4('3f1c3d1e-8b0a-4c43-9a51-2d3b9f0f6a77'), true);
  assert.equal(v.isUuidV4('3f1c3d1e-8b0a-1c43-9a51-2d3b9f0f6a77'), false);
  assert.equal(v.isUuidV4('../../etc/passwd'), false);
  assert.equal(v.isTimeZone('Europe/Berlin'), true);
  assert.equal(v.isTimeZone('Mars/Olympus'), false);
  assert.equal(v.isTimeZone('Europe/Berlin; drop table'), false);
  assert.equal(v.normalizeLocale('de-de'), 'de-DE');
  assert.equal(v.normalizeLocale('<script>'), 'en-US');

  assert.deepEqual(v.email(' Jane.Doe+work@Example.ORG '), { ok: true, value: 'Jane.Doe+work@example.org' });
  for (const bad of ['jane', 'jane@', 'jane@localhost', 'a b@example.com', 'jane@exa mple.com', '<x>@example.com', 'x@example.com\nBcc: y@evil.com', `${'a'.repeat(65)}@example.com`]) {
    assert.equal(v.email(bad).ok, false, bad);
  }
  assert.equal(v.name('Jane Doe').value, 'Jane Doe');
  assert.equal(v.name('Jane https://evil.example').ok, false);
  assert.equal(v.name('Jane\u202Eeod').ok, false);
  assert.equal(v.name('a'.repeat(81)).ok, false);
  assert.equal(v.topic('  Cloud   migration  ').value, 'Cloud migration');
  assert.equal(v.topic('').ok, false);
  assert.equal(v.company(undefined).value, '');
  assert.equal(v.ownerMessage('line one\nline two').value, 'line one\nline two');
  assert.equal(v.visitorMessage('x'.repeat(1001)).ok, false);
  assert.equal(v.timeId('2026-12-21T10:00Z').ok, true);
  assert.equal(v.timeId('2026-12-21 10:00').ok, false);
  assert.equal(v.timeId('2026-13-45T99:99Z').ok, false);
});

test('config parses origins and rejects bad numbers', () => {
  const c = loadConfig({ ALLOWED_ORIGINS: 'https://Example.com/, https://www.example.com,ftp://x, not a url', DAILY_BUDGET_USD: '2' });
  assert.deepEqual(c.allowedOrigins, ['https://example.com', 'https://www.example.com']);
  assert.equal(c.dailyBudgetUsd, 2);
  assert.throws(() => loadConfig({ DAILY_BUDGET_USD: '-1' }));
  assert.equal(normalizeOrigin('javascript:alert(1)'), null);
  assert.equal(c.siteDomain, 'example.com');
  assert.equal(loadConfig({ ALLOWED_ORIGINS: 'https://www.sam.dev' }).siteDomain, 'sam.dev');
});

test('profile: example parses; settings ranges and strict mode are enforced', () => {
  const p = parseProfile(example);
  assert.deepEqual(p.errors, []);
  assert.equal(p.settings.name, 'Sam Rivera');
  assert.equal(p.settings.accent, '#2563eb');
  assert.equal(p.settings.availability.timeZone, 'Europe/London');
  assert.deepEqual(p.settings.availability.days, [1, 2, 3, 4, 5]);
  assert.deepEqual(p.settings.availability.hours, { start: 600, end: 960 });
  assert.equal(p.settings.suggestions.length, 3);
  assert.ok(!p.body.includes('replace this example'));
  assert.ok(!parseProfile(example.replace('# FAQ', '<!-- private note: rate floor 400 -->\n# FAQ')).body.includes('private note'));
  assert.ok(parseProfile(example, { strict: true }).errors.some((e) => e.includes('example text')));

  const broken = example.replace('timezone: Europe/London', 'timezone: Moon/Base').replace('meeting_minutes: 30', 'meeting_minutes: 5')
    .replace('hours: 10:00-16:00', 'hours: 16:00-10:00');
  const errs = parseProfile(broken).errors.join(' | ');
  assert.match(errs, /timezone "Moon\/Base"/);
  assert.match(errs, /meeting_minutes/);
  assert.match(errs, /hours/);
  assert.match(parseProfile('no settings here').errors.join(' '), /settings block/);
  const off = parseProfile(example.replace('bookings: on', 'bookings: off').replace(/timezone: .*\n/, ''));
  assert.deepEqual(off.errors, []);
  assert.equal(off.settings.bookings, false);
});

test('profile: comments, quotes and lists', () => {
  const { values, errors } = parseFront("name: Sam # comment\naccent: '#123456'\nlist:\n  - a\n  - 'b # not a comment'\n");
  assert.deepEqual(errors, []);
  assert.equal(values.name, 'Sam');
  assert.equal(values.accent, '#123456');
  assert.deepEqual(values.list, ['a', 'b # not a comment']);
});

test('profile: privacy warnings', () => {
  const w = parseProfile(example.replace('# FAQ', 'Call me on +44 7700 900123 or visit 221 Baker Street.\n\n# FAQ')).warnings.join(' ');
  assert.match(w, /phone number/);
  assert.match(w, /street address/);
});

test('pricing: micro-dollar math, unknown models priced high', () => {
  const nova = priceFor('amazon.nova-lite-v1:0');
  assert.equal(costMicroUsd({ inputTokens: 1000, outputTokens: 100 }, nova), 84); // 60 + 24
  assert.equal(costMicroUsd({ inputTokens: 1000, outputTokens: 0, cacheReadInputTokens: 3000 }, nova), 105);
  const unknown = priceFor('some.new-model');
  assert.equal(unknown.known, false);
  assert.ok(unknown.input >= 3);
  assert.equal(worstCaseMicroUsd(3000, 600, nova), Math.ceil(1000 * 0.06 + 600 * 0.24));
  const override = priceFor('x', { PRICE_INPUT_PER_MTOK: '1', PRICE_OUTPUT_PER_MTOK: '2' });
  assert.equal(override.input, 1);
});

test('memory store: conditional writes, counters with limits, expiry and range queries', async () => {
  let now = Date.UTC(2026, 11, 17);
  const s = createMemoryStore({ clock: () => now });
  assert.equal(await s.putIfAbsent({ pk: 'BOOKING', sk: '2026-12-18T10:00Z', name: 'A' }), true);
  assert.equal(await s.putIfAbsent({ pk: 'BOOKING', sk: '2026-12-18T10:00Z', name: 'B' }), false);
  assert.equal((await s.get('BOOKING', '2026-12-18T10:00Z')).name, 'A');
  assert.equal(await s.increment('R', 'x', { max: 2 }), true);
  assert.equal(await s.increment('R', 'x', { max: 2 }), true);
  assert.equal(await s.increment('R', 'x', { max: 2 }), false);
  assert.equal(await s.increment('S', 'd', { by: 5, max: 9 }), true);
  assert.equal(await s.increment('S', 'd', { by: 5, max: 9 }), false);
  await s.add('S', 'd', -2);
  assert.equal((await s.get('S', 'd')).v, 3);
  await s.put({ pk: 'BOOKING', sk: '2026-12-20T10:00Z', expiresAt: Math.floor(now / 1000) + 10 });
  await s.put({ pk: 'BOOKING', sk: '2026-12-30T10:00Z' });
  assert.deepEqual((await s.query('BOOKING', { from: '2026-12-18', to: '2026-12-25' })).map((i) => i.sk), ['2026-12-18T10:00Z', '2026-12-20T10:00Z']);
  now += 11_000;
  assert.deepEqual((await s.query('BOOKING', { from: '2026-12-18', to: '2026-12-25' })).map((i) => i.sk), ['2026-12-18T10:00Z']);
  assert.equal(await s.putIfAbsent({ pk: 'BOOKING', sk: '2026-12-20T10:00Z' }), true, 'expired item does not block');
});

test('dynamo marshalling round-trips the attribute types we use', () => {
  const item = { pk: 'CONV#1', sk: 'META', n: 3, b: true, list: ['a', 'b'], s: 'x' };
  assert.deepEqual(_internal.fromItem(_internal.toItem(item)), item);
});

test('ics: escaping, folding, CRLF and calendar links', () => {
  assert.equal(escapeIcs('a,b;c\\d\ne'), 'a\\,b\\;c\\\\d\\ne');
  const long = `DESCRIPTION:${'é'.repeat(80)}`;
  const folded = foldLine(long);
  for (const line of folded.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75);
  assert.equal(folded.replace(/\r\n /g, ''), long);
  const ics = buildIcs({ uid: 'u1', startMs: Date.UTC(2026, 11, 21, 10), endMs: Date.UTC(2026, 11, 21, 10, 30), title: 'Call, with Sam', description: 'Topic: x\ny', nowMs: Date.UTC(2026, 11, 17) });
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /DTSTART:20261221T100000Z\r\n/);
  assert.match(ics, /SUMMARY:Call\\, with Sam\r\n/);
  assert.ok(!/[^\r]\n/.test(ics), 'only CRLF line endings');
  const g = new URL(googleCalendarUrl({ startMs: Date.UTC(2026, 11, 21, 10), endMs: Date.UTC(2026, 11, 21, 10, 30), title: 'T & <x>' }));
  assert.equal(g.hostname, 'calendar.google.com');
  assert.equal(g.searchParams.get('dates'), '20261221T100000Z/20261221T103000Z');
  assert.equal(g.searchParams.get('text'), 'T & <x>');
  assert.equal(new URL(outlookCalendarUrl({ startMs: 0, endMs: 1800000, title: 't' })).hostname, 'outlook.live.com');
});

test('store: take() is single-use and ignores expired items; claim() is a lease', async () => {
  let now = Date.UTC(2026, 11, 17);
  const s = createMemoryStore({ clock: () => now });
  await s.put({ pk: 'OWNER', sk: 'LINK#a', expiresAt: Math.floor(now / 1000) + 900 });
  const [first, second] = await Promise.all([s.take('OWNER', 'LINK#a'), s.take('OWNER', 'LINK#a')]);
  assert.ok(first);
  assert.equal(second, null);
  await s.put({ pk: 'OWNER', sk: 'LINK#b', expiresAt: Math.floor(now / 1000) + 900 });
  now += 901_000;
  assert.equal(await s.take('OWNER', 'LINK#b'), null, 'expired link cannot be taken');
  assert.equal(await s.get('OWNER', 'LINK#b'), null, 'and it is gone');
  assert.equal(await s.claim('BUSY', 'c1', 'attemptAt', 1000, 500), true, 'creates the item');
  assert.equal(await s.claim('BUSY', 'c1', 'attemptAt', 1200, 900), false, 'held');
  assert.equal(await s.claim('BUSY', 'c1', 'attemptAt', 2000, 1001), true, 'expired lease');
  assert.equal((await s.get('BUSY', 'c1')).attemptAt, 2000);
});

test('dynamo store: take() and claim() send conditional requests', async () => {
  const { createDynamoStore } = await import('../src/store.mjs');
  const sent = [];
  class Cmd { constructor(input) { this.input = input; this.name = this.constructor.name; } }
  const sdk = { DeleteItemCommand: class DeleteItemCommand extends Cmd {}, UpdateItemCommand: class UpdateItemCommand extends Cmd {}, GetItemCommand: class extends Cmd {} };
  let fail = false;
  const client = {
    async send(cmd) {
      sent.push(cmd);
      if (fail) { const e = new Error('no'); e.name = 'ConditionalCheckFailedException'; throw e; }
      if (cmd.name === 'DeleteItemCommand') return { Attributes: { pk: { S: 'OWNER' }, sk: { S: 'LINK#x' }, expiresAt: { N: String(Math.floor(Date.now() / 1000) + 60) } } };
      return {};
    },
  };
  const s = await createDynamoStore({ tableName: 'T', client, sdk });
  assert.equal((await s.take('OWNER', 'LINK#x')).sk, 'LINK#x');
  assert.equal(sent[0].input.ConditionExpression, 'attribute_exists(pk)');
  assert.equal(sent[0].input.ReturnValues, 'ALL_OLD');
  assert.equal(await s.claim('BUSY', 'c1', 'attemptAt', 5, 3), true);
  assert.match(sent[1].input.ConditionExpression, /attribute_not_exists\(#a\) OR #a < :below/);
  assert.deepEqual(sent[1].input.ExpressionAttributeValues, { ':v': { N: '5' }, ':below': { N: '3' } });
  fail = true;
  assert.equal(await s.take('OWNER', 'LINK#y'), null);
  assert.equal(await s.claim('BUSY', 'c1', 'attemptAt', 5, 3), false);
});

test('profile: meeting_link accepts jitsi, an https address, or nothing', () => {
  const base = readFileSync(new URL('../examples/profile.md', import.meta.url), 'utf8');
  const withLink = (v) => base.replace(/^meeting_link: .*$/m, v === null ? '' : `meeting_link: ${v}`);
  assert.equal(parseProfile(withLink('jitsi')).settings.meetingLink, 'jitsi');
  assert.equal(parseProfile(withLink('JITSI')).settings.meetingLink, 'jitsi');
  assert.equal(parseProfile(withLink('https://zoom.us/j/123')).settings.meetingLink, 'https://zoom.us/j/123');
  assert.equal(parseProfile(withLink(null)).settings.meetingLink, '');
  assert.ok(parseProfile(withLink('zoom please')).errors.some((e) => /meeting_link/.test(e)));
});
