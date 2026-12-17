// Reads an iCalendar file (RFC 5545) and returns only the busy periods that overlap a window. It keeps start,
// end and free/busy status; titles, descriptions, attendees and locations are never kept.
// What it understands is listed in specs/002-booking-calendar/contracts/ical-support.md.

import { WINDOWS_ZONES } from './windows-zones.mjs';
import { zonedTimeToUtc, offsetMinutes } from './slots.mjs';

const MINUTE = 60_000;
const DAY = 86_400_000;
const MAX_PERIODS = 2000;
const MAX_STEPS = 3000;
const WEEKDAYS = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
const UNSUPPORTED_PARTS = ['BYYEARDAY', 'BYWEEKNO', 'BYHOUR', 'BYMINUTE', 'BYSECOND'];

// ---- lines and properties ------------------------------------------------------------------------------

export function unfold(text) {
  const out = [];
  for (const raw of String(text).split(/\r\n|\n|\r/)) {
    if ((raw.startsWith(' ') || raw.startsWith('\t')) && out.length) out[out.length - 1] += raw.slice(1);
    else if (raw.length) out.push(raw);
  }
  return out;
}

export function parseLine(line) {
  let i = 0;
  let quoted = false;
  let colon = -1;
  for (; i < line.length; i++) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    else if (c === ':' && !quoted) { colon = i; break; }
  }
  if (colon < 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const parts = [];
  let cur = '';
  quoted = false;
  for (const c of head) {
    if (c === '"') { quoted = !quoted; continue; }
    if (c === ';' && !quoted) { parts.push(cur); cur = ''; } else cur += c;
  }
  parts.push(cur);
  const name = parts.shift().toUpperCase();
  const params = {};
  for (const p of parts) {
    const eq = p.indexOf('=');
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1);
  }
  return { name, params, value };
}

// ---- dates ---------------------------------------------------------------------------------------------

// '20270204T100000Z' | '20270204T100000' | '20270204' -> wall-clock parts.
export function parseDateValue(value, params = {}) {
  const v = String(value).trim();
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(v);
  if (!m) return null;
  const isDate = !m[4] || params.VALUE === 'DATE';
  const p = {
    year: Number(m[1]), month: Number(m[2]), day: Number(m[3]),
    hour: isDate ? 0 : Number(m[4]), minute: isDate ? 0 : Number(m[5]), second: isDate ? 0 : Number(m[6]),
    date: isDate, utc: Boolean(m[7]), tzid: params.TZID,
  };
  if (p.month < 1 || p.month > 12 || p.day < 1 || p.day > 31 || p.hour > 23 || p.minute > 59) return null;
  return p;
}

// 'P1D', 'PT1H30M', 'P1W', '-PT15M' -> { ms, days } (days separately, because whole days follow the wall clock)
export function parseDuration(value) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(value).trim());
  if (!m) return null;
  const sign = m[1] === '-' ? -1 : 1;
  const days = (Number(m[2] || 0) * 7 + Number(m[3] || 0)) * sign;
  const ms = ((Number(m[4] || 0) * 60 + Number(m[5] || 0)) * 60 + Number(m[6] || 0)) * 1000 * sign;
  return { days, ms };
}

const isIana = (tz) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } };
const wallUtc = (p) => Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second || 0);
const partsOfUtcMs = (ms) => {
  const d = new Date(ms);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds() };
};

// A wall time in an IANA zone to UTC. Times skipped by a forward clock change use the offset from before it
// (RFC 5545 3.3.5).
function ianaToUtc(p, tz) {
  const exact = zonedTimeToUtc(p, tz);
  if (exact !== null) return exact + (p.second || 0) * 1000;
  const guess = wallUtc(p);
  return guess - offsetMinutes(guess - 6 * 3_600_000, tz) * MINUTE;
}

// ---- VTIMEZONE ----------------------------------------------------------------------------------------

const offsetOf = (s) => {
  const m = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(String(s || '').trim());
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : null;
};

