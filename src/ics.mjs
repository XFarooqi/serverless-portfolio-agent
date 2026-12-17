// Calendar entries: an .ics file (RFC 5545) and "add to calendar" links for Google Calendar and Outlook.

const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

export function escapeIcs(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

// Lines longer than 75 octets are folded with CRLF + space (RFC 5545 3.1), never inside a UTF-8 sequence.
export function foldLine(line) {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const out = [];
  let chunk = '';
  let size = 0;
  let limit = 75;
  for (const ch of line) {
    const n = Buffer.byteLength(ch, 'utf8');
    if (size + n > limit) {
      out.push(chunk);
      chunk = '';
      size = 0;
      limit = 74; // continuation lines start with a space
    }
    chunk += ch;
    size += n;
  }
  out.push(chunk);
  return out.join('\r\n ');
}

export function buildIcs({ uid, startMs, endMs, title, description = '', location = '', url = '', nowMs = Date.now() }) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//serverless-portfolio-agent//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${escapeIcs(uid)}`,
    `DTSTAMP:${stamp(nowMs)}`,
    `DTSTART:${stamp(startMs)}`,
    `DTEND:${stamp(endMs)}`,
    `SUMMARY:${escapeIcs(title)}`,
    ...(description ? [`DESCRIPTION:${escapeIcs(description)}`] : []),
    ...(location ? [`LOCATION:${escapeIcs(location)}`] : []),
    ...(url ? [`URL:${escapeIcs(url)}`] : []),
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(foldLine).join('\r\n') + '\r\n';
}

export function googleCalendarUrl({ startMs, endMs, title, details = '', location = '' }) {
  const u = new URL('https://calendar.google.com/calendar/render');
  u.searchParams.set('action', 'TEMPLATE');
  u.searchParams.set('text', title);
  u.searchParams.set('dates', `${stamp(startMs)}/${stamp(endMs)}`);
  if (details) u.searchParams.set('details', details);
  if (location) u.searchParams.set('location', location);
  return u.href;
}

export function outlookCalendarUrl({ startMs, endMs, title, details = '', location = '' }) {
  const u = new URL('https://outlook.live.com/calendar/0/deeplink/compose');
  u.searchParams.set('path', '/calendar/action/compose');
  u.searchParams.set('rru', 'addevent');
  u.searchParams.set('subject', title);
  u.searchParams.set('startdt', new Date(startMs).toISOString().replace(/\.\d{3}Z$/, 'Z'));
  u.searchParams.set('enddt', new Date(endMs).toISOString().replace(/\.\d{3}Z$/, 'Z'));
  if (details) u.searchParams.set('body', details);
  if (location) u.searchParams.set('location', location);
  return u.href;
}
