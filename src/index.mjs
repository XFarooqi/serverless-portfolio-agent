// Lambda function URL handler (response streaming). Routes:
//   GET  /widget.js  the embeddable widget, with the owner's public settings injected
//   GET  /health     liveness check, no model call
//   POST /chat       one visitor message in, NDJSON event stream out (see specs/.../contracts/http-api.md)

import { readFileSync } from 'node:fs';
import { loadConfig, normalizeOrigin } from './config.mjs';
import { parseProfile } from './profile.mjs';
import { staticSystemText, contextText, systemBlocks } from './prompt.mjs';
import { runTurn, trimHistory, trimForStorage, ModelBusy } from './agent.mjs';
import { createToolbox } from './tools.mjs';
import { Budget, LimitReached, takeVisitorMessage, visitorKey, firstTime } from './limits.mjs';
import { createNotifier, ceilingEmail, snsPublisher } from './notify.mjs';
import { createDynamoStore } from './store.mjs';
import { priceFor } from './pricing.mjs';
import * as v from './validate.mjs';

const MAX_BODY = 8192;

const lower = (h = {}) => Object.fromEntries(Object.entries(h).map(([k, val]) => [k.toLowerCase(), val]));

function safeJsonForScript(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

export function createApp({
  config, profileText, widgetSource, store, converseStream, publish, clock = () => Date.now(), log = console, allowAnyOrigin = false,
}) {
  const { settings, body, errors } = parseProfile(profileText);
  if (errors.length) throw new Error(`profile.md has problems: ${errors.join('; ')}`);
  const staticText = staticSystemText(settings, body);
  const price = priceFor(config.modelId, process.env);
  if (!price.known) log.warn?.(JSON.stringify({ event: 'unknown_model_price', model: config.modelId }));
  const budget = new Budget(store, { dailyUsd: config.dailyBudgetUsd, monthlyUsd: config.monthlyBudgetUsd }, clock);
  const notifier = createNotifier({ topicArn: config.topicArn, store, limits: config.limits, clock, publish, log });
  const contactUrl = settings.contact || settings.site || '';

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

    const simple = async (status, type, payload, extra = {}) => {
      const out = openStream(responseStream, { statusCode: status, headers: { 'content-type': type, ...extra } });
      out.write(payload);
      await new Promise((resolve) => out.end(resolve));
    };
    const json = (status, obj) => simple(status, 'application/json', JSON.stringify(obj), { 'cache-control': 'no-store' });

    if (method === 'GET' && path === '/widget.js') {
      return simple(200, 'text/javascript; charset=utf-8', widgetBody, { 'cache-control': 'public, max-age=300' });
    }
    if (method === 'GET' && path === '/health') {
      return json(200, { ok: true, model: config.modelId });
    }
    if (method === 'OPTIONS') return simple(204, 'text/plain', '');
    if (method !== 'POST' || path !== '/chat') return json(404, { error: 'not_found' });

    // ---- POST /chat: checks that cost nothing come first ----
    let raw = event.body || '';
    if (event.isBase64Encoded) raw = Buffer.from(raw, 'base64').toString('utf8');
    if (raw.length > MAX_BODY) return json(413, { error: 'too_large' });
    let req;
    try { req = JSON.parse(raw); } catch { return json(400, { error: 'bad_request' }); }
    if (!req || typeof req !== 'object' || Array.isArray(req)) return json(400, { error: 'bad_request' });

    const origin = normalizeOrigin(headers.origin || '');
    if (!allowAnyOrigin && (!origin || !config.allowedOrigins.includes(origin))) return json(403, { error: 'origin_not_allowed' });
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
      const toolbox = createToolbox({
        settings, store, notifier, conv, limits: config.limits, retention: config.retention, stackUuid: config.stackUuid, domain: config.siteDomain, emit, clock, log,
        visitor: { timeZone: req.timeZone, timeZoneValid, locale, key: vkey },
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

      const system = systemBlocks(staticText, contextText(settings, { nowMs: now, visitorTimeZone: req.timeZone, visitorTimeZoneValid: timeZoneValid, locale }));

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

  return { handle, settings, publicConfig };
}

// ---- Lambda entry point ----------------------------------------------------------------------------------

let appPromise;
async function productionApp() {
  const config = loadConfig();
  const [store, br, publish] = await Promise.all([
    createDynamoStore({ tableName: config.tableName, region: config.region }),
    import('@aws-sdk/client-bedrock-runtime'),
    snsPublisher(config.region),
  ]);
  const client = new br.BedrockRuntimeClient({ region: config.region });
  return createApp({
    config,
    profileText: readFileSync(new URL('./profile.md', import.meta.url), 'utf8'),
    widgetSource: readFileSync(new URL('./widget.js', import.meta.url), 'utf8'),
    store,
    publish,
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