// Offsets in force for a custom VTIMEZONE: list of { atMs (UTC onset), to (minutes) }, sorted, for a year range.
function vtimezoneTransitions(vtz, fromYear, toYear) {
  const out = [];
  for (const obs of vtz.observances) {
    const start = obs.dtstart;
    const from = obs.from;
    const to = obs.to;
    if (!start || from === null || to === null) continue;
    const onsets = [];
    if (obs.rrule) {
      const rule = parseRrule(obs.rrule);
      if (rule && !rule.unsupported) {
        for (const p of expandWall(rule, start, { untilYear: toYear, fromYear, ceilingWallMs: Date.UTC(toYear + 1, 0, 1) })) onsets.push(p);
      }
    } else {
      onsets.push(start);
    }
    for (const rd of obs.rdates) onsets.push(rd);
    for (const p of onsets) out.push({ atMs: wallUtc(p) - from * MINUTE, to });
  }
  return out.sort((a, b) => a.atMs - b.atMs);
}

function makeVtimezoneToUtc(vtz) {
  const cache = new Map();
  const transitionsFor = (year) => {
    if (!cache.has(year)) cache.set(year, vtimezoneTransitions(vtz, year - 1, year + 1));
    return cache.get(year);
  };
  const offsetAt = (ms, year) => {
    const tr = transitionsFor(year);
    let off = tr.length ? tr[0].to : 0;
    for (const t of tr) { if (t.atMs <= ms) off = t.to; else break; }
    return off;
  };
  return (p) => {
    const guess = wallUtc(p);
    const candidates = [...new Set(transitionsFor(p.year).map((t) => t.to))];
    for (const off of candidates) {
      const ms = guess - off * MINUTE;
      if (offsetAt(ms, p.year) === off) return ms;
    }
    return guess - offsetAt(guess - 6 * 3_600_000, p.year) * MINUTE;
  };
}

// ---- recurrence rules ---------------------------------------------------------------------------------

export function parseRrule(value) {
  const rule = { freq: null, interval: 1, count: null, until: null, byday: [], bymonthday: [], bymonth: [], bysetpos: [], wkst: 1, unsupported: false };
  for (const part of String(value).split(';')) {
    const [k, v = ''] = part.split('=');
    const key = k.toUpperCase();
    const list = v.split(',').filter(Boolean);
    if (key === 'FREQ') rule.freq = v.toUpperCase();
    else if (key === 'INTERVAL') rule.interval = Math.max(1, Number(v) || 1);
    else if (key === 'COUNT') rule.count = Math.max(0, Number(v) || 0);
    else if (key === 'UNTIL') rule.until = parseDateValue(v);
    else if (key === 'BYDAY') {
      for (const d of list) {
        const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/i.exec(d.trim());
        if (m) rule.byday.push({ n: m[1] ? Number(m[1]) : 0, wd: WEEKDAYS[m[2].toUpperCase()] });
        else rule.unsupported = true;
      }
    } else if (key === 'BYMONTHDAY') rule.bymonthday = list.map(Number).filter((n) => n && Math.abs(n) <= 31);
    else if (key === 'BYMONTH') rule.bymonth = list.map(Number).filter((n) => n >= 1 && n <= 12);
    else if (key === 'BYSETPOS') rule.bysetpos = list.map(Number).filter((n) => n && Math.abs(n) <= 366);
    else if (key === 'WKST') rule.wkst = WEEKDAYS[v.toUpperCase()] ?? 1;
    else if (UNSUPPORTED_PARTS.includes(key)) rule.unsupported = true;
  }
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(rule.freq)) rule.unsupported = true;
  return rule;
}

const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const weekdayOf = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();

// Days of one month matching BYDAY (with ordinals counted inside the month) and/or BYMONTHDAY.
function monthDays(rule, y, m, defaultDay) {
  const len = daysInMonth(y, m);
  let days;
  if (rule.bymonthday.length) {
    days = rule.bymonthday.map((n) => (n > 0 ? n : len + n + 1)).filter((d) => d >= 1 && d <= len);
  } else if (!rule.byday.length) {
    days = defaultDay <= len ? [defaultDay] : [];
  } else {
    days = Array.from({ length: len }, (_, i) => i + 1);
  }
  if (rule.byday.length) {
    days = days.filter((d) => rule.byday.some(({ n, wd }) => {
      if (weekdayOf(y, m, d) !== wd) return false;
      if (!n) return true;
      const nth = Math.floor((d - 1) / 7) + 1;
      const nthFromEnd = -(Math.floor((len - d) / 7) + 1);
      return n === nth || n === nthFromEnd;
    }));
  }
  return [...new Set(days)].sort((a, b) => a - b);
}

