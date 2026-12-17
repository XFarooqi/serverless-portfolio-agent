// Open meeting times from the owner's rules, computed in code (never by the model).
// Uses only Intl (full ICU ships with Node.js on Lambda), so any IANA time zone works, DST included.

const MINUTE = 60_000;
const DAY = 86_400_000;

const partsCache = new Map();
function partsFormatter(timeZone) {
  let f = partsCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', weekday: 'short',
    });
    partsCache.set(timeZone, f);
  }
  return f;
}

// Wall-clock parts of an instant in a zone.
export function zonedParts(ms, timeZone) {
  const p = Object.fromEntries(partsFormatter(timeZone).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return {
    year: Number(p.year), month: Number(p.month), day: Number(p.day),
    hour: Number(p.hour), minute: Number(p.minute),
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday),
  };
}

// Offset of the zone from UTC at an instant, in minutes (e.g. +60 for CET in winter).
export function offsetMinutes(ms, timeZone) {
  const p = zonedParts(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return Math.round((asUtc - Math.floor(ms / MINUTE) * MINUTE) / MINUTE);
}

// The UTC instant for a wall-clock time in a zone. Returns null when that wall time doesn't exist (the hour
// skipped when clocks go forward). When it happens twice (clocks go back), returns the first occurrence.
export function zonedTimeToUtc({ year, month, day, hour, minute }, timeZone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const candidates = new Set();
  for (const probe of [guess - 12 * 3600_000, guess, guess + 12 * 3600_000]) {
    candidates.add(guess - offsetMinutes(probe, timeZone) * MINUTE);
  }
  const matches = [...candidates].filter((t) => {
    const p = zonedParts(t, timeZone);
    return p.year === year && p.month === month && p.day === day && p.hour === hour && p.minute === minute;
  });
  return matches.length ? Math.min(...matches) : null;
}

export const timeIdOf = (ms) => new Date(ms).toISOString().slice(0, 16) + 'Z';
export const msOfTimeId = (id) => Date.parse(id.replace('Z', ':00Z'));

function addDays({ year, month, day }, n) {
  const d = new Date(Date.UTC(year, month - 1, day) + n * DAY);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), weekday: d.getUTCDay() };
}

const labelCache = new Map();
export function formatTime(ms, timeZone, locale = 'en-US', { zoneName = false } = {}) {
  const key = `${timeZone}|${locale}|${zoneName}`;
  let f = labelCache.get(key);
  if (!f) {
    let loc = locale;
    try { new Intl.DateTimeFormat(loc); } catch { loc = 'en-US'; }
    f = new Intl.DateTimeFormat(loc, {
      timeZone, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
      ...(zoneName ? { timeZoneName: 'short' } : {}),
    });
    labelCache.set(key, f);
  }
  return f.format(new Date(ms));
}

export function zoneLabel(timeZone, ms = Date.now()) {
  const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' })
    .formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value;
  return name ? `${timeZone} (${name})` : timeZone;
}

// The owner's week as ranges per weekday (index 0 = Sunday), each [startMinute, endMinute] of the wall clock.
// Rules from profile.md have one `hours` range on each of `days`; rules saved on the owner page have `weekly`.
export function weeklyRanges(rules) {
  if (Array.isArray(rules.weekly) && rules.weekly.length === 7) return rules.weekly;
  const week = [[], [], [], [], [], [], []];
  for (const d of rules.days || []) week[d] = [[rules.hours.start, rules.hours.end]];
  return week;
}

