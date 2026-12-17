import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { busyPeriods, unfold, parseLine, parseDuration, parseRrule, expandWall, parseDateValue } from '../src/ical.mjs';

const fixture = (name) => readFileSync(new URL(`./fixtures/ical/${name}`, import.meta.url), 'utf8');
const Z = (s) => Date.parse(s);
const iso = (ms) => new Date(ms).toISOString().replace(':00.000Z', 'Z');
const show = (r) => r.periods.map(([a, b]) => `${iso(a)} ${iso(b)}`);

// Expected periods below were worked out by hand from the fixture files, not from the reader's output.

test('Google-style calendar: moved and cancelled occurrences, EXDATE, all-day free and busy, COUNT, UNTIL', () => {
  const r = busyPeriods(fixture('google.ics'), { ownerTimeZone: 'Europe/London', fromMs: Z('2027-02-01T00:00:00Z'), toMs: Z('2027-02-15T00:00:00Z') });
  assert.deepEqual(show(r), [
    '2027-02-01T09:30Z 2027-02-01T10:00Z', // stand-up Mon
    '2027-02-03T09:30Z 2027-02-03T10:00Z', // stand-up Wed
    '2027-02-03T14:30Z 2027-02-03T15:30Z', // dentist
    '2027-02-04T16:00Z 2027-02-04T17:00Z', // UTC event
    // Fri 5 Feb excluded by EXDATE
    '2027-02-08T11:00Z 2027-02-08T11:30Z', // Mon 8 Feb stand-up moved to 11:00
    // Wed 10 Feb cancelled by an override; birthday on 9 Feb is TRANSP:TRANSPARENT
    '2027-02-11T00:00Z 2027-02-13T00:00Z', // two-day conference (Fri 12 Feb stand-up inside it)
  ]);
  assert.deepEqual(r.counts, { events: 11, busy: 7, unreadable: 0 });
});

test('Outlook-style calendar: Windows zone names, busy status, BYSETPOS, last Friday, custom and unknown zones', () => {
  const r = busyPeriods(fixture('outlook.ics'), { ownerTimeZone: 'Asia/Karachi', fromMs: Z('2027-02-01T00:00:00Z'), toMs: Z('2027-03-01T00:00:00Z') });
  const weekdays = [1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 15, 16, 17, 18, 19, 22, 23, 24, 25, 26];
  const expected = weekdays.map((d) => `2027-02-${String(d).padStart(2, '0')}T05:00Z 2027-02-${String(d).padStart(2, '0')}T05:15Z`); // 10:00 Pakistan time
  expected.push('2027-02-02T14:00Z 2027-02-02T15:00Z'); // first Tuesday, 15:00 W. Europe (CET)
  expected.push('2027-02-11T11:00Z 2027-02-11T12:00Z'); // tentative blocks
  expected.push('2027-02-16T13:00Z 2027-02-16T14:00Z'); // BUSY wins over TRANSP:TRANSPARENT
  expected.push('2027-02-18T07:00Z 2027-02-18T08:00Z'); // unknown zone: owner's zone, counted unreadable
  expected.push('2027-02-26T14:00Z 2027-02-26T15:00Z'); // last Friday, OOF
  const merged = expected.filter((x) => !x.startsWith('2027-02-17T05:00Z'));
  merged.push('2027-02-17T04:30Z 2027-02-17T05:30Z'); // custom +05:30 zone, merged with that day's 05:00 stand-up
  merged.sort();
  assert.deepEqual(show(r), merged);
  assert.deepEqual(r.counts, { events: 9, busy: 26, unreadable: 1 });
});

test('Apple-style calendar: clock change keeps wall times, floating times, RDATE, skipped hour, DURATION, multi-day', () => {
  const r = busyPeriods(fixture('apple.ics'), { ownerTimeZone: 'America/New_York', fromMs: Z('2027-03-08T00:00:00Z'), toMs: Z('2027-03-22T00:00:00Z') });
  assert.deepEqual(show(r), [
    '2027-03-09T17:00Z 2027-03-09T18:00Z', // floating 12:00 in the owner's zone (EST)
    '2027-03-10T13:00Z 2027-03-10T13:30Z', // 08:00 EST
    '2027-03-11T14:00Z 2027-03-11T15:00Z', // weekly 09:00 EST
    '2027-03-12T13:00Z 2027-03-12T13:30Z', // RDATE 08:00 EST
    '2027-03-13T12:00Z 2027-03-13T12:15Z', // daily COUNT=3, 07:00 EST
    '2027-03-14T07:30Z 2027-03-14T08:00Z', // 02:30 doesn't exist on 14 March: offset from before the change
    '2027-03-14T11:00Z 2027-03-14T11:15Z', // 07:00 EDT
    '2027-03-15T04:00Z 2027-03-17T04:00Z', // all-day 15-16 March (and the third run inside it)
    '2027-03-18T13:00Z 2027-03-18T14:00Z', // weekly 09:00 EDT
    '2027-03-18T19:00Z 2027-03-18T19:45Z', // DURATION PT45M at 15:00 EDT
    '2027-03-19T12:00Z 2027-03-19T12:30Z', // RDATE 08:00 EDT
  ]);
  assert.deepEqual(r.counts, { events: 7, busy: 12, unreadable: 0 });
});