function applySetpos(list, setpos) {
  if (!setpos.length) return list;
  const picked = setpos.map((n) => (n > 0 ? list[n - 1] : list[list.length + n])).filter((x) => x !== undefined);
  return [...new Set(picked)].sort((a, b) => wallUtc(a) - wallUtc(b));
}

// Occurrence start wall times of a rule from dtstart, in order. Stops at COUNT, UNTIL, a wall-time ceiling or
// MAX_STEPS periods. `skipTo` (wall ms) lets rules without COUNT jump close to the window first.
export function* expandWall(rule, start, { ceilingWallMs = Infinity, skipToWallMs = -Infinity, untilYear = Infinity, fromYear = -Infinity } = {}) {
  const time = { hour: start.hour, minute: start.minute, second: start.second || 0 };
  const startMs = wallUtc(start);
  const untilWallMs = rule.until ? wallUtc(rule.until) + (rule.until.date ? DAY - 1 : 0) : Infinity;
  let emitted = 0;
  let periodIndex = 0;

  if (rule.count === null && skipToWallMs > startMs) {
    if (rule.freq === 'DAILY') periodIndex = Math.max(0, Math.floor((skipToWallMs - startMs) / (rule.interval * DAY)) - 1);
    else if (rule.freq === 'WEEKLY') periodIndex = Math.max(0, Math.floor((skipToWallMs - startMs) / (rule.interval * 7 * DAY)) - 1);
    else if (rule.freq === 'MONTHLY') {
      const s = partsOfUtcMs(skipToWallMs);
      periodIndex = Math.max(0, Math.floor(((s.year - start.year) * 12 + (s.month - start.month)) / rule.interval) - 1);
    } else if (rule.freq === 'YEARLY') {
      periodIndex = Math.max(0, Math.floor((partsOfUtcMs(skipToWallMs).year - start.year) / rule.interval) - 1);
    }
  }
  if (rule.freq === 'YEARLY' && fromYear > start.year) periodIndex = Math.max(periodIndex, Math.floor((fromYear - start.year) / rule.interval));

  for (let steps = 0; steps < MAX_STEPS; steps++, periodIndex++) {
    let candidates = [];
    if (rule.freq === 'DAILY') {
      const p = partsOfUtcMs(startMs + periodIndex * rule.interval * DAY);
      const ok = (!rule.bymonth.length || rule.bymonth.includes(p.month))
        && (!rule.bymonthday.length || monthDays({ ...rule, byday: [] }, p.year, p.month, p.day).includes(p.day))
        && (!rule.byday.length || rule.byday.some((b) => b.wd === weekdayOf(p.year, p.month, p.day)));
      if (ok) candidates.push({ year: p.year, month: p.month, day: p.day });
    } else if (rule.freq === 'WEEKLY') {
      const startDow = weekdayOf(start.year, start.month, start.day);
      const weekStartMs = Date.UTC(start.year, start.month - 1, start.day) - ((startDow - rule.wkst + 7) % 7) * DAY + periodIndex * rule.interval * 7 * DAY;
      const days = rule.byday.length ? rule.byday.map((b) => b.wd) : [startDow];
      for (let i = 0; i < 7; i++) {
        const p = partsOfUtcMs(weekStartMs + i * DAY);
        if (days.includes(weekdayOf(p.year, p.month, p.day)) && (!rule.bymonth.length || rule.bymonth.includes(p.month))) {
          candidates.push({ year: p.year, month: p.month, day: p.day });
        }
      }
    } else if (rule.freq === 'MONTHLY') {
      const total = (start.month - 1) + periodIndex * rule.interval;
      const y = start.year + Math.floor(total / 12);
      const m = (total % 12) + 1;
      if (!rule.bymonth.length || rule.bymonth.includes(m)) {
        candidates = monthDays(rule, y, m, start.day).map((d) => ({ year: y, month: m, day: d }));
      }
    } else if (rule.freq === 'YEARLY') {
      const y = start.year + periodIndex * rule.interval;
      if (y > untilYear) return;
      if (!rule.bymonth.length && !rule.bymonthday.length && rule.byday.some((b) => b.n)) {
        // Ordinal weekdays counted across the whole year, e.g. BYDAY=20MO (rare).
        for (const { n, wd } of rule.byday) {
          const all = [];
          for (let t = Date.UTC(y, 0, 1); t < Date.UTC(y + 1, 0, 1); t += DAY) {
            const p = partsOfUtcMs(t);
            if (weekdayOf(p.year, p.month, p.day) === wd) all.push({ year: p.year, month: p.month, day: p.day });
          }
          const pick = n ? [all[n > 0 ? n - 1 : all.length + n]] : all;
          candidates.push(...pick.filter(Boolean));
        }
      } else {
        // BYMONTH lists the months; BYDAY or BYMONTHDAY alone apply to every month; no BY* parts: DTSTART's date.
        const months = rule.bymonth.length ? rule.bymonth
          : (rule.byday.length || rule.bymonthday.length ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] : [start.month]);
        for (const m of [...months].sort((a, b) => a - b)) {
          candidates.push(...monthDays(rule, y, m, start.day).map((d) => ({ year: y, month: m, day: d })));
        }
      }
    }
    candidates = candidates.map((c) => ({ ...c, ...time })).sort((a, b) => wallUtc(a) - wallUtc(b));
    candidates = applySetpos(candidates, rule.bysetpos);
    for (const c of candidates) {
      const w = wallUtc(c);
      if (w < startMs) continue;
      if (w > untilWallMs) return;
      if (rule.count !== null && emitted >= rule.count) return;
      if (w > ceilingWallMs) return;
      emitted++;
      yield c;
    }
    // A period's first day past the ceiling ends the expansion even when nothing matched.
    const periodStartWall = rule.freq === 'DAILY' ? startMs + periodIndex * rule.interval * DAY
      : rule.freq === 'WEEKLY' ? startMs + periodIndex * rule.interval * 7 * DAY
        : rule.freq === 'MONTHLY' ? Date.UTC(start.year, start.month - 1 + periodIndex * rule.interval, 1)
          : Date.UTC(start.year + periodIndex * rule.interval, 0, 1);
    if (periodStartWall > ceilingWallMs + 31 * DAY) return;
  }
}

