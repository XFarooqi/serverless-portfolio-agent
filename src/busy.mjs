// The owner's connected calendars: busy periods read from their private iCal addresses, cached in the table and
// in memory, refreshed when older than 10 minutes (one request at a time, through a short lease). A calendar that
// can't be read keeps its last good busy periods; the owner sees the error on the owner page and gets at most one
// email a day while it lasts (after it has failed for an hour).

import * as v from './validate.mjs';
import { token } from './calendar-api.mjs';
import { busyPeriods } from './ical.mjs';
import { fetchCalendar as realFetch, normalizeCalendarUrl, errorText } from './fetch-calendar.mjs';
import { firstTime, utcDay } from './limits.mjs';
import { calendarFailureEmail } from './notify.mjs';

const DAY = 86_400_000;
const READ_AHEAD_DAYS = 61; // the longest booking window plus a day, so changing the window needs no new read

export function maskUrl(url) {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}/…${url.slice(-4)}`;
  } catch {
    return '…';
  }
}

export function createBusy({ store, config, availability, notifier, google = null, fetchCalendar = realFetch, clock = () => Date.now(), log = console }) {
  const cfg = config.calendar;
  let listCache = { at: -Infinity, value: null };
  const mem = new Map();

  async function calendars() {
    const now = clock();
    if (listCache.value && now - listCache.at < 30_000) return listCache.value;
    const item = await store.get('CONFIG', 'CALENDARS');
    let value = [];
    try { value = item?.calendars ? JSON.parse(item.calendars) : []; } catch { value = []; }
    listCache = { at: now, value };
    return value;
  }
  async function saveCalendars(list) {
    await store.put({ pk: 'CONFIG', sk: 'CALENDARS', calendars: JSON.stringify(list) });
    listCache = { at: clock(), value: list };
  }

  async function read(url, ownerTimeZone, now, timeoutMs) {
    const r = await fetchCalendar(url, { timeoutMs, maxBytes: cfg.maxBytes });
    if (r.error) return { error: r.error };
    const parsed = busyPeriods(r.text, { ownerTimeZone, fromMs: now - DAY, toMs: now + READ_AHEAD_DAYS * DAY });
    return parsed.error ? { error: parsed.error } : parsed;
  }

  async function refreshOne(cal, now, ownerTimeZone, { timeoutMs = cfg.fetchTimeoutMs, baseUrl = '' } = {}) {
    const prev = (await store.get('BUSY', cal.id)) || {};
    const r = await read(cal.url, ownerTimeZone, now, timeoutMs);
    let item;
    if (r.error) {
      const since = prev.error ? prev.errorSince : new Date(now).toISOString();
      item = { ...prev, pk: 'BUSY', sk: cal.id, attemptAt: now, error: errorText(r.error), errorSince: since };
      log.warn?.(JSON.stringify({ event: 'calendar_read_failed', calendar: cal.id, error: r.error }));
      if (now - Date.parse(since) >= 3_600_000 && notifier && (await firstTime(store, `CAL#${cal.id}#${utcDay(now)}`, now, 2))) {
        const mail = calendarFailureEmail({ domain: config.siteDomain, label: cal.label, error: errorText(r.error), since: new Date(since).toUTCString(), ownerPage: baseUrl ? `${baseUrl}/owner` : 'your owner page' });
        await notifier.send(mail.subject, mail.body).catch(() => {});
      }
    } else {
      item = {
        pk: 'BUSY', sk: cal.id, periods: JSON.stringify(r.periods), windowFrom: now - DAY, windowTo: now + READ_AHEAD_DAYS * DAY,
        lastGoodAt: new Date(now).toISOString(), attemptAt: now, error: '', errorSince: '', counts: JSON.stringify(r.counts),
      };
    }
    await store.put(item);
    mem.set(cal.id, { at: now, item });
    return item;
  }

  const withTimeout = (promise, ms, fallback) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(fallback), ms))]);

  // Busy periods of all connected calendars as [{ startMs, endMs }].
  async function periods(now, rules, opts = {}) {
    const [ical, fromGoogle] = await Promise.all([
      icalPeriods(now, rules, opts),
      google ? google.busyPeriods(now - DAY, now + READ_AHEAD_DAYS * DAY).catch(() => []) : [],
    ]);
    return [...ical, ...fromGoogle];
  }

  async function icalPeriods(now, rules, { visitor = false, baseUrl = '' } = {}) {
    const cals = await calendars();
    if (!cals.length) return [];
    const lists = await Promise.all(cals.map(async (cal) => {
      let entry = mem.get(cal.id);
      if (!entry || now - entry.at > 60_000) {
        entry = { at: now, item: await store.get('BUSY', cal.id) };
        mem.set(cal.id, entry);
      }
      let item = entry.item;
      const stale = !item || !(now - Number(item.attemptAt || 0) < cfg.refreshMs);
      if (stale && (await store.claim('BUSY', cal.id, 'attemptAt', now, now - cfg.refreshMs))) {
        const p = refreshOne(cal, now, rules.timeZone, { baseUrl }).catch((err) => {
          log.error?.(JSON.stringify({ event: 'calendar_refresh_error', calendar: cal.id, error: err?.name || String(err) }));
          return item;
        });
        item = visitor ? await withTimeout(p, cfg.visitorWaitMs, item) : await p;
      }
      try { return item?.periods ? JSON.parse(item.periods) : []; } catch { return []; }
    }));
    return lists.flat().map(([startMs, endMs]) => ({ startMs, endMs }));
  }

  function status(cal, item) {
    let counts = {};
    try { counts = item?.counts ? JSON.parse(item.counts) : {}; } catch { counts = {}; }
    return {
      id: cal.id, label: cal.label, maskedUrl: maskUrl(cal.url),
      status: {
        lastGoodAt: item?.lastGoodAt || '', error: item?.error || '', errorSince: item?.errorSince || '',
        busyInWindow: counts.busy || 0, events: counts.events || 0, unreadable: counts.unreadable || 0,
      },
    };
  }

  async function list() {
    const cals = await calendars();
    return Promise.all(cals.map(async (c) => status(c, await store.get('BUSY', c.id))));
  }

  async function add({ label, url }) {
    const name = v.text(String(label || 'My calendar'), { field: 'name', max: 40 });
    if (!name.ok) return { error: 'Give the calendar a short name (up to 40 characters).' };
    const norm = normalizeCalendarUrl(url);
    if (norm.error) return { error: errorText(norm.error) };
    const cals = await calendars();
    if (cals.length >= cfg.maxCalendars) return { error: `You can connect up to ${cfg.maxCalendars} calendars.` };
    if (cals.some((c) => c.url === norm.url)) return { error: 'That calendar is already connected.' };
    const now = clock();
    const view = await availability.current();
    const r = await read(norm.url, view.rules.timeZone, now, cfg.fetchTimeoutMs);
    if (r.error) return { error: errorText(r.error) };
    const cal = { id: token(6), label: name.value, url: norm.url, addedAt: new Date(now).toISOString() };
    const item = {
      pk: 'BUSY', sk: cal.id, periods: JSON.stringify(r.periods), windowFrom: now - DAY, windowTo: now + READ_AHEAD_DAYS * DAY,
      lastGoodAt: new Date(now).toISOString(), attemptAt: now, error: '', errorSince: '', counts: JSON.stringify(r.counts),
    };
    await store.put(item);
    await saveCalendars([...cals, cal]);
    mem.set(cal.id, { at: now, item });
    return { calendar: status(cal, item) };
  }

  async function refresh(id, { baseUrl = '' } = {}) {
    const cal = (await calendars()).find((c) => c.id === id);
    if (!cal) return null;
    const view = await availability.current();
    return status(cal, await refreshOne(cal, clock(), view.rules.timeZone, { baseUrl }));
  }

  async function remove(id) {
    const cals = await calendars();
    if (!cals.some((c) => c.id === id)) return false;
    await saveCalendars(cals.filter((c) => c.id !== id));
    await store.delete('BUSY', id);
    mem.delete(id);
    return true;
  }

  return { periods, list, add, refresh, remove };
}
