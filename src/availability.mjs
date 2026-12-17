// The owner's availability as the rest of the code sees it: the values saved on the owner page if there are any,
// otherwise the ones from profile.md. Saved values live in one table item (CONFIG / AVAILABILITY) and are read
// through a short cache, so a save reaches visitors within the cache time without a redeploy.

import { isTimeZone } from './validate.mjs';
import { weeklyRanges } from './slots.mjs';

const DAY = 86_400_000;
export const LIMITS = Object.freeze({
  meetingMinutes: [15, 120], bufferMinutes: [0, 60], noticeHours: [0, 168], horizonDays: [1, 60], maxPerDay: [1, 10],
  rangesPerDay: 6, daysOffEntries: 100, daysOffSpanDays: 366,
});

const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);
function dateMs(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return NaN;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) && ymd(t) === s ? t : NaN; // rejects 2027-02-30, which Date.parse rolls over
}

// ["2026-12-24..2027-01-01", "2027-02-14"] -> Set of dates. Invalid entries are skipped (validate first).
export function expandDaysOff(entries = []) {
  const out = new Set();
  for (const entry of entries) {
    const [a, b = a] = String(entry).split('..');
    const from = dateMs(a);
    const to = dateMs(b);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from || to - from > LIMITS.daysOffSpanDays * DAY) continue;
    for (let t = from; t <= to; t += DAY) out.add(ymd(t));
  }
  return out;
}

// Set of dates -> sorted list with runs of consecutive days written as ranges.
export function compactDates(dates) {
  const sorted = [...dates].sort();
  const out = [];
  let start = null;
  let prev = null;
  for (const d of sorted) {
    if (prev && dateMs(d) - dateMs(prev) === DAY) { prev = d; continue; }
    if (start) out.push(start === prev ? start : `${start}..${prev}`);
    start = d;
    prev = d;
  }
  if (start) out.push(start === prev ? start : `${start}..${prev}`);
  return out;
}

export function meetingFromProfile(link) {
  if (link === 'jitsi') return { type: 'jitsi', url: '' };
  if (link) return { type: 'link', url: link };
  return { type: 'none', url: '' };
}

export function settingsFromProfile(profileSettings) {
  const a = profileSettings.availability;
  return {
    meeting: meetingFromProfile(profileSettings.meetingLink),
    timeZone: a.timeZone,
    weekly: weeklyRanges(a).map((ranges) => ranges.map(([s, e]) => [s, e])),
    meetingMinutes: a.meetingMinutes,
    bufferMinutes: a.bufferMinutes,
    noticeHours: a.noticeHours,
    horizonDays: a.horizonDays,
    maxPerDay: a.maxPerDay,
    bookings: Boolean(profileSettings.bookings),
    daysOff: compactDates(a.daysOff || []),
  };
}

function mergeRanges(ranges) {
  const sorted = ranges.map(([s, e]) => [s, e]).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push(r);
  }
  return out;
}