// Every open start time (UTC ms) under the rules, in order.
// rules: { timeZone, weekly | (days[0-6], hours {start, end}), daysOff: Set('YYYY-MM-DD'), meetingMinutes,
//          bufferMinutes, noticeHours, horizonDays, maxPerDay }
// bookings: [{ startMs, endMs }] count towards maxPerDay; busy: [{ startMs, endMs }] from the owner's calendars
// only block. Both are widened by the buffer.
export function allOpenTimes(rules, { now, bookings = [], busy = [] }) {
  const tz = rules.timeZone;
  const len = rules.meetingMinutes * MINUTE;
  const buf = rules.bufferMinutes * MINUTE;
  const earliest = now + rules.noticeHours * 3600_000;
  const latest = now + rules.horizonDays * DAY;
  const today = zonedParts(now, tz);
  const week = weeklyRanges(rules);
  const perDay = new Map();
  for (const b of bookings) {
    const p = zonedParts(b.startMs, tz);
    const k = `${p.year}-${p.month}-${p.day}`;
    perDay.set(k, (perDay.get(k) || 0) + 1);
  }
  const blockers = [...bookings, ...busy].filter((b) => b.endMs + buf > earliest && b.startMs - buf < latest + len);
  const step = rules.meetingMinutes + rules.bufferMinutes;

  const out = [];
  for (let i = 0; i <= rules.horizonDays; i++) {
    const date = addDays(today, i);
    const ranges = week[date.weekday];
    if (!ranges || !ranges.length) continue;
    const ymd = `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;
    if (rules.daysOff && rules.daysOff.has(ymd)) continue;
    if ((perDay.get(`${date.year}-${date.month}-${date.day}`) || 0) >= rules.maxPerDay) continue;
    for (const [from, to] of ranges) {
      for (let m = from; m + rules.meetingMinutes <= to; m += step) {
        const start = zonedTimeToUtc({ ...date, hour: Math.floor(m / 60), minute: m % 60 }, tz);
        if (start === null || start < earliest || start > latest) continue;
        const end = start + len;
        if (blockers.some((b) => start < b.endMs + buf && end + buf > b.startMs)) continue;
        if (out.length && start <= out[out.length - 1]) continue; // overlapping ranges or a repeated hour
        out.push(start);
      }
    }
  }
  return out;
}

// What the visitor sees: a few times spread across days, labelled in their zone and the owner's.
export function openTimesForVisitor(rules, {
  now, bookings = [], busy = [], visitorTimeZone, locale = 'en-US', fromMs, partOfDay = 'any', maxResults = 6, maxPerDay = 3,
}) {
  const vtz = visitorTimeZone || rules.timeZone;
  const picked = [];
  const countByDay = new Map();
  for (const start of allOpenTimes(rules, { now, bookings, busy })) {
    if (fromMs && start < fromMs) continue;
    const vp = zonedParts(start, vtz);
    if (partOfDay === 'morning' && vp.hour >= 12) continue;
    if (partOfDay === 'afternoon' && vp.hour < 12) continue;
    const dayKey = `${vp.year}-${vp.month}-${vp.day}`;
    if ((countByDay.get(dayKey) || 0) >= maxPerDay) continue;
    countByDay.set(dayKey, (countByDay.get(dayKey) || 0) + 1);
    picked.push({
      id: timeIdOf(start),
      startMs: start,
      label: formatTime(start, vtz, locale),
      ownerLabel: formatTime(start, rules.timeZone, locale, { zoneName: true }),
    });
    if (picked.length >= maxResults) break;
  }
  return picked;
}

// Start of a visitor's calendar day (YYYY-MM-DD) as a UTC instant.
export function startOfLocalDay(dateString, timeZone) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateString || ''));
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  for (const minute of [0, 30, 60, 90, 120]) {
    const t = zonedTimeToUtc({ year, month, day, hour: Math.floor(minute / 60), minute: minute % 60 }, timeZone);
    if (t !== null) return t;
  }
  return null;
}

// True if a meeting starting at startMs fits the rules' hours on a day that isn't off (used to flag bookings that
// fall outside hours the owner just changed).
export function insideHours(rules, startMs, minutes) {
  const p = zonedParts(startMs, rules.timeZone);
  const ymd = `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  if (rules.daysOff && rules.daysOff.has(ymd)) return false;
  const m = p.hour * 60 + p.minute;
  return (weeklyRanges(rules)[p.weekday] || []).some(([from, to]) => m >= from && m + minutes <= to);
}
