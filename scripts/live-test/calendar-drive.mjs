#!/usr/bin/env node
// Drive the booking calendar and the owner page of a deployed assistant (docs/live-test.md, feature 002).
// No model calls. Bookings and sign-in links send email to the owner.
//
//   export AGENT_URL=https://<id>.lambda-url.us-east-1.on.aws SITE_ORIGIN=https://<allowed site>
//   export SESSION_FILE=/path/to/private/file     # where the owner session is kept between steps
//   node scripts/live-test/calendar-drive.mjs signin '<link from ./manage.sh owner-link>'
//   node scripts/live-test/calendar-drive.mjs <step> [argument]
//
// Steps:
//   times                 open times now, grouped by day (owner's time zone)
//   connect <ics-url>     connect a calendar; prints its status and which times disappeared
//   refresh | disconnect  the first connected calendar
//   status                calendars, bookings, feed link (masked), paused
//   hours                 save Friday 09:00-12:00 only, then time how long until /availability shows it; resets after
//   book [n]              book the n-th open time (default 0) as a visitor from SITE_ORIGIN
//   race [n]              20 simultaneous bookings of the n-th open time with different emails (needs raised limits)
//   feed                  fetch the bookings feed and count its events
//   link                  ask for a sign-in email (always 202)
//   cancel <timeId>       cancel a booking; prints the prepared email's subject

import { readFileSync, writeFileSync } from 'node:fs';

const URL_ = (process.env.AGENT_URL || '').replace(/\/+$/, '');
const SITE = process.env.SITE_ORIGIN || '';
const SESSION_FILE = process.env.SESSION_FILE || '';
if (!URL_ || !SITE || !SESSION_FILE) {
  console.error('Set AGENT_URL, SITE_ORIGIN and SESSION_FILE.');
  process.exit(1);
}
const session = () => { try { return JSON.parse(readFileSync(SESSION_FILE, 'utf8')).session; } catch { return ''; } };
async function api(action, body = {}) {
  const res = await fetch(`${URL_}/owner/api/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: URL_, ...(session() ? { authorization: `Bearer ${session()}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const times = async () => (await (await fetch(`${URL_}/availability`)).json()).times || [];
const byDay = (list) => list.reduce((m, t) => { (m[t.slice(0, 10)] ||= []).push(t.slice(11, 16)); return m; }, {});
const book = (timeId, email, name = 'Lee Park') => fetch(`${URL_}/book`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: SITE },
  body: JSON.stringify({ timeId, name, email, topic: 'Live test of the booking calendar', timeZone: 'America/New_York', locale: 'en-US', hp: '', elapsedMs: 5000 }),
}).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

const [step, arg] = process.argv.slice(2);
const out = (x) => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 1));

if (step === 'signin') {
  const token = /#k=([A-Za-z0-9_-]{43})/.exec(arg || '')?.[1];
  const r = await api('session', { token });
  if (r.status === 200) writeFileSync(SESSION_FILE, JSON.stringify(r.body), { mode: 0o600 });
  out({ status: r.status, signedIn: r.status === 200, expiresAt: r.body.expiresAt });
} else if (step === 'times') {
  out(byDay(await times()));
} else if (step === 'connect') {
  const before = await times();
  const t0 = Date.now();
  const r = await api('calendar/add', { label: 'Live test', url: arg });
  const after = await times();
  out({ status: r.status, ms: Date.now() - t0, calendar: r.body.calendar || r.body, removed: byDay(before.filter((t) => !after.includes(t))) });
} else if (step === 'refresh' || step === 'disconnect') {
  const st = await api('state');
  const cal = st.body.calendars?.[0];
  if (!cal) { out('no calendar connected'); process.exit(1); }
  const r = await api(step === 'refresh' ? 'calendar/refresh' : 'calendar/remove', { id: cal.id });
  out({ status: r.status, ...r.body });
} else if (step === 'status') {
  const st = await api('state');
  out({ status: st.status, source: st.body.source, paused: st.body.paused, calendars: st.body.calendars, bookings: st.body.bookings?.map((b) => [b.timeId, b.source, b.outsideHours]), feed: st.body.feedUrl ? `${st.body.feedUrl.slice(0, 60)}…` : '' });
} else if (step === 'hours') {
  const st = await api('state');
  const s = structuredClone(st.body.settings);
  s.weekly[5] = [[540, 720]];
  const fridays = (list) => list.filter((t) => new Date(t.replace('Z', ':00Z')).getUTCDay() === 5).map((t) => t.slice(11, 16));
  const beforeFri = fridays(await times());
  const t0 = Date.now();
  const saved = await api('settings', { settings: s });
  let seconds = null;
  for (let i = 0; i < 45; i++) {
    const fri = fridays(await times());
    if (fri.length && fri.every((t) => t < '12:00')) { seconds = Math.round((Date.now() - t0) / 1000); break; }
    await new Promise((r) => setTimeout(r, 2000));
  }
  const reset = await api('reset');
  out({ saved: saved.status, outsideHours: saved.body.outsideHours, fridayBefore: beforeFri, visibleAfterSeconds: seconds, reset: reset.status });
} else if (step === 'book') {
  const list = await times();
  const t = list[Number(arg || 0)];
  out({ timeId: t, ...(await book(t, `live-${Date.now()}@example.org`)) });
} else if (step === 'race') {
  const list = await times();
  const t = list[Number(arg || 0)];
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => book(t, `race${i}-${Date.now()}@example.org`, `Racer ${i}`)));
  // 429 from our code carries a code (limit_*); 429 from Lambda itself means the account's concurrency was full.
  const tally = {};
  for (const r of results) { const k = `${r.status} ${r.body.code || r.body.Message || r.body.message || ''}`.trim(); tally[k] = (tally[k] || 0) + 1; }
  out({ timeId: t, replies: tally });
} else if (step === 'feed') {
  const st = await api('state');
  const res = await fetch(st.body.feedUrl);
  const text = await res.text();
  out({ status: res.status, type: res.headers.get('content-type'), events: (text.match(/BEGIN:VEVENT/g) || []).length, name: /X-WR-CALNAME:(.*)/.exec(text)?.[1]?.trim() });
} else if (step === 'link') {
  const r = await fetch(`${URL_}/owner/api/link`, { method: 'POST', headers: { 'content-type': 'application/json', origin: URL_ }, body: '{}' });
  out({ status: r.status, body: await r.json() });
} else if (step === 'cancel') {
  const r = await api('cancel', { timeId: arg });
  out({ status: r.status, subject: r.body.mailto ? decodeURIComponent(r.body.mailto.split('subject=')[1].split('&')[0]) : r.body });
} else {
  console.error('unknown step; see the header of this file');
  process.exit(1);
}
