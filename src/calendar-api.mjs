// Bookings without the model: the open-time and booking logic shared by the chat tools and the visitor
// calendar, plus the public calendar routes (contracts/http-api.md in specs/002-booking-calendar).

import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import * as v from './validate.mjs';
import { allOpenTimes, timeIdOf, msOfTimeId, formatTime } from './slots.mjs';
import { emailKey, takeBooking, takeTotalBooking, visitorKey, bookingCounters } from './limits.mjs';
import { buildIcs, buildFeed, googleCalendarUrl, outlookCalendarUrl } from './ics.mjs';
import { bookingEmail } from './notify.mjs';

const DAY = 86_400_000;
export const token = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');
export function sameSecret(a, b) {
  const x = Buffer.from(sha256(a));
  const y = Buffer.from(sha256(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

export const PAGE_HEADERS = Object.freeze({
  'content-security-policy': "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
});

// The owner's links that go into emails, built from the function's own address.
// A meeting address for one booking. Jitsi Meet rooms exist as soon as someone opens the address, so no API or
// account is needed to create one; a long random name keeps strangers out.
export function meetingLinkFor(meeting, ownerName) {
  if (meeting?.type === 'link') return meeting.url || '';
  if (meeting?.type !== 'jitsi') return '';
  const slug = String(ownerName || 'Meeting').normalize('NFKD').replace(/[^A-Za-z0-9]/g, '').slice(0, 24) || 'Meeting';
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const rand = [...randomBytes(12)].map((b) => alphabet[b % alphabet.length]).join('');
  return `https://meet.jit.si/${slug}-${rand}`;
}

export const ownerLinks = (baseUrl, item) => (baseUrl ? {
  icsFile: item ? `${baseUrl}/booking.ics?t=${encodeURIComponent(item.sk)}&k=${item.calKey}` : undefined,
  ownerPage: `${baseUrl}/owner`,
} : {});

export function createBookingDesk({ profile, store, notifier, limits, retention, stackUuid, domain, google = null, clock = () => Date.now(), log = console }) {
  const owner = profile.name;
  const first = owner.split(' ')[0];

  async function loadBookings(now, rules) {
    const items = await store.query('BOOKING', { from: timeIdOf(now - DAY), to: timeIdOf(now + (rules.horizonDays + 2) * DAY) });
    return items.map((b) => {
      const startMs = msOfTimeId(b.sk);
      return { startMs, endMs: startMs + (Number(b.durationMinutes) || rules.meetingMinutes) * 60_000 };
    });
  }

  async function openTimes({ now = clock(), rules, busy = [] }) {
    return allOpenTimes(rules, { now, bookings: await loadBookings(now, rules), busy });
  }

  // Bookings made before the link was stored with them use the profile's fixed link, if any.
  const linkOf = (item) => (item.meetingLink !== undefined ? item.meetingLink : (profile.meetingLink && profile.meetingLink !== 'jitsi' ? profile.meetingLink : ''));

  // What the visitor sees after booking (same shape as the chat's booking event).
  function card(item, { timeZone, locale }) {
    const startMs = msOfTimeId(item.sk);
    const endMs = startMs + item.durationMinutes * 60_000;
    const title = `Call with ${owner}`;
    const link = linkOf(item);
    const details = [`Topic: ${item.topic}`, link ? `Meeting link: ${link}` : `${first} will email you a meeting link.`].join('\n');
    const cal = { startMs, endMs, title, details, location: link };
    return {
      timeId: item.sk,
      startUtc: new Date(startMs).toISOString(),
      endUtc: new Date(endMs).toISOString(),
      visitorLabel: formatTime(startMs, timeZone, locale, { zoneName: true }),
      ownerLabel: formatTime(startMs, item.ownerTimeZone, locale, { zoneName: true }),
      title,
      meetingLink: link,
      calendar: {
        google: googleCalendarUrl(cal),
        outlook: outlookCalendarUrl(cal),
        ics: buildIcs({ uid: `${item.sk}-${item.calKey.slice(0, 8)}@portfolio-agent`, startMs, endMs, title, description: details, location: link, url: link, nowMs: clock() }),
      },
    };
  }

  // The owner's own calendar entry for a booking (owner email link and the bookings feed).
  function ownerEvent(item) {
    const startMs = msOfTimeId(item.sk);
    const link = linkOf(item);
    return {
      uid: `${item.sk}-${String(item.calKey || '').slice(0, 8)}@portfolio-agent`,
      startMs,
      endMs: startMs + (Number(item.durationMinutes) || 30) * 60_000,
      title: `Call with ${item.name}`,
      description: [`Email: ${item.email}`, item.company ? `Company: ${item.company}` : '', `Topic: ${item.topic}`, link ? `Meeting link: ${link}` : '', `Booked via: ${item.source === 'calendar' ? 'booking calendar' : 'website assistant'}`].filter(Boolean).join('\n'),
      location: link,
      url: link,
    };
  }

  // Books one time. Every check happens here, so chat and calendar can't differ.
  // Returns { ok: true, item, card } or { ok: false, code: 'off'|'taken'|'limit_visitor'|'limit_email'|'limit_total' }.
  async function book({ view, busy = [], details, visitor, source, conversationId = '', baseUrl = '' }) {
    if (!view.bookings) return { ok: false, code: 'off' };
    const now = clock();
    const rules = view.rules;
    const startMs = msOfTimeId(details.timeId);
    if (!(await openTimes({ now, rules, busy })).includes(startMs)) return { ok: false, code: 'taken' };
    const ekey = emailKey(details.email, stackUuid);
    const counters = bookingCounters(visitor.key, ekey, now);
    const giveBack = (list) => Promise.all(list.map(([pk, sk]) => store.release(pk, sk)));
    const limited = await takeBooking(store, visitor.key, ekey, limits, now);
    if (limited === 'email') return { ok: false, code: 'limit_email' };
    if (limited) return { ok: false, code: 'limit_visitor', limit: limits.bookingsPerDay };
    if (!(await takeTotalBooking(store, limits, now))) {
      await giveBack(counters.slice(0, 2));
      return { ok: false, code: 'limit_total' };
    }
    const item = {
      pk: 'BOOKING', sk: details.timeId, name: details.name, email: details.email, topic: details.topic,
      company: details.company || '', visitorTimeZone: visitor.timeZone, ownerTimeZone: rules.timeZone,
      durationMinutes: rules.meetingMinutes, source, calKey: token(16), conversationId,
      meetingLink: meetingLinkFor(view.meeting, owner),
      counters: counters.map(([pk, sk]) => `${pk}|${sk}`),
      createdAt: new Date(now).toISOString(),
      expiresAt: Math.floor((startMs + retention.bookingDaysAfter * DAY) / 1000),
    };
    if (!(await store.putIfAbsent(item))) {
      await giveBack(counters); // someone else got the time first: this attempt doesn't count
      return { ok: false, code: 'taken' };
    }

    // The booking is committed. Now, if the owner connected Google Calendar with invitations on, make it a real
    // event: Google adds a Meet link (unless the owner uses their own fixed link) and emails the visitor the
    // invitation. A failure here never undoes the booking.
    const notes = [];
    if (google && (await google.invitesOn().catch(() => false))) {
      const own = view.meeting?.type === 'link';
      try {
        const ev = await google.createEvent({
          startMs, endMs: startMs + rules.meetingMinutes * 60_000,
          title: `${owner} and ${details.name}: ${rules.meetingMinutes}-minute call`,
          description: `Booked through ${domain}.${own && item.meetingLink ? ` Meeting link: ${item.meetingLink}` : ''}`,
          guest: { email: details.email, name: details.name }, requestId: item.calKey,
          location: own ? item.meetingLink : '', withMeet: !own,
        });
        item.googleEventId = ev.id;
        if (ev.meetLink) item.meetingLink = ev.meetLink;
        await store.put(item);
        notes.push(`Added to your Google Calendar${ev.meetLink && !own ? ' with a Google Meet link' : ''}. Google emailed ${details.email} an invitation.`);
        if (!ev.meetLink && !own) notes.push(`Google didn't add a Meet link${item.meetingLink ? '; the link below is the Jitsi room' : ''}.`);
      } catch (err) {
        log.warn?.(JSON.stringify({ event: 'google_event_failed', error: err?.code || err?.name }));
        notes.push(`Couldn't add this to your Google Calendar (${err?.code === 'reconnect' ? 'reconnect Google Calendar on your owner page' : (err?.code || err?.name || 'error')}). The visitor didn't get a Google invitation.`);
      }
    }
    const c = card(item, { timeZone: visitor.timeZone, locale: visitor.locale });
    try {
      const ev = ownerEvent(item);
      const mail = bookingEmail({
        ownerName: owner, conversationId, domain, links: ownerLinks(baseUrl, item), notes, accent: profile.accent,
        booking: { ...item, timeId: item.sk, ownerLabel: formatTime(startMs, rules.timeZone, 'en-GB', { zoneName: true }), visitorLabel: c.visitorLabel },
        calendar: { google: googleCalendarUrl({ ...ev, details: ev.description }), outlook: outlookCalendarUrl({ ...ev, details: ev.description }) },
      });
      await notifier.send(mail.subject, mail.body, mail.html);
    } catch (err) {
      log.error?.(JSON.stringify({ event: 'notify_failed', kind: 'booking', error: err?.name || String(err) }));
    }
    return { ok: true, item, card: c };
  }

  return { loadBookings, openTimes, book, card, ownerEvent };
}

// ---- public routes ----------------------------------------------------------------------------------------

const MAX_BOOK_BODY = 4096;
const MIN_FORM_MS = 3000;

export function createCalendarRoutes({ profile, config, store, desk, availability, busy, clock = () => Date.now(), log = console }) {
  const contactUrl = profile.contact || profile.site || '';
  const busyFor = async (now, rules, opts) => (busy ? busy.periods(now, rules, opts) : []);

  async function getAvailability({ baseUrl = '' } = {}) {
    const view = await availability.current();
    if (!view.bookings) return { status: 200, body: { bookings: false, ownerName: profile.name, contactUrl } };
    const now = clock();
    const times = await desk.openTimes({ now, rules: view.rules, busy: await busyFor(now, view.rules, { visitor: true, baseUrl }) });
    return {
      status: 200,
      body: {
        bookings: true, ownerName: profile.name, ownerTimeZone: view.rules.timeZone, meetingMinutes: view.rules.meetingMinutes,
        horizonDays: view.rules.horizonDays, times: times.map(timeIdOf), contactUrl,
      },
    };
  }

  async function postBook({ raw, sourceIp, baseUrl }) {
    if (raw.length > MAX_BOOK_BODY) return { status: 413, body: { ok: false, code: 'too_large' } };
    let req;
    try { req = JSON.parse(raw); } catch { return { status: 400, body: { ok: false, code: 'bad_request' } }; }
    if (!req || typeof req !== 'object' || Array.isArray(req)) return { status: 400, body: { ok: false, code: 'bad_request' } };
    if (req.hp || !(Number(req.elapsedMs) >= MIN_FORM_MS)) return { status: 400, body: { ok: false, code: 'rejected' } };
    const checks = {
      timeId: v.timeId(req.timeId), name: v.name(req.name), email: v.email(req.email), topic: v.topic(req.topic), company: v.company(req.company),
    };
    for (const [field, c] of Object.entries(checks)) {
      if (!c.ok) return { status: 400, body: { ok: false, code: 'invalid', field, message: c.reason } };
    }
    const view = await availability.current();
    const now = clock();
    const visitor = {
      timeZone: v.isTimeZone(req.timeZone) ? req.timeZone : view.rules.timeZone,
      locale: v.normalizeLocale(req.locale),
      key: visitorKey(sourceIp, config.stackUuid, now),
    };
    const result = await desk.book({
      view, busy: await busyFor(now, view.rules, { visitor: true, baseUrl }), visitor, source: 'calendar', baseUrl,
      details: { timeId: checks.timeId.value, name: checks.name.value, email: checks.email.value, topic: checks.topic.value, company: checks.company.value },
    });
    log.log?.(JSON.stringify({ event: 'book', source: 'calendar', outcome: result.ok ? 'booked' : result.code }));
    if (result.ok) return { status: 200, body: { ok: true, booking: result.card } };
    const status = { off: 200, taken: 409, limit_visitor: 429, limit_email: 429, limit_total: 429 }[result.code] || 400;
    return { status, body: { ok: false, code: result.code, ...(result.limit ? { limit: result.limit } : {}), contactUrl } };
  }

  // The owner's calendar file for one booking, from the link in the notification email.
  async function getBookingIcs(params) {
    const t = params.get('t') || '';
    const k = params.get('k') || '';
    if (!v.TIME_ID.test(t) || !k) return null;
    const item = await store.get('BOOKING', t);
    if (!item || !item.calKey || !sameSecret(item.calKey, k)) return null;
    const ev = desk.ownerEvent(item);
    return buildIcs({ ...ev, nowMs: clock() });
  }

  async function getFeed(secret) {
    const cfg = await store.get('CONFIG', 'FEED');
    if (!cfg?.token || !secret || !sameSecret(cfg.token, secret)) return null;
    const now = clock();
    const items = await store.query('BOOKING', { from: timeIdOf(now - 30 * DAY) });
    return buildFeed({ name: `Bookings: ${config.siteDomain}`, events: items.map(desk.ownerEvent), nowMs: now });
  }

  return { getAvailability, postBook, getBookingIcs, getFeed };
}
