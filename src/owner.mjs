// The owner page's API: sign-in by one-time link (emailed through the notification topic), short sessions,
// and the actions behind the page (specs/002-booking-calendar/contracts/owner-api.md).
//
// Tokens are 32 random bytes. Only their SHA-256 hashes are stored, so the table never holds a usable token.
// A link is used with a conditional delete, so two requests can't both use it.

import { token, sha256 } from './calendar-api.mjs';
import { takeOwnerLinkEmail, Budget } from './limits.mjs';
import { signInEmail } from './notify.mjs';
import { rulesOf, validateSettings } from './availability.mjs';
import { allOpenTimes, timeIdOf, msOfTimeId, formatTime, insideHours } from './slots.mjs';
import * as v from './validate.mjs';

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const seconds = (ms) => Math.floor(ms / 1000);

export function createOwner({ settings, config, store, desk, availability, busy, notifier, google = null, clock = () => Date.now(), log = console }) {
  const linkMs = config.owner.linkMinutes * 60_000;
  const sessionMs = config.owner.sessionHours * 3_600_000;
  const longSessionMs = config.owner.longSessionDays * 86_400_000;
  const budget = new Budget(store, { dailyUsd: config.dailyBudgetUsd, monthlyUsd: config.monthlyBudgetUsd }, clock);
  // The link to share and to send: the owner's own booking page if profile.md names one, else the function's /book.
  const bookingLink = (baseUrl) => settings.bookingPage || (baseUrl ? `${baseUrl}/book` : '');

  async function sendLink(baseUrl) {
    const now = clock();
    if (!baseUrl) return 'no_base_url';
    if (!(await takeOwnerLinkEmail(store, config.limits, now))) return 'limited';
    const t = token(32);
    await store.put({ pk: 'OWNER', sk: `LINK#${sha256(t)}`, via: 'email', createdAt: new Date(now).toISOString(), expiresAt: seconds(now + linkMs) });
    const mail = signInEmail({ domain: config.siteDomain, link: `${baseUrl}/owner#k=${t}`, minutes: config.owner.linkMinutes, accent: settings.accent });
    const r = await notifier.send(mail.subject, mail.body, mail.html);
    return r?.sent ? 'sent' : (r?.reason || 'not_sent');
  }

  async function startSession(linkToken, remember = false) {
    if (typeof linkToken !== 'string' || !TOKEN.test(linkToken)) return null;
    const link = await store.take('OWNER', `LINK#${sha256(linkToken)}`);
    if (!link) return null;
    const now = clock();
    const session = token(32);
    const expiresAt = now + (remember ? longSessionMs : sessionMs);
    await store.put({ pk: 'OWNER', sk: `SESSION#${sha256(session)}`, createdAt: new Date(now).toISOString(), expiresAt: seconds(expiresAt) });
    return { session, expiresAt: new Date(expiresAt).toISOString() };
  }

  async function sessionOf(authorization) {
    const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(String(authorization || ''));
    if (!m) return null;
    const sk = `SESSION#${sha256(m[1])}`;
    const item = await store.get('OWNER', sk);
    if (!item || !(Number(item.expiresAt) * 1000 > clock())) return null;
    return { sk };
  }

  async function feedUrl(baseUrl) {
    let cfg = await store.get('CONFIG', 'FEED');
    if (!cfg?.token) {
      await store.putIfAbsent({ pk: 'CONFIG', sk: 'FEED', token: token(32) });
      cfg = await store.get('CONFIG', 'FEED');
    }
    return baseUrl ? `${baseUrl}/feed/${cfg.token}.ics` : '';
  }

  async function upcoming(rules) {
    const now = clock();
    const items = await store.query('BOOKING', { from: timeIdOf(now - 2 * 3_600_000) });
    return items.map((b) => {
      const startMs = msOfTimeId(b.sk);
      const minutes = Number(b.durationMinutes) || rules.meetingMinutes;
      return {
        timeId: b.sk, ownerLabel: formatTime(startMs, rules.timeZone, 'en-GB', { zoneName: true }), minutes,
        name: b.name, email: b.email, company: b.company || '', topic: b.topic, source: b.source || 'chat',
        meetingLink: b.meetingLink || '', inGoogle: Boolean(b.googleEventId),
        outsideHours: !insideHours(rules, startMs, minutes),
      };
    });
  }

  const busyFor = async (rules, opts) => busy.periods(clock(), rules, opts);

  const actions = {
    async state(_body, { baseUrl }) {
      const view = await availability.current();
      const [bookings, paused, spend, calendars, feed, googleStatus] = await Promise.all([
        upcoming(view.rules), store.get('CONFIG', 'PAUSED'), budget.spent(), busy ? busy.list() : [], feedUrl(baseUrl),
        google ? google.status(baseUrl) : null,
      ]);
      return {
        ownerName: settings.name, domain: config.siteDomain, accent: settings.accent, meetingLink: settings.meetingLink || '',
        settings: view.settings, source: view.source, savedAt: view.savedAt || '', profileSettings: availability.profile,
        bookings, calendars, feedUrl: feed, bookUrl: bookingLink(baseUrl), paused: Boolean(paused), google: googleStatus,
        spend: { dayUsd: spend.dayUsd, monthUsd: spend.monthUsd, dailyCeilingUsd: config.dailyBudgetUsd, monthlyCeilingUsd: config.monthlyBudgetUsd },
      };
    },

    async preview(body) {
      const { settings: s, errors } = validateSettings(body.settings);
      if (errors.length) return { times: [], errors };
      const rules = { ...rulesOf(s), horizonDays: Math.min(7, s.horizonDays) };
      const now = clock();
      const times = allOpenTimes(rules, { now, bookings: await desk.loadBookings(now, rules), busy: await busyFor(rules, {}) });
      return { times: times.map(timeIdOf), timeZone: s.timeZone, bookings: s.bookings, errors: [] };
    },

    async settings(body) {
      const saved = await availability.save(body.settings);
      if (saved.errors.length) return { status: 400, body: { errors: saved.errors } };
      const rules = rulesOf(saved.settings);
      const outsideHours = (await upcoming(rules)).filter((b) => b.outsideHours).map((b) => b.timeId);
      return { settings: saved.settings, outsideHours };
    },

    async reset() {
      return { settings: await availability.reset(), source: 'profile' };
    },

    async cancel(body, { baseUrl }) {
      if (!v.TIME_ID.test(String(body.timeId || ''))) return { status: 400, body: { error: 'bad_time' } };
      const item = await store.take('BOOKING', body.timeId);
      if (!item) return { status: 404, body: { error: 'not_found' } };
      // A cancelled booking no longer counts toward the visitor's, the email's or the day's booking limit.
      await Promise.all((item.counters || []).map((c) => {
        const [pk, sk] = String(c).split('|');
        return pk && sk ? store.release(pk, sk) : null;
      }));
      let googleCancelled = null;
      if (item.googleEventId && google) {
        try { googleCancelled = await google.cancelEvent(item.googleEventId); } catch (err) {
          googleCancelled = false;
          log.warn?.(JSON.stringify({ event: 'google_cancel_failed', error: err?.code || err?.name }));
        }
      }
      const startMs = msOfTimeId(item.sk);
      const theirTime = formatTime(startMs, item.visitorTimeZone || item.ownerTimeZone, 'en-GB', { zoneName: true });
      const first = settings.name.split(' ')[0];
      const subject = `Our call on ${theirTime}`;
      const text = [
        `Hi ${item.name},`,
        '',
        `I'm sorry, but I need to cancel our call on ${theirTime}.`,
        bookingLink(baseUrl) ? `If you'd still like to talk, please pick another time here: ${bookingLink(baseUrl)}` : "If you'd still like to talk, just reply with a few times that suit you.",
        '',
        first,
      ].join('\n');
      return { cancelled: true, googleCancelled, mailto: `mailto:${encodeURIComponent(item.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}` };
    },

    async 'feed/replace'(_body, { baseUrl }) {
      await store.put({ pk: 'CONFIG', sk: 'FEED', token: token(32) });
      return { feedUrl: await feedUrl(baseUrl) };
    },

    async pause(body) {
      if (body.paused) await store.put({ pk: 'CONFIG', sk: 'PAUSED', at: new Date(clock()).toISOString() });
      else await store.delete('CONFIG', 'PAUSED');
      return { paused: Boolean(body.paused) };
    },

    async signout(body, ctx) {
      if (body.everywhere) {
        const all = await store.query('OWNER', { from: 'SESSION#', to: 'SESSION#~' });
        await Promise.all(all.map((s) => store.delete('OWNER', s.sk)));
      } else {
        await store.delete('OWNER', ctx.session.sk);
      }
      return { signedOut: true };
    },

    async 'google/start'(body, { baseUrl }) {
      if (!google) return { status: 404, body: { error: 'not_available' } };
      const r = await google.start({ clientId: body.clientId, clientSecret: body.clientSecret, baseUrl });
      return r.error ? { status: 400, body: { error: r.error } } : { authUrl: r.authUrl };
    },
    async 'google/settings'(body, { baseUrl }) {
      if (!google) return { status: 404, body: { error: 'not_available' } };
      if (!(await google.settings({ busy: body.busy !== false, invites: body.invites !== false }))) return { status: 404, body: { error: 'not_connected' } };
      return { google: await google.status(baseUrl) };
    },
    async 'google/disconnect'(_body, { baseUrl }) {
      if (!google) return { status: 404, body: { error: 'not_available' } };
      await google.disconnect();
      return { google: await google.status(baseUrl) };
    },

    async 'calendar/add'(body) {
      if (!busy) return { status: 404, body: { error: 'not_available' } };
      const r = await busy.add({ label: body.label, url: body.url });
      return r.error ? { status: 400, body: { error: r.error } } : { calendar: r.calendar };
    },
    async 'calendar/refresh'(body, ctx) {
      if (!busy) return { status: 404, body: { error: 'not_available' } };
      const r = await busy.refresh(String(body.id || ''), { baseUrl: ctx.baseUrl });
      return r ? { calendar: r } : { status: 404, body: { error: 'not_found' } };
    },
    async 'calendar/remove'(body) {
      if (!busy) return { status: 404, body: { error: 'not_available' } };
      return (await busy.remove(String(body.id || ''))) ? { removed: true } : { status: 404, body: { error: 'not_found' } };
    },
  };

  async function handle(action, raw, { authorization = '', baseUrl = '' } = {}) {
    let body = {};
    if (raw) {
      try { body = JSON.parse(raw); } catch { return { status: 400, body: { error: 'bad_request' } }; }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return { status: 400, body: { error: 'bad_request' } };
    }
    const done = (outcome) => log.log?.(JSON.stringify({ event: 'owner', action: String(action).slice(0, 30), outcome }));

    if (action === 'link') {
      let outcome;
      try { outcome = await sendLink(baseUrl); } catch (err) { outcome = `error:${err?.name || 'Error'}`; }
      done(outcome);
      return { status: 202, body: { sent: true } };
    }
    if (action === 'session') {
      const s = await startSession(body.token, body.remember === true);
      done(s ? 'signed_in' : 'link_invalid');
      return s ? { status: 200, body: s } : { status: 401, body: { error: 'link_invalid' } };
    }
    const handler = Object.prototype.hasOwnProperty.call(actions, action) ? actions[action] : null;
    if (!handler) return { status: 404, body: { error: 'not_found' } };
    const session = await sessionOf(authorization);
    if (!session) { done('signed_out'); return { status: 401, body: { error: 'signed_out' } }; }
    const r = await handler(body, { baseUrl, session });
    const out = r && r.status ? r : { status: 200, body: r };
    done(out.status === 200 ? 'ok' : `status_${out.status}`);
    return out;
  }

  return { handle, sendLink };
}

// Used by tests and `./manage.sh owner-link`-style tooling: the item a sign-in link needs.
export function linkItem(rawToken, nowMs, minutes = 15, via = 'cli') {
  return { pk: 'OWNER', sk: `LINK#${sha256(rawToken)}`, via, createdAt: new Date(nowMs).toISOString(), expiresAt: seconds(nowMs + minutes * 60_000) };
}