// ---- the reader ---------------------------------------------------------------------------------------

function components(lines) {
  const events = [];
  const zones = new Map();
  const stack = [];
  let ev = null;
  let tz = null;
  let obs = null;
  for (const line of lines) {
    const p = parseLine(line);
    if (!p) continue;
    if (p.name === 'BEGIN') {
      const what = p.value.toUpperCase();
      stack.push(what);
      if (what === 'VEVENT' && stack.length === 2) ev = { props: {}, exdates: [], rdates: [] };
      else if (what === 'VTIMEZONE') tz = { id: null, observances: [] };
      else if (tz && (what === 'STANDARD' || what === 'DAYLIGHT')) obs = { dtstart: null, from: null, to: null, rrule: null, rdates: [] };
      continue;
    }
    if (p.name === 'END') {
      const what = stack.pop();
      if (what === 'VEVENT' && ev) { events.push(ev); ev = null; } else if ((what === 'STANDARD' || what === 'DAYLIGHT') && tz && obs) { tz.observances.push(obs); obs = null; } else if (what === 'VTIMEZONE' && tz) { if (tz.id) zones.set(tz.id, tz); tz = null; }
      continue;
    }
    const inside = stack[stack.length - 1];
    if (ev && inside === 'VEVENT') {
      if (p.name === 'EXDATE') ev.exdates.push(p);
      else if (p.name === 'RDATE') ev.rdates.push(p);
      else if (['DTSTART', 'DTEND', 'DURATION', 'RRULE', 'RECURRENCE-ID', 'UID', 'STATUS', 'TRANSP', 'X-MICROSOFT-CDO-BUSYSTATUS'].includes(p.name)) ev.props[p.name] = p;
    } else if (obs) {
      if (p.name === 'DTSTART') obs.dtstart = parseDateValue(p.value);
      else if (p.name === 'TZOFFSETFROM') obs.from = offsetOf(p.value);
      else if (p.name === 'TZOFFSETTO') obs.to = offsetOf(p.value);
      else if (p.name === 'RRULE') obs.rrule = p.value;
      else if (p.name === 'RDATE') for (const v of p.value.split(',')) { const d = parseDateValue(v); if (d) obs.rdates.push(d); }
    } else if (tz && inside === 'VTIMEZONE' && p.name === 'TZID') {
      tz.id = p.value;
    }
  }
  return { events, zones };
}