test('CRLF line endings and folded lines read the same', () => {
  const text = fixture('google.ics');
  const folded = text.split('\n').map((l) => (l.length > 30 ? `${l.slice(0, 30)}\r\n ${l.slice(30)}` : l)).join('\r\n');
  const opts = { ownerTimeZone: 'Europe/London', fromMs: Z('2027-02-01T00:00:00Z'), toMs: Z('2027-02-15T00:00:00Z') };
  assert.deepEqual(busyPeriods(folded, opts), busyPeriods(text, opts));
});

test('nothing but times leaves the reader', () => {
  const r = busyPeriods(fixture('google.ics'), { ownerTimeZone: 'Europe/London', fromMs: Z('2027-02-01T00:00:00Z'), toMs: Z('2027-02-15T00:00:00Z') });
  const out = JSON.stringify(r);
  for (const secret of ['Dentist', 'insurance', 'High Street', 'sam@example.com', 'stand-up', 'birthday', 'google.com']) assert.ok(!out.includes(secret), secret);
});

test('unsupported rules still block their first occurrence and are counted', () => {
  const ics = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:x', 'DTSTART:20270202T100000Z', 'DTEND:20270202T110000Z', 'RRULE:FREQ=HOURLY;COUNT=5', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:y', 'DTSTART:20270203T100000Z', 'DTEND:20270203T110000Z', 'RRULE:FREQ=DAILY;BYHOUR=10,14', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const r = busyPeriods(ics, { ownerTimeZone: 'UTC', fromMs: Z('2027-02-01T00:00:00Z'), toMs: Z('2027-02-10T00:00:00Z') });
  assert.deepEqual(show(r), ['2027-02-02T10:00Z 2027-02-02T11:00Z', '2027-02-03T10:00Z 2027-02-03T11:00Z']);
  assert.equal(r.counts.unreadable, 2);
});

test('a daily meeting that started years ago is expanded quickly and correctly', () => {
  const ics = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:d', 'DTSTART;TZID=Europe/Berlin:20150105T083000', 'DTEND;TZID=Europe/Berlin:20150105T084500',
    'RRULE:FREQ=DAILY;INTERVAL=2', 'END:VEVENT', 'END:VCALENDAR'].join('\n');
  const t0 = Date.now();
  const r = busyPeriods(ics, { ownerTimeZone: 'Europe/London', fromMs: Z('2027-02-01T00:00:00Z'), toMs: Z('2027-02-08T00:00:00Z') });
  assert.ok(Date.now() - t0 < 200);
  // 2015-01-05 plus every second day: 2027-02-01 is day 4410 after it (even), so 1, 3, 5, 7 Feb at 08:30 CET = 07:30Z.
  assert.deepEqual(show(r), ['2027-02-01T07:30Z 2027-02-01T07:45Z', '2027-02-03T07:30Z 2027-02-03T07:45Z', '2027-02-05T07:30Z 2027-02-05T07:45Z', '2027-02-07T07:30Z 2027-02-07T07:45Z']);
});

test('yearly all-day events and yearly rules with BYMONTH and BYMONTHDAY', () => {
  const ics = ['BEGIN:VCALENDAR',
    'BEGIN:VEVENT', 'UID:a', 'DTSTART;VALUE=DATE:20200204', 'DTEND;VALUE=DATE:20200205', 'RRULE:FREQ=YEARLY', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:b', 'DTSTART;TZID=Europe/London:20240210T090000', 'DTEND;TZID=Europe/London:20240210T100000', 'RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=10', 'END:VEVENT',
    'END:VCALENDAR'].join('\n');
  const r = busyPeriods(ics, { ownerTimeZone: 'Europe/London', fromMs: Z('2027-02-01T00:00:00Z'), toMs: Z('2027-02-15T00:00:00Z') });
  assert.deepEqual(show(r), ['2027-02-04T00:00Z 2027-02-05T00:00Z', '2027-02-10T09:00Z 2027-02-10T10:00Z']);
});

