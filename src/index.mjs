// Lambda function URL handler (response streaming). Routes:
//   GET  /widget.js      the embeddable widget (chat and calendar), with the owner's public settings injected
//   GET  /health         liveness check, no model call
//   POST /chat           one visitor message in, NDJSON event stream out (specs/001-portfolio-agent/contracts)
//   GET  /availability   open times for the booking calendar; POST /book books one (no model call)
//   GET  /book           the shareable full-page calendar
//   GET  /booking.ics    one booking as a calendar file (secret key from the owner email)
//   GET  /feed/<secret>.ics  the owner's bookings subscription
//   GET  /owner, /owner.js, POST /owner/api/*   the owner page (specs/002-booking-calendar/contracts)

import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { loadConfig, normalizeOrigin } from './config.mjs';
import { parseProfile } from './profile.mjs';
import { staticSystemText, contextText, systemBlocks } from './prompt.mjs';
import { runTurn, trimHistory, trimForStorage, ModelBusy } from './agent.mjs';
import { createToolbox } from './tools.mjs';
import { Budget, LimitReached, takeVisitorMessage, visitorKey, firstTime } from './limits.mjs';
import { createNotifier, ceilingEmail, snsPublisher, sesSender } from './notify.mjs';
import { createDynamoStore } from './store.mjs';
import { createAvailability } from './availability.mjs';
import { createBookingDesk, createCalendarRoutes, PAGE_HEADERS } from './calendar-api.mjs';
import { createOwner } from './owner.mjs';
import { createBusy } from './busy.mjs';
import { createGoogle } from './google.mjs';
import { priceFor } from './pricing.mjs';
import * as v from './validate.mjs';

const MAX_BODY = 8192;

const lower = (h = {}) => Object.fromEntries(Object.entries(h).map(([k, val]) => [k.toLowerCase(), val]));

