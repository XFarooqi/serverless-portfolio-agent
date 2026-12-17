#!/usr/bin/env node
// Checks a profile file before deploying: node scripts/check-profile.mjs [--strict] profile.md
import { readFileSync } from 'node:fs';
import { parseProfile } from '../src/profile.mjs';

const args = process.argv.slice(2);
const strict = args.includes('--strict');
const file = args.find((a) => !a.startsWith('--')) || 'profile.md';

let text;
try {
  text = readFileSync(file, 'utf8');
} catch {
  console.error(`Can't read ${file}.`);
  process.exit(1);
}

const { settings, body, errors, warnings } = parseProfile(text, { strict });
for (const w of warnings) console.log(`Note: ${w}`);
if (errors.length) {
  console.error(`${file} needs a fix:`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
const a = settings.availability;
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const days = a.days.map((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]).join(', ');
console.log(`${file} is OK: ${settings.name}, ${body.length} characters of profile text.`);
console.log(settings.bookings
  ? `Bookings: ${days} ${hhmm(a.hours.start)}-${hhmm(a.hours.end)} ${a.timeZone}, ${a.meetingMinutes}-minute meetings, up to ${a.maxPerDay} a day, ${a.noticeHours} h notice, ${a.horizonDays} days ahead.`
  : 'Bookings: off.');