test('UNTIL in UTC against a zoned start stops at the right occurrence', () => {
  // Daily 23:30 in Los Angeles (07:30Z next day). UNTIL 2027-02-04T07:30Z is exactly the 3 Feb occurrence.
  const ics = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:u', 'DTSTART;TZID=America/Los_Angeles:20270201T233000', 'DTEND;TZID=America/Los_Angeles:20270201T234500',
    'RRULE:FREQ=DAILY;UNTIL=20270204T073000Z', 'END:VEVENT', 'END:VCALENDAR'].join('\n');
  const r = busyPeriods(ics, { ownerTimeZone: 'UTC', fromMs: Z('2027-02-01T00:00:00Z'), toMs: Z('2027-02-10T00:00:00Z') });
  assert.deepEqual(show(r), ['2027-02-02T07:30Z 2027-02-02T07:45Z', '2027-02-03T07:30Z 2027-02-03T07:45Z', '2027-02-04T07:30Z 2027-02-04T07:45Z']);
});

test('refuses files that are not calendars; keeps at most 2,000 periods', () => {
  assert.deepEqual(busyPeriods('<html>login</html>', { ownerTimeZone: 'UTC', fromMs: 0, toMs: 1 }), { error: 'not_icalendar' });
  const lines = ['BEGIN:VCALENDAR'];
  for (let i = 0; i < 2100; i++) {
    const t = new Date(Z('2027-02-01T00:00:00Z') + i * 600_000);
    const s = t.toISOString().replace(/[-:]/g, '').slice(0, 15);
    const e = new Date(t.getTime() + 300_000).toISOString().replace(/[-:]/g, '').slice(0, 15);
    lines.push('BEGIN:VEVENT', `UID:${i}`, `DTSTART:${s}Z`, `DTEND:${e}Z`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  const r = busyPeriods(lines.join('\n'), { ownerTimeZone: 'UTC', fromMs: Z('2027-02-01T00:00:00Z'), toMs: Z('2027-03-01T00:00:00Z') });
  assert.equal(r.periods.length, 2000);
  assert.equal(r.counts.unreadable, 100);
});

test('building blocks: unfolding, quoted parameters, durations, rules', () => {
  assert.deepEqual(unfold('A:1\r\n 2\r\n\t3\nB:4\n'), ['A:123', 'B:4']);
  assert.deepEqual(parseLine('DTSTART;TZID="America/New_York":20270101T090000'), { name: 'DTSTART', params: { TZID: 'America/New_York' }, value: '20270101T090000' });
  assert.deepEqual(parseLine('ATTENDEE;CN="Doe, Jane: CTO";ROLE=X:mailto:j@example.com'), { name: 'ATTENDEE', params: { CN: 'Doe, Jane: CTO', ROLE: 'X' }, value: 'mailto:j@example.com' });
  assert.equal(parseLine('no colon here'), null);
  assert.deepEqual(parseDuration('PT1H30M'), { days: 0, ms: 5_400_000 });
  assert.deepEqual(parseDuration('P1W'), { days: 7, ms: 0 });
  assert.deepEqual(parseDuration('P1DT2H'), { days: 1, ms: 7_200_000 });
  assert.equal(parseDuration('1 hour'), null);
  assert.equal(parseDateValue('20271301T000000'), null);
  assert.equal(parseRrule('FREQ=HOURLY').unsupported, true);
  assert.equal(parseRrule('FREQ=WEEKLY;BYWEEKNO=3').unsupported, true);
  const rule = parseRrule('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=3');
  const got = [...expandWall(rule, { year: 2027, month: 1, day: 29, hour: 17, minute: 0 })].map((p) => `${p.year}-${p.month}-${p.day}`);
  assert.deepEqual(got, ['2027-1-29', '2027-2-26', '2027-3-31'], 'last weekday of the month');
  const second = parseRrule('FREQ=MONTHLY;BYDAY=2WE;COUNT=2');
  assert.deepEqual([...expandWall(second, { year: 2027, month: 1, day: 13, hour: 9, minute: 0 })].map((p) => `${p.month}-${p.day}`), ['1-13', '2-10']);
  const monthEnd = parseRrule('FREQ=MONTHLY;COUNT=3');
  assert.deepEqual([...expandWall(monthEnd, { year: 2027, month: 1, day: 31, hour: 9, minute: 0 })].map((p) => `${p.month}-${p.day}`), ['1-31', '3-31', '5-31'], 'months without a 31st are skipped');
});