function safeJsonForScript(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

// The owner page's tab icon: the owner's initial on their accent color, like the avatar on the page. A data: URL,
// so the browser never asks the function for /favicon.ico (the page's CSP allows img-src data:).
export function ownerIcon(name, accent) {
  const color = /^#[0-9a-fA-F]{6}$/.test(accent || '') ? accent : '#2563eb';
  const letter = (Array.from(String(name || '').trim())[0] || '?').toUpperCase()
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${color}"/>`
    + `<text x="32" y="46" text-anchor="middle" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="42" font-weight="700" fill="#fff">${letter}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function createApp({
  config, profileText, widgetSource, pages = {}, store, converseStream, publish, sendEmail, clock = () => Date.now(), log = console, allowAnyOrigin = false,
  fetchCalendar, fetchImpl,
}) {
  const { settings, body, errors } = parseProfile(profileText);
  if (errors.length) throw new Error(`profile.md has problems: ${errors.join('; ')}`);
  // Bookings can be switched on and off on the owner page, so both prompt versions are kept. With the profile's
  // own setting the text is byte-for-byte what feature 001 used.
  const staticTexts = {
    on: staticSystemText({ ...settings, bookings: true }, body),
    off: staticSystemText({ ...settings, bookings: false }, body),
  };
  const price = priceFor(config.modelId, process.env);
  if (!price.known) log.warn?.(JSON.stringify({ event: 'unknown_model_price', model: config.modelId }));
  const budget = new Budget(store, { dailyUsd: config.dailyBudgetUsd, monthlyUsd: config.monthlyBudgetUsd }, clock);
  const notifier = createNotifier({
    topicArn: config.topicArn, store, limits: config.limits, clock, publish, log,
    sendEmail, from: config.notifyFrom, ownerEmail: config.ownerEmail, accent: settings.accent,
  });
  const contactUrl = settings.contact || settings.site || '';
  const availability = createAvailability({ store, profileSettings: settings, cacheMs: config.settingsCacheMs, clock, log });
  const google = createGoogle({
    store, clock, log, domain: config.siteDomain, ...(fetchImpl ? { fetchImpl } : {}),
    notify: (subject, text) => notifier.send(subject, text),
  });
  const busy = createBusy({ store, config, availability, notifier, google, clock, log, ...(fetchCalendar ? { fetchCalendar } : {}) });
  const desk = createBookingDesk({
    profile: settings, store, notifier, limits: config.limits, retention: config.retention, stackUuid: config.stackUuid,
    domain: config.siteDomain, google, clock, log,
  });
  const calendar = createCalendarRoutes({ profile: settings, config, store, desk, availability, busy, clock, log });
  const owner = createOwner({ settings, config, store, desk, availability, busy, notifier, google, clock, log });
  // The owner page shows the owner's name and colors before sign-in (public values only).
  const ownerPage = pages.owner ? pages.owner
    .replace('__OWNER_CONFIG__', safeJsonForScript({ ownerName: settings.name, domain: config.siteDomain, site: settings.site || '', accent: settings.accent }))
    .replace('__OWNER_ICON__', ownerIcon(settings.name, settings.accent)) : '';

  const publicConfig = {
    ownerName: settings.name,
    title: settings.title,
    greeting: settings.greeting,
    suggestions: settings.suggestions,
    accent: settings.accent,
    contactUrl,
    bookings: settings.bookings,
    maxChars: config.limits.maxMessageChars,
    privacyNote: `AI assistant on Amazon Bedrock. Chats are kept for ${config.retention.conversationDays} days, then deleted. Please don't share sensitive information.`,
  };
  const widgetBody = widgetSource.replace('/*__CONFIG__*/null', safeJsonForScript(publicConfig));
  const widgetGzip = gzipSync(Buffer.from(widgetBody, 'utf8'), { level: 9 });

  let pausedCache = { at: 0, value: false };
  async function isPaused() {
    const now = clock();
    if (now - pausedCache.at > config.pauseCacheMs) {
      pausedCache = { at: now, value: Boolean(await store.get('CONFIG', 'PAUSED')) };
    }
    return pausedCache.value;
  }

  const notices = {
    paused: 'The assistant is taking a break right now. Please use the contact page instead.',
    rate_limited: "You've sent a lot of messages in a short time. Please try again a bit later, or use the contact page.",
    conversation_full: 'This conversation is getting long. Start a new chat to keep going.',
    budget: 'The assistant has reached its limit for now. Please use the contact page, or try again later.',
    busy: 'The assistant is busy right now. Please try again in a moment.',
    internal: 'Something went wrong on our side. Please try again, or use the contact page.',
  };

  async function handle(event, responseStream, openStream) {
    const method = event?.requestContext?.http?.method || 'GET';
    const path = event?.rawPath || '/';
    const headers = lower(event?.headers);
    const params = new URLSearchParams(event?.rawQueryString || '');
    // The function's own address, for links in emails and for requests from its own pages.
    const domainName = event?.requestContext?.domainName;
    const baseUrl = config.publicBaseUrl || (domainName ? `https://${domainName}` : '');
    const origin = normalizeOrigin(headers.origin || '');
    const siteOrigin = allowAnyOrigin || (origin && config.allowedOrigins.includes(origin));
    const selfOrigin = Boolean(origin && baseUrl && origin === normalizeOrigin(baseUrl));

    const simple = async (status, type, payload, extra = {}) => {
      const out = openStream(responseStream, { statusCode: status, headers: { 'content-type': type, ...extra } });
      out.write(payload);
      await new Promise((resolve) => out.end(resolve));
    };
    const json = (status, obj) => simple(status, 'application/json', JSON.stringify(obj), { 'cache-control': 'no-store' });
    const readBody = () => {
      const raw = event.body || '';
      return event.isBase64Encoded ? Buffer.from(raw, 'base64').toString('utf8') : raw;
    };

    if (method === 'GET' && path === '/widget.js') {
      const extra = { 'cache-control': 'public, max-age=300', vary: 'accept-encoding' };
      if (/\bgzip\b/.test(headers['accept-encoding'] || '')) {
        return simple(200, 'text/javascript; charset=utf-8', widgetGzip, { ...extra, 'content-encoding': 'gzip' });
      }
      return simple(200, 'text/javascript; charset=utf-8', widgetBody, extra);
    }
    if (method === 'GET' && path === '/health') {
      return json(200, { ok: true, model: config.modelId });
    }
    if (method === 'OPTIONS') return simple(204, 'text/plain', '');

    // ---- booking calendar (no model calls) ----
    if (method === 'GET' && path === '/availability') {
      const r = await calendar.getAvailability({ baseUrl });
      return json(r.status, r.body);
    }
    if (method === 'POST' && path === '/book') {
      if (!siteOrigin && !selfOrigin) return json(403, { error: 'origin_not_allowed' });
      const r = await calendar.postBook({ raw: readBody(), sourceIp: event?.requestContext?.http?.sourceIp, baseUrl });
      return json(r.status, r.body);
    }
    if (method === 'GET' && path === '/book' && pages.book) {
      return simple(200, 'text/html; charset=utf-8', pages.book, PAGE_HEADERS);
    }
    if (method === 'GET' && path === '/booking.ics') {
      const ics = await calendar.getBookingIcs(params);
      if (!ics) return json(404, { error: 'not_found' });
      return simple(200, 'text/calendar; charset=utf-8', ics, { 'cache-control': 'no-store', 'content-disposition': 'attachment; filename="booking.ics"' });
    }
    const feed = /^\/feed\/([A-Za-z0-9_-]{20,100})\.ics$/.exec(path);
    if (method === 'GET' && feed) {
      const ics = await calendar.getFeed(feed[1]);
      if (!ics) return json(404, { error: 'not_found' });
      return simple(200, 'text/calendar; charset=utf-8', ics, { 'cache-control': 'no-store' });
    }

    // ---- owner page ----
    if ((path === '/owner' || path === '/owner.js' || path.startsWith('/owner/api/') || path === '/owner/google/callback')) {
      if (method === 'GET' && path === '/owner' && ownerPage) return simple(200, 'text/html; charset=utf-8', ownerPage, PAGE_HEADERS);
      if (method === 'GET' && path === '/owner/google/callback') {
        const outcome = await google.callback({ code: params.get('code') || '', state: params.get('state') || '', error: params.get('error') || '' });
        return simple(302, 'text/plain', '', { location: `/owner#google=${outcome}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
      }
      if (method === 'GET' && path === '/owner.js' && pages.ownerJs) return simple(200, 'text/javascript; charset=utf-8', pages.ownerJs, PAGE_HEADERS);
      if (method === 'POST' && path.startsWith('/owner/api/')) {
        if (!selfOrigin && !allowAnyOrigin) return json(403, { error: 'origin_not_allowed' });
        const raw = readBody();
        if (raw.length > 16_384) return json(413, { error: 'too_large' });
        const r = await owner.handle(path.slice('/owner/api/'.length), raw, { authorization: headers.authorization || '', baseUrl });
        return json(r.status, r.body);
      }
      return json(404, { error: 'not_found' });
    }

    if (method !== 'POST' || path !== '/chat') return json(404, { error: 'not_found' });

    // ---- POST /chat: checks that cost nothing come first ----
    const raw = readBody();
    if (raw.length > MAX_BODY) return json(413, { error: 'too_large' });
    let req;
    try { req = JSON.parse(raw); } catch { return json(400, { error: 'bad_request' }); }
    if (!req || typeof req !== 'object' || Array.isArray(req)) return json(400, { error: 'bad_request' });

    if (!siteOrigin) return json(403, { error: 'origin_not_allowed' });
    if (!v.isUuidV4(req.conversationId)) return json(400, { error: 'bad_request', reason: 'conversationId' });
    const message = v.visitorMessage(req.message, config.limits.maxMessageChars);
    if (!message.ok) return json(400, { error: 'bad_request', reason: message.reason });

    const timeZoneValid = v.isTimeZone(req.timeZone);
    const locale = v.normalizeLocale(req.locale);
    const conversationId = req.conversationId.toLowerCase();
    const started = clock();
    let firstTextAt = null;

    const out = openStream(responseStream, {
      statusCode: 200,
      headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' },
    });
    const emit = (obj) => {
      if (obj.type === 'text' && firstTextAt === null) firstTextAt = clock();
      out.write(`${JSON.stringify(obj)}\n`);
    };
    const notice = (code) => emit({ type: 'notice', code, text: notices[code], contactUrl });
    const logLine = { event: 'chat', conv: conversationId.slice(0, 8), outcome: 'ok' };

    emit({ type: 'start', conversationId });
    try {
      if (await isPaused()) { notice('paused'); logLine.outcome = 'paused'; return; }

      const now = clock();
      const vkey = visitorKey(event?.requestContext?.http?.sourceIp, config.stackUuid, now);
      if (!(await takeVisitorMessage(store, vkey, config.limits, now))) { notice('rate_limited'); logLine.outcome = 'rate_limited'; return; }

      const saved = await store.get(`CONV#${conversationId}`, 'META');
      const conv = {
        id: conversationId,
        messages: saved?.messages ? JSON.parse(saved.messages) : [],
        offeredTimes: new Set(saved?.offeredTimes || []),
        booked: saved?.booked || null,
        pending: saved?.pending ? JSON.parse(saved.pending) : null,
        visitorTurns: Number(saved?.visitorTurns) || 0,
        createdAt: saved?.createdAt || new Date(now).toISOString(),
      };
      if (conv.visitorTurns >= config.limits.maxVisitorTurns) { notice('conversation_full'); logLine.outcome = 'conversation_full'; return; }

      const save = () => store.put({
        pk: `CONV#${conversationId}`, sk: 'META',
        messages: JSON.stringify(conv.messages), offeredTimes: [...conv.offeredTimes], booked: conv.booked || '',
        pending: conv.pending ? JSON.stringify(conv.pending) : '',
        visitorTurns: conv.visitorTurns, createdAt: conv.createdAt, updatedAt: new Date(clock()).toISOString(),
        expiresAt: Math.floor(clock() / 1000) + config.retention.conversationDays * 86400,
      });
      const view = await availability.current();
      const toolbox = createToolbox({
        settings, store, notifier, conv, limits: config.limits, retention: config.retention, stackUuid: config.stackUuid, domain: config.siteDomain, emit, clock, log,
        visitor: { timeZone: req.timeZone, timeZoneValid, locale, key: vkey },
        view, desk, baseUrl, getBusy: async () => busy.periods(clock(), view.rules, { visitor: true, baseUrl }),
      });

      // The visitor clicked Confirm/Send on a card: run that exact proposal. No model call, no cost.
      if (req.confirm !== undefined) {
        const id = typeof req.confirm === 'string' ? req.confirm.slice(0, 40) : '';
        const kind = conv.pending?.kind || 'none';
        const result = await toolbox.confirmPending(id);
        emit({ type: 'text', delta: result.text });
        conv.messages = trimForStorage([...conv.messages,
          { role: 'user', content: [{ text: `[The visitor clicked the ${kind === 'message' ? 'Send message' : 'Confirm booking'} button.]` }] },
          { role: 'assistant', content: [{ text: result.text }] }]);
        conv.visitorTurns += 1;
        await save();
        Object.assign(logLine, { confirm: kind, outcome: result.ok ? 'confirmed' : 'confirm_failed' });
        return;
      }

      let text = message.value;
      if (typeof req.selectedTimeId === 'string' && conv.offeredTimes.has(req.selectedTimeId)) {
        text += `\n\n[Selected time_id: ${req.selectedTimeId}]`;
      }
      const userMessage = { role: 'user', content: [{ text }] };
      const history = trimHistory([...conv.messages, userMessage], config.historyMessages);

      const promptSettings = { ...settings, availability: { ...settings.availability, timeZone: view.rules.timeZone } };
      const system = systemBlocks(view.bookings ? staticTexts.on : staticTexts.off,
        contextText(promptSettings, { nowMs: now, visitorTimeZone: req.timeZone, visitorTimeZoneValid: timeZoneValid, locale }));

      let result;
      try {
        result = await runTurn({
          converseStream, modelId: config.modelId, system, messages: history, toolbox, emit, budget, price,
          maxRounds: config.maxRounds, maxTokens: config.maxTokens, log,
        });
      } catch (err) {
        if (err instanceof LimitReached) {
          notice('budget');
          logLine.outcome = err.code;
          const period = err.code === 'budget_day' ? 'day' : 'month';
          const key = period === 'day' ? `D#${new Date(now).toISOString().slice(0, 10)}` : `M#${new Date(now).toISOString().slice(0, 7)}`;
          if (await firstTime(store, key, now, period === 'day' ? 2 : 40)) {
            const mail = ceilingEmail({ ownerName: settings.name, period, domain: config.siteDomain, ceilingUsd: period === 'day' ? config.dailyBudgetUsd : config.monthlyBudgetUsd });
            await notifier.send(mail.subject, mail.body).catch((e) => log.error?.(JSON.stringify({ event: 'notify_failed', kind: 'ceiling', error: e?.name })));
          }
          return;
        }
        throw err;
      }

      const added = result.messages.slice(history.length - 1);
      conv.messages = trimForStorage([...conv.messages, ...added]);
      conv.visitorTurns += 1;
      await save();
      Object.assign(logLine, {
        rounds: result.rounds, tools: result.toolsUsed, usage: result.usage, costMicroUsd: result.costMicro,
        outcome: result.interrupted || 'ok',
      });
    } catch (err) {
      if (err instanceof ModelBusy) {
        emit({ type: 'error', code: 'busy', text: notices.busy, contactUrl });
        logLine.outcome = 'busy';
        logLine.error = err.message;
      } else {
        emit({ type: 'error', code: 'internal', text: notices.internal, contactUrl });
        logLine.outcome = 'error';
        logLine.error = `${err?.name || 'Error'}: ${String(err?.message || '').slice(0, 300)}`;
      }
    } finally {
      logLine.ms = clock() - started;
      if (firstTextAt !== null) logLine.firstTextMs = firstTextAt - started;
      log.log?.(JSON.stringify(logLine));
      emit({ type: 'done' });
      await new Promise((resolve) => out.end(resolve));
    }
  }

  return { handle, settings, publicConfig, availability, desk, owner };
}

// ---- Lambda entry point ----------------------------------------------------------------------------------

let appPromise;
async function productionApp() {
  const config = loadConfig();
  const [store, br, publish, sendEmail] = await Promise.all([
    createDynamoStore({ tableName: config.tableName, region: config.region }),
    import('@aws-sdk/client-bedrock-runtime'),
    snsPublisher(config.region),
    config.notifyFrom ? sesSender(config.region) : null,
  ]);
  const client = new br.BedrockRuntimeClient({ region: config.region });
  return createApp({
    config,
    profileText: readFileSync(new URL('./profile.md', import.meta.url), 'utf8'),
    widgetSource: readFileSync(new URL('./widget.js', import.meta.url), 'utf8'),
    pages: {
      book: readFileSync(new URL('./pages/book.html', import.meta.url), 'utf8'),
      owner: readFileSync(new URL('./pages/owner.html', import.meta.url), 'utf8'),
      ownerJs: readFileSync(new URL('./pages/owner.js', import.meta.url), 'utf8'),
    },
    store,
    publish,
    sendEmail: sendEmail || undefined,
    converseStream: async (request) => (await client.send(new br.ConverseStreamCommand(request))).stream,
  });
}

export const handler = globalThis.awslambda
  ? globalThis.awslambda.streamifyResponse(async (event, responseStream) => {
    const open = (rs, meta) => globalThis.awslambda.HttpResponseStream.from(rs, meta);
    let app;
    try {
      appPromise ||= productionApp();
      app = await appPromise;
    } catch (err) {
      appPromise = undefined;
      console.error(JSON.stringify({ event: 'init_failed', error: `${err?.name}: ${err?.message}` }));
      const out = open(responseStream, { statusCode: 500, headers: { 'content-type': 'application/json' } });
      out.write('{"error":"not_configured"}');
      await new Promise((resolve) => out.end(resolve));
      return;
    }
    await app.handle(event, responseStream, open);
  })
  : undefined;
