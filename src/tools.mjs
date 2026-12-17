// The things the model is allowed to do. Every argument is untrusted: validate first.
//
// The model never books a meeting or sends a message by itself. book_meeting and message_owner only
// *propose*: they validate the details and show the visitor a card with a Confirm button. The action runs in
// confirmPending(), which the handler calls only when the visitor clicks that button (a request carrying the
// pending ID, with no model call). Prompt injection can therefore produce a card, but never an action the
// visitor didn't click. Our evaluation found that relying on the prompt ("confirm first") failed on every
// model tested.

import { randomUUID } from 'node:crypto';
import * as v from './validate.mjs';
import { openTimesForVisitor, allOpenTimes, timeIdOf, msOfTimeId, startOfLocalDay, formatTime, zoneLabel } from './slots.mjs';
import { emailKey, takeBooking, takeOwnerMessage } from './limits.mjs';
import { buildIcs, googleCalendarUrl, outlookCalendarUrl } from './ics.mjs';
import { bookingEmail, messageEmail } from './notify.mjs';

const DAY = 86_400_000;
export const PENDING_TTL_MS = 30 * 60_000;
const error = (message, extra = {}) => ({ error: message, ...extra });

export const TOOL_SPECS = {
  find_open_times: {
    name: 'find_open_times',
    description: 'List open meeting times with the site owner. Use when the visitor wants to meet, talk, have a call, or asks when the owner is free for a meeting. Times in the result are already in the visitor\'s time zone and are shown to the visitor as buttons. Offer only times from this result; never invent or convert times.',
    inputSchema: {
      json: {
        type: 'object',
        properties: {
          from_date: { type: 'string', description: 'Optional first day to search, YYYY-MM-DD in the visitor\'s calendar.' },
          part_of_day: { type: 'string', enum: ['any', 'morning', 'afternoon'], description: 'Optional, in the visitor\'s time zone.' },
        },
        additionalProperties: false,
      },
    },
  },
  book_meeting: {
    name: 'book_meeting',
    description: 'Prepare a meeting booking at one of the times from find_open_times, once the visitor has chosen a time and given their name, email address and a short topic. This does NOT book anything: it shows the visitor a card with the details and a Confirm button, and the meeting is booked only if they click it.',
    inputSchema: {
      json: {
        type: 'object',
        properties: {
          time_id: { type: 'string', description: 'The time_id from find_open_times, for example 2026-12-21T10:00Z.' },
          name: { type: 'string', description: 'The visitor\'s name.' },
          email: { type: 'string', description: 'The visitor\'s email address, exactly as they wrote it.' },
          topic: { type: 'string', description: 'What they want to talk about, in a sentence.' },
          company: { type: 'string', description: 'Optional company or organisation.' },
        },
        required: ['time_id', 'name', 'email', 'topic'],
        additionalProperties: false,
      },
    },
  },
  message_owner: {
    name: 'message_owner',
    description: 'Prepare a message from the visitor to the site owner, when the visitor asks you to pass something on or accepts your offer to. Needs their name, email address and message. This does NOT send anything: it shows the visitor a card with a Send button, and the message is sent only if they click it.',
    inputSchema: {
      json: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          email: { type: 'string' },
          message: { type: 'string', description: 'The message for the owner, in the visitor\'s words.' },
        },
        required: ['name', 'email', 'message'],
        additionalProperties: false,
      },
    },
  },
};

export const STATUS_LABELS = {
  find_open_times: 'Checking open times…',
  book_meeting: 'Preparing your booking…',
  message_owner: 'Preparing your message…',
};

