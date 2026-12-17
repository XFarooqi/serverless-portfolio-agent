// Per-visitor limits and spending ceilings, enforced with conditional DynamoDB counters before any money is
// spent. Visitors are identified only by a hash of their IP address with a salt that changes every day.

import { createHash } from 'node:crypto';

const pad = (n) => String(n).padStart(2, '0');
export const utcDay = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`; };
export const utcHour = (ms) => `${utcDay(ms)}${pad(new Date(ms).getUTCHours())}`;
export const utcMonth = (ms) => utcDay(ms).slice(0, 6);
const secondsFrom = (ms, days) => Math.floor(ms / 1000) + Math.round(days * 86400);

const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 32);
export const visitorKey = (ip, stackUuid, nowMs) => hash(`${stackUuid}:${utcDay(nowMs)}:ip:${ip || 'unknown'}`);
export const emailKey = (email, stackUuid) => hash(`${stackUuid}:email:${String(email).toLowerCase()}`);

export class LimitReached extends Error {
  constructor(code) { super(code); this.code = code; }
}

export async function takeVisitorMessage(store, vkey, limits, nowMs) {
  const exp = secondsFrom(nowMs, 2);
  const hourOk = await store.increment(`RATE#${vkey}`, `H#${utcHour(nowMs)}`, { max: limits.messagesPerHour, expiresAt: exp });
  if (!hourOk) return false;
  return store.increment(`RATE#${vkey}`, `D#${utcDay(nowMs)}`, { max: limits.messagesPerDay, expiresAt: exp });
}

export async function takeBooking(store, vkey, ekey, limits, nowMs) {
  const exp = secondsFrom(nowMs, 2);
  if (!(await store.increment(`RATE#${vkey}`, `B#${utcDay(nowMs)}`, { max: limits.bookingsPerDay, expiresAt: exp }))) return 'visitor';
  if (!(await store.increment(`EMAIL#${ekey}`, `B#${utcDay(nowMs)}`, { max: limits.bookingsPerEmailPerDay, expiresAt: exp }))) {
    await store.release(`RATE#${vkey}`, `B#${utcDay(nowMs)}`); // refused, so it doesn't count against the visitor
    return 'email';
  }
  return null;
}

// The counters one booking used, stored with it so a cancellation can give them back.
export const bookingCounters = (vkey, ekey, nowMs) => [
  [`RATE#${vkey}`, `B#${utcDay(nowMs)}`], [`EMAIL#${ekey}`, `B#${utcDay(nowMs)}`], ['BOOKTOTAL', `D#${utcDay(nowMs)}`],
];

// New bookings per UTC day across all visitors, chat and calendar together.
export async function takeTotalBooking(store, limits, nowMs) {
  return store.increment('BOOKTOTAL', `D#${utcDay(nowMs)}`, { max: limits.bookingsPerDayTotal, expiresAt: secondsFrom(nowMs, 2) });
}

// Sign-in emails to the owner: a few an hour, a few more a day, whoever presses the button.
export async function takeOwnerLinkEmail(store, limits, nowMs) {
  const exp = secondsFrom(nowMs, 2);
  if (!(await store.increment('OWNERLINK', `H#${utcHour(nowMs)}`, { max: limits.ownerLinksPerHour, expiresAt: exp }))) return false;
  return store.increment('OWNERLINK', `D#${utcDay(nowMs)}`, { max: limits.ownerLinksPerDay, expiresAt: exp });
}

export async function takeOwnerMessage(store, vkey, limits, nowMs) {
  return store.increment(`RATE#${vkey}`, `M#${utcDay(nowMs)}`, { max: limits.ownerMessagesPerDay, expiresAt: secondsFrom(nowMs, 2) });
}

export async function takeNotification(store, limits, nowMs) {
  return store.increment('NOTIFY', `H#${utcHour(nowMs)}`, { max: limits.notificationsPerHour, expiresAt: secondsFrom(nowMs, 2) });
}

// True the first time it's called for a key (per period); used to notify the owner once.
export async function firstTime(store, key, nowMs, keepDays) {
  return store.putIfAbsent({ pk: 'SPEND', sk: `N#${key}`, at: new Date(nowMs).toISOString(), expiresAt: secondsFrom(nowMs, keepDays) });
}

// Reserve the worst case before a model call, settle with the real cost after it.
export class Budget {
  constructor(store, { dailyUsd, monthlyUsd }, clock = () => Date.now()) {
    this.store = store;
    this.dailyMicro = Math.round(dailyUsd * 1e6);
    this.monthlyMicro = Math.round(monthlyUsd * 1e6);
    this.clock = clock;
  }

  async reserve(micro) {
    const now = this.clock();
    const day = `D#${utcDay(now)}`;
    const month = `M#${utcMonth(now)}`;
    const amount = Math.max(1, Math.ceil(micro));
    if (!(await this.store.increment('SPEND', day, { by: amount, max: this.dailyMicro, expiresAt: secondsFrom(now, 40) }))) {
      throw new LimitReached('budget_day');
    }
    if (!(await this.store.increment('SPEND', month, { by: amount, max: this.monthlyMicro, expiresAt: secondsFrom(now, 400) }))) {
      await this.store.add('SPEND', day, -amount);
      throw new LimitReached('budget_month');
    }
    return { amount, day, month };
  }

  async settle(reservation, actualMicro) {
    const delta = Math.ceil(actualMicro) - reservation.amount;
    if (delta === 0) return;
    await this.store.add('SPEND', reservation.day, delta);
    await this.store.add('SPEND', reservation.month, delta);
  }

  async refund(reservation) {
    await this.settle(reservation, 0);
  }

  async spent() {
    const now = this.clock();
    const [d, m] = await Promise.all([
      this.store.get('SPEND', `D#${utcDay(now)}`),
      this.store.get('SPEND', `M#${utcMonth(now)}`),
    ]);
    return { dayUsd: (d?.v || 0) / 1e6, monthUsd: (m?.v || 0) / 1e6 };
  }
}