function isBusy(props) {
  if ((props.STATUS?.value || '').toUpperCase() === 'CANCELLED') return false;
  const ms = props['X-MICROSOFT-CDO-BUSYSTATUS']?.value?.toUpperCase();
  if (ms) return !['FREE', 'WORKINGELSEWHERE'].includes(ms);
  return (props.TRANSP?.value || 'OPAQUE').toUpperCase() !== 'TRANSPARENT';
}

// text: the file; ownerTimeZone: for floating times and all-day dates; window: { fromMs, toMs }.
// Returns { periods: [[startMs, endMs]], counts: { events, busy, unreadable } } or { error }.
export function busyPeriods(text, { ownerTimeZone, fromMs, toMs }) {
  if (!/^\s*BEGIN:VCALENDAR/i.test(String(text).slice(0, 200))) return { error: 'not_icalendar' };
  const { events, zones } = components(unfold(text));
  let unreadable = 0;
  const zoneCache = new Map();

  // Converts parsed wall time to UTC ms with the zone rules; null if the zone is unknown (counted once per event).
  function resolver(tzid) {
    const key = tzid || '';
    if (zoneCache.has(key)) return zoneCache.get(key);
    let r;
    if (!tzid) r = { toUtc: (p) => ianaToUtc(p, ownerTimeZone), known: true, iana: ownerTimeZone };
    else {
      const clean = tzid.replace(/^"|"$/g, '');
      const tail = clean.split('/').slice(-2).join('/');
      const iana = isIana(clean) ? clean : WINDOWS_ZONES[clean] || (isIana(tail) ? tail : null);
      if (iana) r = { toUtc: (p) => ianaToUtc(p, iana), known: true, iana };
      else if (zones.has(clean) || zones.has(tzid)) r = { toUtc: makeVtimezoneToUtc(zones.get(clean) || zones.get(tzid)), known: true };
      else r = { toUtc: (p) => ianaToUtc(p, ownerTimeZone), known: false };
    }
    zoneCache.set(key, r);
    return r;
  }
  const toUtc = (p) => (p.utc ? wallUtc(p) : resolver(p.tzid).toUtc(p));
  const dayStart = (y, m, d) => ianaToUtc({ year: y, month: m, day: d, hour: 0, minute: 0 }, ownerTimeZone);

  const overrides = new Map(); // uid -> Set of recurrence-id instants that were replaced
  for (const ev of events) {
    const rid = ev.props['RECURRENCE-ID'];
    const uid = ev.props.UID?.value;
    if (!rid || !uid) continue;
    const p = parseDateValue(rid.value, rid.params);
    if (!p) continue;
    if (!overrides.has(uid)) overrides.set(uid, new Set());
    overrides.get(uid).add(p.date ? `D${p.year}-${p.month}-${p.day}` : toUtc(p));
  }

  const raw = [];
  let busyCount = 0;
  for (const ev of events) {
    const props = ev.props;
    const start = props.DTSTART && parseDateValue(props.DTSTART.value, props.DTSTART.params);
    if (!start) { unreadable++; continue; }
    let flagged = false;
    const flag = () => { if (!flagged) { unreadable++; flagged = true; } };
    if (!start.utc && start.tzid && !start.date && !resolver(start.tzid).known) flag();
    if (!isBusy(props)) continue;

    // Length: whole days for date events, milliseconds otherwise.
    let lengthDays = 0;
    let lengthMs = 0;
    const end = props.DTEND && parseDateValue(props.DTEND.value, props.DTEND.params);
    const dur = props.DURATION && parseDuration(props.DURATION.value);
    if (start.date) {
      if (end) lengthDays = Math.round((Date.UTC(end.year, end.month - 1, end.day) - Date.UTC(start.year, start.month - 1, start.day)) / DAY);
      else if (dur) lengthDays = dur.days + Math.round(dur.ms / DAY);
      else lengthDays = 1;
      if (lengthDays <= 0) continue;
    } else {
      const s = toUtc(start);
      if (end) lengthMs = (end.date ? dayStart(end.year, end.month, end.day) : toUtc(end)) - s;
      else if (dur) lengthMs = dur.days * DAY + dur.ms;
      if (lengthMs <= 0) continue; // zero-length events are reminders
    }

    const uid = props.UID?.value;
    const replaced = props['RECURRENCE-ID'] ? null : overrides.get(uid);
    const startsOf = [];
    const pushStart = (p) => {
      if (p.date || start.date) startsOf.push({ date: true, year: p.year, month: p.month, day: p.day });
      else startsOf.push({ ...p, tzid: start.tzid, utc: start.utc });
    };

    const rruleProp = props.RRULE && !props['RECURRENCE-ID'] ? props.RRULE : null;
    if (rruleProp) {
      const rule = parseRrule(rruleProp.value);
      if (rule.unsupported) { flag(); pushStart(start); } else {
        if (rule.until && rule.until.utc && !start.utc && !start.date) {
          // UNTIL is in UTC but occurrences are wall times in the start's zone: compare on that wall clock.
          const u = wallUtc(rule.until);
          const zone = resolver(start.tzid).iana;
          rule.until = { ...partsOfUtcMs(zone ? u + offsetMinutes(u, zone) * MINUTE : u), date: false };
        }
        const margin = 2 * DAY + lengthDays * DAY + lengthMs;
        for (const p of expandWall(rule, start, { ceilingWallMs: toMs + 2 * DAY, skipToWallMs: fromMs - margin })) pushStart(p);
      }
    } else {
      pushStart(start);
    }
    for (const rd of ev.rdates) {
      if ((rd.params.VALUE || '').toUpperCase() === 'PERIOD') { flag(); continue; }
      for (const v of rd.value.split(',')) {
        const p = parseDateValue(v, { ...rd.params, TZID: rd.params.TZID || start.tzid });
        if (p) pushStart({ ...p, tzid: rd.params.TZID || start.tzid });
      }
    }
    const excluded = new Set();
    for (const ex of ev.exdates) {
      for (const v of ex.value.split(',')) {
        const p = parseDateValue(v, { ...ex.params });
        if (!p) continue;
        if (p.date) excluded.add(`D${p.year}-${p.month}-${p.day}`);
        else excluded.add(p.utc ? wallUtc(p) : resolver(ex.params.TZID || start.tzid).toUtc(p));
      }
    }

    for (const s of startsOf) {
      let from;
      let to;
      const dateKey = `D${s.year}-${s.month}-${s.day}`;
      if (s.date) {
        from = dayStart(s.year, s.month, s.day);
        const e = partsOfUtcMs(Date.UTC(s.year, s.month - 1, s.day) + lengthDays * DAY);
        to = dayStart(e.year, e.month, e.day);
      } else {
        from = s.utc ? wallUtc(s) : resolver(s.tzid).toUtc(s);
        to = from + lengthMs;
      }
      if (excluded.has(dateKey) || excluded.has(from)) continue;
      if (replaced && (replaced.has(from) || replaced.has(dateKey))) continue;
      if (to <= fromMs || from >= toMs) continue;
      busyCount++;
      raw.push([Math.max(from, fromMs), Math.min(to, toMs)]);
    }
  }

  raw.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const periods = [];
  for (const r of raw) {
    const last = periods[periods.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else periods.push([...r]);
  }
  if (periods.length > MAX_PERIODS) unreadable += periods.length - MAX_PERIODS;
  return { periods: periods.slice(0, MAX_PERIODS), counts: { events: events.length, busy: busyCount, unreadable } };
}
