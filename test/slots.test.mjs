import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  zonedTimeToUtc, offsetMinutes, allOpenTimes, openTimesForVisitor, timeIdOf, msOfTimeId, startOfLocalDay,
} from '../src/slots.mjs';

const iso = (ms) => new Date(ms).toISOString();

test('wall time to UTC in a zone without DST (Asia/Karachi, UTC+5)', () => {
  const t = zonedTimeToUtc({ year: 2026, month: 12, day: 21, hour: 10, minute: 0 }, 'Asia/Karachi');
  assert.equal(iso(t), '2026-12-21T05:00:00.000Z');
});

test('Europe/London winter and summer offsets', () => {
  assert.equal(iso(zonedTimeToUtc({ year: 2027, month: 1, day: 11, hour: 10, minute: 0 }, 'Europe/London')), '2027-01-11T10:00:00.000Z');
  assert.equal(iso(zonedTimeToUtc({ year: 2027, month: 6, day: 14, hour: 10, minute: 0 }, 'Europe/London')), '2027-06-14T09:00:00.000Z');
});

test('the skipped hour when clocks go forward does not exist (America/New_York, 2027-03-14 02:30)', () => {
  assert.equal(zonedTimeToUtc({ year: 2027, month: 3, day: 14, hour: 2, minute: 30 }, 'America/New_York'), null);
  assert.equal(iso(zonedTimeToUtc({ year: 2027, month: 3, day: 14, hour: 3, minute: 0 }, 'America/New_York')), '2027-03-14T07:00:00.000Z');
});

test('the repeated hour when clocks go back resolves to the first occurrence (America/New_York, 2026-11-01 01:30)', () => {
  const t = zonedTimeToUtc({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, 'America/New_York');
  assert.equal(iso(t), '2026-11-01T05:30:00.000Z'); // EDT, UTC-4, not the later EST occurrence
});

test('30-minute DST shift (Australia/Lord_Howe)', () => {
  const winter = offsetMinutes(Date.UTC(2027, 6, 1), 'Australia/Lord_Howe');
  const summer = offsetMinutes(Date.UTC(2027, 0, 1), 'Australia/Lord_Howe');
  assert.equal(winter, 630);
  assert.equal(summer, 660);
  const t = zonedTimeToUtc({ year: 2027, month: 1, day: 5, hour: 10, minute: 0 }, 'Australia/Lord_Howe');
  assert.equal(iso(t), '2027-01-04T23:00:00.000Z');
});

test('time ids round-trip', () => {
  const ms = Date.UTC(2026, 11, 21, 10, 0);
  assert.equal(timeIdOf(ms), '2026-12-21T10:00Z');
  assert.equal(msOfTimeId('2026-12-21T10:00Z'), ms);
});

const rules = {
  timeZone: 'Europe/London', days: [1, 2, 3, 4, 5], hours: { start: 600, end: 960 },
  meetingMinutes: 30, bufferMinutes: 15, noticeHours: 12, horizonDays: 14, maxPerDay: 3,
};

test('open times respect days, hours, step, notice and horizon', () => {
  const now = Date.UTC(2026, 11, 17, 9, 0); // Thu 17 Dec 2026, 09:00 London
  const times = allOpenTimes(rules, { now });
  assert.ok(times.length > 0);
  // first slot: Fri 18 Dec 10:00 London (Thu slots are within the 12 h notice)
  assert.equal(iso(times[0]), '2026-12-18T10:00:00.000Z');
  // second slot steps by 30 + 15 minutes
  assert.equal(iso(times[1]), '2026-12-18T10:45:00.000Z');
  for (const t of times) {
    const d = new Date(t);
    assert.ok([1, 2, 3, 4, 5].includes(d.getUTCDay()), 'weekday only');
    const minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
    assert.ok(minutes >= 600 && minutes + 30 <= 960, `inside hours: ${iso(t)}`);
    assert.ok(t >= now + 12 * 3600_000);
    assert.ok(t <= now + 14 * 86_400_000);
  }
  // last start of a day must finish by 16:00: 10:00, 10:45, ... 15:15 (15:15 + 30 = 15:45; 16:00 start would end 16:30)
  const fri = times.filter((t) => iso(t).startsWith('2026-12-18'));
  assert.equal(iso(fri.at(-1)), '2026-12-18T15:15:00.000Z');
});

test('bookings remove clashing times (with buffer) and fill days up to maxPerDay', () => {
  const now = Date.UTC(2026, 11, 17, 9, 0);
  const b = (h, m) => ({ startMs: Date.UTC(2026, 11, 18, h, m), endMs: Date.UTC(2026, 11, 18, h, m + 30) });
  const one = allOpenTimes(rules, { now, bookings: [b(10, 45)] }).map(iso).filter((s) => s.startsWith('2026-12-18'));
  assert.ok(!one.includes('2026-12-18T10:45:00.000Z'));
  assert.ok(one.includes('2026-12-18T10:00:00.000Z')); // ends 10:30, buffer to 10:45 is fine
  assert.ok(one.includes('2026-12-18T11:30:00.000Z'));
  const full = allOpenTimes(rules, { now, bookings: [b(10, 0), b(11, 30), b(13, 0)] }).map(iso);
  assert.ok(!full.some((s) => s.startsWith('2026-12-18')), 'day with 3 bookings is closed');
});

test('visitor view: labels in both zones, spread across days, part of day', () => {
  const now = Date.UTC(2026, 11, 17, 9, 0);
  const v = openTimesForVisitor(rules, { now, visitorTimeZone: 'America/New_York', locale: 'en-US', maxResults: 6, maxPerDay: 2 });
  assert.equal(v.length, 6);
  assert.equal(v[0].id, '2026-12-18T10:00Z');
  assert.match(v[0].label, /Fri, Dec 18, 5:00\sAM/);
  assert.match(v[0].ownerLabel, /10:00\sAM GMT/);
  const days = new Set(v.map((x) => x.id.slice(0, 10)));
  assert.equal(days.size, 3);
  const afternoon = openTimesForVisitor(rules, { now, visitorTimeZone: 'Europe/London', partOfDay: 'afternoon' });
  assert.ok(afternoon.every((x) => new Date(x.startMs).getUTCHours() >= 12));
});

test('start of a visitor calendar day', () => {
  assert.equal(iso(startOfLocalDay('2026-12-21', 'America/New_York')), '2026-12-21T05:00:00.000Z');
  assert.equal(startOfLocalDay('not-a-date', 'UTC'), null);
});

test('days off (from the profile) are never offered', async () => {
  const { parseProfile } = await import('../src/profile.mjs');
  const { readFileSync } = await import('node:fs');
  const text = readFileSync(new URL('../examples/profile.md', import.meta.url), 'utf8');
  const { settings, errors } = parseProfile(text);
  assert.deepEqual(errors, []);
  assert.ok(settings.availability.daysOff.has('2026-12-24') && settings.availability.daysOff.has('2027-01-01'));
  const now = Date.UTC(2026, 11, 21, 9, 0); // Mon 21 Dec
  const times = allOpenTimes(settings.availability, { now }).map((t) => new Date(t).toISOString().slice(0, 10));
  assert.ok(!times.some((d) => d >= '2026-12-24' && d <= '2027-01-01'));
  assert.deepEqual([...new Set(times)], ['2026-12-22', '2026-12-23']); // horizon ends 4 Jan 09:00, before its first slot
  const bad = parseProfile(text.replace(/days_off: .*/, 'days_off: next tuesday'));
  assert.match(bad.errors.join(' '), /days_off/);
});
