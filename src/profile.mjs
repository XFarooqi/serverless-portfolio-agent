// The owner's profile file: a settings block between --- lines, then the public text the assistant answers
// from. The settings syntax is a tiny subset of YAML (key: value, and "- item" lists) so no library is needed.

export const EXAMPLE_MARKER = '<!-- replace this example -->';
export const BODY_MIN = 200;
export const BODY_MAX = 24000;

const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

function unquote(v) {
  const s = v.trim();
  if (s.length >= 2 && ((s[0] === '"' && s.at(-1) === '"') || (s[0] === "'" && s.at(-1) === "'"))) return s.slice(1, -1);
  return s;
}

export function splitProfile(text) {
  const src = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(src);
  if (!m) return { front: '', body: src.trim(), hasFront: false };
  return { front: m[1], body: m[2].trim(), hasFront: true };
}

export function parseFront(front) {
  const out = {};
  const errors = [];
  let listKey = null;
  front.split('\n').forEach((raw, i) => {
    const line = stripComment(raw).replace(/\s+$/, '');
    if (!line.trim()) return;
    const item = /^\s+-\s+(.*)$/.exec(line) || /^-\s+(.*)$/.exec(line);
    if (item) {
      if (!listKey) { errors.push(`settings line ${i + 1}: list item without a key above it`); return; }
      out[listKey].push(unquote(item[1]));
      return;
    }
    const kv = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/.exec(line);
    if (!kv) { errors.push(`settings line ${i + 1}: expected "key: value"`); return; }
    const [, key, value] = kv;
    if (value.trim() === '') { out[key] = []; listKey = key; } else { out[key] = unquote(value); listKey = null; }
  });
  return { values: out, errors };
}

const intIn = (values, key, def, min, max, errors) => {
  if (values[key] === undefined || values[key] === '') return def;
  const n = Number(values[key]);
  if (!Number.isInteger(n) || n < min || n > max) {
    errors.push(`${key} must be a whole number from ${min} to ${max}`);
    return def;
  }
  return n;
};

const isTz = (tz) => {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
};

const httpsUrl = (value) => {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch { return null; }
};

function parseDays(value, errors) {
  const parts = String(value || 'Mon, Tue, Wed, Thu, Fri').split(/[,\s]+/).filter(Boolean);
  const days = [];
  for (const p of parts) {
    const i = DAY_NAMES.indexOf(p.slice(0, 3).toLowerCase());
    if (i === -1) errors.push(`days: "${p}" isn't a day name (use Mon, Tue, ...)`);
    else if (!days.includes(i)) days.push(i);
  }
  return days.sort();
}