// Checks owner-page input and returns clean settings, or a list of problems in plain words.
export function validateSettings(input) {
  const errors = [];
  const s = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const out = {};

  out.timeZone = typeof s.timeZone === 'string' && isTimeZone(s.timeZone) ? s.timeZone : null;
  if (!out.timeZone) errors.push('Choose a time zone from the list.');

  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  if (!Array.isArray(s.weekly) || s.weekly.length !== 7) {
    errors.push('Hours must list all seven days.');
    out.weekly = [[], [], [], [], [], [], []];
  } else {
    out.weekly = s.weekly.map((ranges, day) => {
      if (!Array.isArray(ranges)) { errors.push(`${dayNames[day]}: hours are missing.`); return []; }
      if (ranges.length > LIMITS.rangesPerDay) errors.push(`${dayNames[day]}: at most ${LIMITS.rangesPerDay} time ranges.`);
      const good = [];
      for (const r of ranges.slice(0, LIMITS.rangesPerDay)) {
        const [a, b] = Array.isArray(r) ? r : [];
        if (!Number.isInteger(a) || !Number.isInteger(b) || a % 5 || b % 5 || a < 0 || b > 1440 || a >= b) {
          errors.push(`${dayNames[day]}: each range needs a start before its end, in 5-minute steps.`);
          continue;
        }
        good.push([a, b]);
      }
      return mergeRanges(good);
    });
  }

  for (const [key, [min, max]] of Object.entries(LIMITS).filter(([, v]) => Array.isArray(v))) {
    const n = s[key];
    if (!Number.isInteger(n) || n < min || n > max) {
      errors.push(`${key} must be a whole number from ${min} to ${max}.`);
      out[key] = min;
    } else out[key] = n;
  }
  if (out.meetingMinutes % 5) errors.push('meetingMinutes must be in 5-minute steps.');

  out.bookings = s.bookings !== false;

  const m = s.meeting && typeof s.meeting === 'object' ? s.meeting : { type: 'none' };
  if (m.type === 'jitsi' || m.type === 'none') out.meeting = { type: m.type, url: '' };
  else if (m.type === 'link') {
    let url = '';
    try { const u = new URL(String(m.url || '').trim()); if (u.protocol === 'https:' && u.href.length <= 300) url = u.href; } catch { url = ''; }
    if (!url) errors.push('Meeting link: enter a full address that starts with https://.');
    out.meeting = { type: 'link', url };
  } else {
    errors.push('Meeting link: choose one of the options.');
    out.meeting = { type: 'none', url: '' };
  }

  const entries = Array.isArray(s.daysOff) ? s.daysOff : [];
  if (entries.length > LIMITS.daysOffEntries) errors.push(`At most ${LIMITS.daysOffEntries} days-off entries.`);
  const clean = [];
  for (const entry of entries.slice(0, LIMITS.daysOffEntries)) {
    const [a, b = a] = String(entry).split('..');
    const from = dateMs(a);
    const to = dateMs(b);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from || to - from > LIMITS.daysOffSpanDays * DAY) {
      errors.push(`Days off: "${String(entry).slice(0, 30)}" should be a date or a range of up to a year.`);
      continue;
    }
    clean.push(a === b ? a : `${a}..${b}`);
  }
  out.daysOff = compactDates(expandDaysOff(clean));

  return { settings: out, errors };
}

// Settings -> the rules object the slot engine takes.
export function rulesOf(settings) {
  return {
    timeZone: settings.timeZone,
    weekly: settings.weekly,
    daysOff: expandDaysOff(settings.daysOff),
    meetingMinutes: settings.meetingMinutes,
    bufferMinutes: settings.bufferMinutes,
    noticeHours: settings.noticeHours,
    horizonDays: settings.horizonDays,
    maxPerDay: settings.maxPerDay,
  };
}

export function createAvailability({ store, profileSettings, cacheMs = 30_000, clock = () => Date.now(), log = console }) {
  const fromProfile = settingsFromProfile(profileSettings);
  const profileView = { settings: fromProfile, source: 'profile', rules: rulesOf(fromProfile), bookings: fromProfile.bookings, meeting: fromProfile.meeting };
  let cache = { at: -Infinity, value: null };

  async function current() {
    const now = clock();
    if (cache.value && now - cache.at < cacheMs) return cache.value;
    let value = profileView;
    try {
      const item = await store.get('CONFIG', 'AVAILABILITY');
      if (item?.settings) {
        const raw = JSON.parse(item.settings);
        if (!raw.meeting) raw.meeting = fromProfile.meeting; // saved before the meeting-link setting existed
        const { settings, errors } = validateSettings(raw);
        if (errors.length) log.warn?.(JSON.stringify({ event: 'saved_settings_invalid', errors: errors.length }));
        else value = { settings, source: 'page', rules: rulesOf(settings), bookings: settings.bookings, meeting: settings.meeting, savedAt: item.savedAt };
      }
    } catch (err) {
      log.error?.(JSON.stringify({ event: 'settings_read_failed', error: err?.name || String(err) }));
      if (cache.value) return cache.value;
    }
    cache = { at: now, value };
    return value;
  }

  return {
    profile: fromProfile,
    current,
    invalidate() { cache = { at: -Infinity, value: null }; },
    async save(input) {
      const { settings, errors } = validateSettings(input);
      if (errors.length) return { errors };
      await store.put({ pk: 'CONFIG', sk: 'AVAILABILITY', settings: JSON.stringify(settings), savedAt: new Date(clock()).toISOString() });
      cache = { at: -Infinity, value: null };
      return { settings, errors: [] };
    },
    async reset() {
      await store.delete('CONFIG', 'AVAILABILITY');
      cache = { at: -Infinity, value: null };
      return fromProfile;
    },
  };
}
