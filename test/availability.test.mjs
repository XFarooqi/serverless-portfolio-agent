import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseProfile } from '../src/profile.mjs';
import { createMemoryStore } from '../src/store.mjs';
import { allOpenTimes } from '../src/slots.mjs';
import {
  compactDates, expandDaysOff, settingsFromProfile, validateSettings, rulesOf, createAvailability,
} from '../src/availability.mjs';

const example = parseProfile(readFileSync(new URL('../examples/profile.md', import.meta.url), 'utf8')).settings;

test('days off: ranges expand and consecutive dates compact back', () => {
  const set = expandDaysOff(['2026-12-30..2027-01-02', '2027-02-14']);
  assert.deepEqual([...set], ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-02-14']);
  assert.deepEqual(compactDates(set), ['2026-12-30..2027-01-02', '2027-02-14']);
  assert.deepEqual(compactDates(new Set()), []);
  assert.equal(expandDaysOff(['2027-02-30', 'nope', '2027-03-02..2027-03-01']).size, 0, 'invalid entries are skipped');
});

test('profile settings convert to the page shape without changing any open time', () => {
  const s = settingsFromProfile(example);
  assert.equal(s.timeZone, 'Europe/London');
  assert.deepEqual(s.weekly[1], [[600, 960]]);
  assert.deepEqual(s.weekly[0], []);
  assert.deepEqual(s.daysOff, ['2026-12-24..2027-01-01']);
  const now = Date.UTC(2026, 11, 17, 9, 0);
  assert.deepEqual(allOpenTimes(rulesOf(s), { now }), allOpenTimes(example.availability, { now }));
});

test('validation: clean input passes; ranges are merged and sorted', () => {
  const s = settingsFromProfile(example);
  s.weekly[2] = [[840, 960], [540, 720], [700, 780]];
  const { settings, errors } = validateSettings(s);
  assert.deepEqual(errors, []);
  assert.deepEqual(settings.weekly[2], [[540, 780], [840, 960]]);
});

test('validation: every bad field is reported in plain words', () => {
  const s = settingsFromProfile(example);
  const bad = {
    ...s,
    timeZone: 'Mars/Olympus',
    weekly: [[[600, 600]], [[601, 900]], [[0, 1445]], ['x'], [[900, 600]], [], Array(7).fill([60, 120])],
    meetingMinutes: 7,
    bufferMinutes: -1,
    noticeHours: 1.5,
    horizonDays: 61,
    maxPerDay: 0,
    daysOff: ['2027-13-01', '2027-01-01..2029-01-01', '2027-04-01'],
  };
  const { settings, errors } = validateSettings(bad);
  const text = errors.join('\n');
  assert.match(text, /time zone/);
  assert.match(text, /Sunday: each range/);
  assert.match(text, /Monday: each range/);
  assert.match(text, /Tuesday: each range/);
  assert.match(text, /Wednesday: each range/);
  assert.match(text, /Thursday: each range/);
  assert.match(text, /Saturday: at most 6/);
  for (const k of ['meetingMinutes', 'bufferMinutes', 'noticeHours', 'horizonDays', 'maxPerDay']) assert.match(text, new RegExp(k));
  assert.match(text, /Days off: "2027-13-01"/);
  assert.match(text, /Days off: "2027-01-01..2029-01-01"/);
  assert.deepEqual(settings.daysOff, ['2027-04-01'], 'good entries survive');
  assert.equal(validateSettings(null).errors.length > 0, true);
  assert.equal(validateSettings({ ...s, weekly: 'all day' }).errors.includes('Hours must list all seven days.'), true);
});

test('saved settings win over the profile, survive cache expiry, and reset returns to the profile', async () => {
  let now = Date.UTC(2027, 1, 1, 8, 0);
  const store = createMemoryStore({ clock: () => now });
  const a = createAvailability({ store, profileSettings: example, cacheMs: 30_000, clock: () => now });
  assert.equal((await a.current()).source, 'profile');

  const s = settingsFromProfile(example);
  s.weekly[5] = [[540, 720]];
  s.bookings = false;
  const saved = await a.save(s);
  assert.deepEqual(saved.errors, []);
  const cur = await a.current();
  assert.equal(cur.source, 'page');
  assert.equal(cur.bookings, false);
  assert.deepEqual(cur.rules.weekly[5], [[540, 720]]);

  assert.deepEqual((await a.save({ ...s, timeZone: 'nowhere' })).errors, ['Choose a time zone from the list.']);
  assert.equal((await a.current()).settings.timeZone, 'Europe/London', 'a rejected save changes nothing');

  // Another function instance sees the save after its cache expires.
  const other = createAvailability({ store, profileSettings: example, cacheMs: 30_000, clock: () => now });
  assert.equal((await other.current()).source, 'page');
  await a.reset();
  assert.equal((await a.current()).source, 'profile');
  assert.equal((await other.current()).source, 'page', 'still cached');
  now += 30_001;
  assert.equal((await other.current()).source, 'profile', 'cache expired');
});

test('a corrupt saved item falls back to the profile instead of breaking bookings', async () => {
  const store = createMemoryStore();
  await store.put({ pk: 'CONFIG', sk: 'AVAILABILITY', settings: JSON.stringify({ timeZone: 'nope' }) });
  const warnings = [];
  const a = createAvailability({ store, profileSettings: example, log: { warn: (m) => warnings.push(m), error() {} } });
  assert.equal((await a.current()).source, 'profile');
  assert.equal(warnings.length, 1);
});