// "2026-12-24, 2026-12-31..2027-01-01" -> Set of YYYY-MM-DD dates (in the owner's time zone)
function parseDaysOff(value, errors) {
  const out = new Set();
  const raw = Array.isArray(value) ? value.join(',') : String(value || '');
  for (const part of raw.split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = /^(\d{4}-\d{2}-\d{2})(?:\s*\.\.\s*(\d{4}-\d{2}-\d{2}))?$/.exec(part);
    const from = m && Date.parse(`${m[1]}T00:00:00Z`);
    const to = m && Date.parse(`${m[2] || m[1]}T00:00:00Z`);
    if (!m || !Number.isFinite(from) || !Number.isFinite(to) || to < from || to - from > 366 * 86_400_000) {
      errors.push(`days_off: "${part}" should be a date like 2026-12-24 or a range like 2026-12-24..2027-01-02`);
      continue;
    }
    for (let t = from; t <= to; t += 86_400_000) out.add(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

function parseHours(value, errors) {
  const m = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(String(value || '10:00-16:00').trim());
  if (!m) { errors.push('hours must look like 10:00-16:00'); return { start: 600, end: 960 }; }
  const start = Number(m[1]) * 60 + Number(m[2]);
  const end = Number(m[3]) * 60 + Number(m[4]);
  if (Number(m[2]) > 59 || Number(m[4]) > 59 || start >= end || end > 24 * 60) {
    errors.push('hours must be a start and end time on the same day, like 10:00-16:00');
    return { start: 600, end: 960 };
  }
  return { start, end };
}

// Privacy hints: the body is public, so point out things that look personal.
function privacyWarnings(body) {
  const warnings = [];
  const phones = body.match(/(?:\+|\b)\d[\d ().-]{7,}\d\b/g) || [];
  if (phones.some((p) => p.replace(/\D/g, '').length >= 9)) {
    warnings.push('The profile contains something that looks like a phone number. Everything in it is public.');
  }
  if (/\b\d{1,5}\s+\w+(\s\w+)?\s+(street|st\.|road|rd\.|avenue|ave\.|lane|ln\.|drive|dr\.)\b/i.test(body)) {
    warnings.push('The profile contains something that looks like a street address. Everything in it is public.');
  }
  const emails = body.match(/[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/gi) || [];
  if (emails.length) {
    warnings.push(`The profile contains email addresses (${[...new Set(emails)].join(', ')}); the assistant may share them.`);
  }
  return warnings;
}

export function parseProfile(text, { strict = false } = {}) {
  const errors = [];
  const { front, body, hasFront } = splitProfile(text);
  if (!hasFront) errors.push('the settings block between --- lines is missing at the top of the file');
  const { values, errors: frontErrors } = parseFront(front);
  errors.push(...frontErrors);

  const name = String(values.name || '').trim();
  if (!name) errors.push('name is required');
  else if (name.length > 60) errors.push('name must be 60 characters or fewer');

  const bookingsRaw = String(values.bookings ?? 'on').toLowerCase();
  if (!['on', 'off'].includes(bookingsRaw)) errors.push('bookings must be on or off');
  const bookings = bookingsRaw !== 'off';

  const timezone = String(values.timezone || '').trim();
  if (bookings && !timezone) errors.push('timezone is required when bookings are on (for example Europe/London)');
  if (timezone && !isTz(timezone)) errors.push(`timezone "${timezone}" isn't a known time zone name`);

  const suggestions = Array.isArray(values.suggestions) ? values.suggestions : (values.suggestions ? [values.suggestions] : []);
  if (suggestions.length > 3) errors.push('suggestions: at most 3');
  if (suggestions.some((s) => s.length > 80)) errors.push('suggestions: each must be 80 characters or fewer');

  const accent = String(values.accent || '#2563eb');
  if (!/^#[0-9a-fA-F]{6}$/.test(accent)) errors.push('accent must be a color like #2563eb (in quotes)');

  const jitsi = String(values.meeting_link || '').trim().toLowerCase() === 'jitsi';
  for (const key of ['site', 'contact', 'meeting_link', 'booking_page']) {
    if (key === 'meeting_link' && jitsi) continue;
    if (values[key] && !httpsUrl(values[key]) && !(key === 'contact' && /^mailto:/.test(values[key]))) {
      errors.push(key === 'meeting_link'
        ? 'meeting_link must be jitsi (a new Jitsi Meet room for each booking) or a full web address starting with https://'
        : `${key} must be a full web address starting with https://`);
    }
  }

  const settings = {
    name,
    title: String(values.title || (name ? `Ask ${name.split(' ')[0]}` : 'Ask me')).slice(0, 40),
    site: values.site ? httpsUrl(values.site) : '',
    contact: values.contact || values.site || '',
    // Optional: the booking page on the owner's own site (shown and sent instead of the function's /book address).
    bookingPage: values.booking_page ? httpsUrl(values.booking_page) : '',
    greeting: String(values.greeting || (name
      ? `Hi! I'm ${name.split(' ')[0]}'s assistant. Ask me about ${name.split(' ')[0]}'s work${bookings ? ', or book a call' : ''}.`
      : 'Hi! Ask me anything about this site.')).slice(0, 300),
    suggestions: suggestions.slice(0, 3),
    accent,
    field: String(values.field || '').slice(0, 120),
    bookings,
    // "jitsi" = a new Jitsi Meet room for every booking; an https address = the same link every time.
    meetingLink: jitsi ? 'jitsi' : (values.meeting_link ? httpsUrl(values.meeting_link) : ''),
    availability: {
      timeZone: timezone || 'UTC',
      days: parseDays(values.days, errors),
      daysOff: parseDaysOff(values.days_off, errors),
      hours: parseHours(values.hours, errors),
      meetingMinutes: intIn(values, 'meeting_minutes', 30, 15, 120, errors),
      bufferMinutes: intIn(values, 'buffer_minutes', 15, 0, 60, errors),
      noticeHours: intIn(values, 'notice_hours', 12, 0, 168, errors),
      horizonDays: intIn(values, 'horizon_days', 14, 1, 60, errors),
      maxPerDay: intIn(values, 'max_per_day', 3, 1, 10, errors),
    },
  };

  if (body.length < BODY_MIN) errors.push(`the profile text is too short (${body.length} characters; write at least ${BODY_MIN})`);
  if (body.length > BODY_MAX) errors.push(`the profile text is too long (${body.length} characters; the maximum is ${BODY_MAX})`);
  if (strict && body.includes(EXAMPLE_MARKER)) {
    errors.push(`profile.md still contains the example text. Replace it with your own, and delete the line ${EXAMPLE_MARKER}`);
  }

  // HTML comments are notes for the owner (like the example marker); they never reach the model.
  const publicBody = body.replace(/<!--[\s\S]*?-->/g, '').replace(/\n{3,}/g, '\n\n').trim();
  return { settings, body: publicBody, errors, warnings: privacyWarnings(publicBody) };
}