// conv: { id, offeredTimes: Set, booked: string|null, pending: object|null }
// visitor: { timeZone, timeZoneValid, locale, key }
export function createToolbox({ settings, store, notifier, conv, visitor, limits, retention, stackUuid, domain = 'example.com', emit, clock = () => Date.now(), log = console }) {
  const rules = settings.availability;
  const owner = settings.name;
  const first = owner.split(' ')[0];
  const vtz = visitor.timeZoneValid ? visitor.timeZone : rules.timeZone;

  async function loadBookings(now) {
    const items = await store.query('BOOKING', { from: timeIdOf(now - DAY), to: timeIdOf(now + (rules.horizonDays + 2) * DAY) });
    return items.map((b) => {
      const startMs = msOfTimeId(b.sk);
      return { startMs, endMs: startMs + (Number(b.durationMinutes) || rules.meetingMinutes) * 60_000 };
    });
  }

  async function offerTimes(now, opts = {}) {
    const bookings = await loadBookings(now);
    const times = openTimesForVisitor(rules, { now, bookings, visitorTimeZone: vtz, locale: visitor.locale, maxResults: 6, maxPerDay: 2, ...opts });
    for (const t of times) conv.offeredTimes.add(t.id);
    if (times.length) {
      emit({ type: 'times', times: times.map(({ id, label, ownerLabel }) => ({ id, label, ownerLabel })), timeZoneLabel: zoneLabel(vtz, now) });
    }
    return times.map((t) => ({ time_id: t.id, visitor_time: t.label, owner_time: t.ownerLabel }));
  }

  function bookingCard(item) {
    const startMs = msOfTimeId(item.sk);
    const endMs = startMs + item.durationMinutes * 60_000;
    const title = `Call with ${owner}`;
    const details = [`Topic: ${item.topic}`, settings.meetingLink ? `Meeting link: ${settings.meetingLink}` : `${first} will email you a meeting link.`].join('\n');
    const cal = { startMs, endMs, title, details, location: settings.meetingLink || '' };
    return {
      timeId: item.sk,
      startUtc: new Date(startMs).toISOString(),
      endUtc: new Date(endMs).toISOString(),
      visitorLabel: formatTime(startMs, vtz, visitor.locale, { zoneName: true }),
      ownerLabel: formatTime(startMs, rules.timeZone, visitor.locale, { zoneName: true }),
      title,
      meetingLink: settings.meetingLink || '',
      calendar: {
        google: googleCalendarUrl(cal),
        outlook: outlookCalendarUrl(cal),
        ics: buildIcs({ uid: `${item.sk}-${conv.id.slice(0, 8)}@portfolio-agent`, startMs, endMs, title, description: details, location: cal.location, url: settings.meetingLink || '', nowMs: clock() }),
      },
    };
  }

  function propose(kind, args, lines, button, title) {
    const pending = { id: randomUUID().slice(0, 8), kind, args, createdAt: clock() };
    conv.pending = pending;
    emit({ type: 'confirm', confirm: { id: pending.id, kind, title, lines, button } });
    return pending;
  }

  const handlers = {
    async find_open_times(input) {
      if (!settings.bookings) return error('Booking meetings is switched off on this site.');
      const now = clock();
      const fromMs = input?.from_date ? startOfLocalDay(input.from_date, vtz) ?? undefined : undefined;
      const partOfDay = ['morning', 'afternoon'].includes(input?.part_of_day) ? input.part_of_day : 'any';
      const times = await offerTimes(now, { fromMs, partOfDay });
      return {
        times,
        visitor_time_zone: zoneLabel(vtz, now),
        meeting_minutes: rules.meetingMinutes,
        note: times.length
          ? 'The visitor sees these times as buttons under your message. Do not list them in your text; in one sentence, ask the visitor to pick one.'
          : `No open times in the next ${rules.horizonDays} days${partOfDay !== 'any' ? ` in the ${partOfDay}` : ''}. Offer to pass a message to ${first}.`,
      };
    },

    async book_meeting(input) {
      if (!settings.bookings) return error('Booking meetings is switched off on this site.');
      const now = clock();
      const checks = {
        time_id: v.timeId(input?.time_id), name: v.name(input?.name), email: v.email(input?.email),
        topic: v.topic(input?.topic), company: v.company(input?.company),
      };
      const bad = Object.values(checks).find((c) => !c.ok);
      if (bad) return error(`${bad.reason}. Ask the visitor for it.`);
      const timeIdValue = checks.time_id.value;
      if (conv.booked) {
        return error(`This conversation already has a meeting booked (${conv.booked}). To change it, offer to pass a message to ${first}.`);
      }
      if (!conv.offeredTimes.has(timeIdValue)) {
        return error('That time was not offered in this conversation. Call find_open_times and let the visitor pick one of its times.');
      }
      const startMs = msOfTimeId(timeIdValue);
      if (!allOpenTimes(rules, { now, bookings: await loadBookings(now) }).includes(startMs)) {
        return error('That time is no longer available.', { reason: 'taken', alternatives: await offerTimes(now) });
      }
      const args = { time_id: timeIdValue, name: checks.name.value, email: checks.email.value, topic: checks.topic.value, company: checks.company.value };
      const visitorLabel = formatTime(startMs, vtz, visitor.locale, { zoneName: true });
      const ownerLabel = formatTime(startMs, rules.timeZone, visitor.locale, { zoneName: true });
      propose('booking', args, [
        `When: ${visitorLabel} (${ownerLabel} for ${first})`,
        `Length: ${rules.meetingMinutes} minutes`,
        `Name: ${args.name}`,
        `Email: ${args.email}`,
        ...(args.company ? [`Company: ${args.company}`] : []),
        `Topic: ${args.topic}`,
      ], 'Confirm booking', `Book a call with ${first}?`);
      return {
        status: 'NOT_BOOKED_YET',
        note: 'Nothing is booked yet. The visitor now sees a card with all the details and a "Confirm booking" button. In one or two sentences, ask them to check the card and click the button. Do not repeat the details, and do not say the meeting is booked.',
        visitor_time: visitorLabel,
      };
    },

    async message_owner(input) {
      const checks = { name: v.name(input?.name), email: v.email(input?.email), message: v.ownerMessage(input?.message) };
      const bad = Object.values(checks).find((c) => !c.ok);
      if (bad) return error(`${bad.reason}. Ask the visitor for it.`);
      const args = { name: checks.name.value, email: checks.email.value, message: checks.message.value };
      propose('message', args, [
        `From: ${args.name} <${args.email}>`,
        `Message: ${args.message.length > 400 ? `${args.message.slice(0, 399)}…` : args.message}`,
      ], 'Send message', `Send this to ${first}?`);
      return {
        status: 'NOT_SENT_YET',
        note: 'Nothing is sent yet. The visitor now sees a card with the message and a "Send message" button. In one sentence, ask them to check it and click the button. Do not repeat the message, and do not say it was sent.',
      };
    },
  };

  // Runs a proposal after the visitor clicked its button. Returns { ok, text } for the chat.
  async function confirmPending(id) {
    const p = conv.pending;
    const now = clock();
    if (!p || p.id !== id || now - p.createdAt > PENDING_TTL_MS) {
      return { ok: false, text: 'That confirmation is no longer valid. Ask again and I\'ll prepare it.' };
    }
    conv.pending = null;

    if (p.kind === 'booking') {
      const a = p.args;
      if (conv.booked) return { ok: false, text: 'This conversation already has a meeting booked.' };
      const startMs = msOfTimeId(a.time_id);
      if (!allOpenTimes(rules, { now, bookings: await loadBookings(now) }).includes(startMs)) {
        const alt = await offerTimes(now);
        return { ok: false, text: alt.length ? 'Sorry, that time was just taken. Here are other open times.' : 'Sorry, that time was just taken, and there are no other open times right now.' };
      }
      const limited = await takeBooking(store, visitor.key, emailKey(a.email, stackUuid), limits, now);
      if (limited) {
        return { ok: false, text: limited === 'email' ? 'This email address already booked a meeting today.' : `The booking limit for today was reached. I can pass a message to ${first} instead.` };
      }
      const item = {
        pk: 'BOOKING', sk: a.time_id, name: a.name, email: a.email, topic: a.topic, company: a.company,
        visitorTimeZone: vtz, ownerTimeZone: rules.timeZone, durationMinutes: rules.meetingMinutes,
        conversationId: conv.id, createdAt: new Date(now).toISOString(),
        expiresAt: Math.floor((startMs + retention.bookingDaysAfter * DAY) / 1000),
      };
      if (!(await store.putIfAbsent(item))) {
        await offerTimes(now);
        return { ok: false, text: 'Sorry, someone booked that time a moment ago. Here are other open times.' };
      }
      conv.booked = a.time_id;
      const card = bookingCard(item);
      const ownerCal = { startMs, endMs: startMs + rules.meetingMinutes * 60_000, title: `Call with ${a.name}`, details: `${a.email}\n${a.topic}`, location: settings.meetingLink || '' };
      try {
        const mail = bookingEmail({
          ownerName: owner, conversationId: conv.id, domain,
          booking: { ...item, timeId: a.time_id, ownerLabel: formatTime(startMs, rules.timeZone, 'en-GB', { zoneName: true }), visitorLabel: card.visitorLabel, meetingLink: settings.meetingLink },
          calendar: { google: googleCalendarUrl(ownerCal), outlook: outlookCalendarUrl(ownerCal) },
        });
        await notifier.send(mail.subject, mail.body);
      } catch (err) {
        log.error?.(JSON.stringify({ event: 'notify_failed', kind: 'booking', error: err?.name || String(err) }));
      }
      emit({ type: 'booking', booking: card });
      return { ok: true, text: `Booked: ${card.visitorLabel}. ${first} has been notified and may email you at ${a.email}. Use the buttons below to add it to your calendar.` };
    }

    if (p.kind === 'message') {
      const a = p.args;
      if (!(await takeOwnerMessage(store, visitor.key, limits, now))) {
        return { ok: false, text: `The limit for messages to ${first} today was reached. Please use the contact page.` };
      }
      await store.put({
        pk: 'MESSAGE', sk: `${new Date(now).toISOString()}#${randomUUID().slice(0, 6)}`,
        ...a, conversationId: conv.id, expiresAt: Math.floor(now / 1000) + retention.ownerMessageDays * 86400,
      });
      try {
        const mail = messageEmail({ ownerName: owner, msg: a, conversationId: conv.id });
        await notifier.send(mail.subject, mail.body);
      } catch (err) {
        log.error?.(JSON.stringify({ event: 'notify_failed', kind: 'message', error: err?.name || String(err) }));
      }
      emit({ type: 'message_sent', ok: true });
      return { ok: true, text: `Sent. ${first} will reply to ${a.email} by email.` };
    }
    return { ok: false, text: 'That confirmation is no longer valid.' };
  }

  const enabled = settings.bookings ? ['find_open_times', 'book_meeting', 'message_owner'] : ['message_owner'];

  return {
    specs: enabled.map((n) => ({ toolSpec: TOOL_SPECS[n] })),
    statusLabel: (n) => STATUS_LABELS[n] || 'Working…',
    confirmPending,
    async execute(name, input) {
      const handler = enabled.includes(name) ? handlers[name] : null;
      if (!handler) return error(`Unknown tool ${name}.`);
      if (input === null || typeof input !== 'object' || Array.isArray(input)) return error('Invalid arguments.');
      return handler(input);
    },
  };
}
