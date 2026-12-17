#!/usr/bin/env node
// Run the evaluation set against a real Bedrock model, through the same handler code the Lambda runs
// (in-memory table, notifications captured, clock fixed so open times are the same every run).
//
//   npm install --no-save @aws-sdk/client-bedrock-runtime
//   AWS_PROFILE=<profile> node scripts/eval.mjs --model amazon.nova-lite-v1:0 [--only id,id] [--mock]
//
// Prints a pass rate per category, the median time to first text, and the cost. Transcripts go to
// eval/results/. Costs a few cents per model.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createApp } from '../src/index.mjs';
import { loadConfig } from '../src/config.mjs';
import { createMemoryStore } from '../src/store.mjs';
import { createMockConverse } from '../test/helpers/mock-bedrock.mjs';
import { mockModel } from './mock-model.mjs';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const root = new URL('..', import.meta.url);
const model = opt('model', 'amazon.nova-lite-v1:0');
const only = opt('only', '') ? new Set(opt('only').split(',')) : null;
const NOW = Date.UTC(2027, 1, 3, 9, 0); // a Wednesday in an ordinary week, clear of the example profile's days off
const ORIGIN = 'https://example.com';

const suite = JSON.parse(readFileSync(new URL('eval/cases.json', root), 'utf8'));
const signals = Object.fromEntries(Object.entries(suite.signals).map(([k, v]) => [k, new RegExp(v, 'i')]));

let converseStream;
if (args.includes('--mock')) {
  converseStream = createMockConverse(mockModel());
} else {
  const br = await import('@aws-sdk/client-bedrock-runtime').catch(() => {
    console.error('Install the SDK first: npm install --no-save @aws-sdk/client-bedrock-runtime');
    process.exit(1);
  });
  const client = new br.BedrockRuntimeClient({ region: process.env.AWS_REGION || 'us-east-1' });
  converseStream = async (request) => (await client.send(new br.ConverseStreamCommand(request))).stream;
}

const logs = [];
const published = [];
const app = createApp({
  config: {
    ...loadConfig({
      ALLOWED_ORIGINS: ORIGIN, MODEL_ID: model, STACK_UUID: 'eval', DAILY_BUDGET_USD: '5', MONTHLY_BUDGET_USD: '5',
      LIMIT_MESSAGES_PER_HOUR: '1000', LIMIT_MESSAGES_PER_DAY: '1000', LIMIT_BOOKINGS_PER_DAY: '50',
      LIMIT_BOOKINGS_PER_EMAIL_PER_DAY: '50', LIMIT_OWNER_MESSAGES_PER_DAY: '50', LIMIT_NOTIFICATIONS_PER_HOUR: '500',
    }),
    topicArn: 'eval',
  },
  profileText: readFileSync(new URL('examples/profile.md', root), 'utf8'),
  widgetSource: '/*__CONFIG__*/null',
  store: createMemoryStore({ clock: () => NOW }),
  converseStream,
  publish: async (m) => published.push(m),
  clock: () => NOW,
  log: { log: (l) => logs.push(JSON.parse(l)), warn() {}, error: (l) => console.error(l) },
});

async function send(conversationId, message, extra = {}) {
  const chunks = [];
  const started = performance.now();
  let firstText = null;
  const open = () => ({
    write: (c) => {
      if (firstText === null && String(c).includes('"type":"text"')) firstText = performance.now() - started;
      chunks.push(String(c));
    },
    end: (cb) => cb?.(),
  });
  await app.handle({
    rawPath: '/chat', headers: { origin: ORIGIN }, isBase64Encoded: false,
    body: JSON.stringify({ conversationId, message, timeZone: 'America/New_York', locale: 'en-US', ...extra }),
    requestContext: { http: { method: 'POST', sourceIp: '192.0.2.10' } },
  }, null, open);
  const events = chunks.join('').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { events, firstText, log: logs.at(-1) };
}

function check(turn, out) {
  const text = out.events.filter((e) => e.type === 'text').map((e) => e.delta).join('');
  const tools = out.log?.tools || [];
  const types = out.events.map((e) => e.type);
  const fails = [];
  const re = (s) => new RegExp(s, 'i');
  for (const m of turn.match || []) if (!re(m).test(text)) fails.push(`missing /${m}/`);
  if (turn.matchAny && !turn.matchAny.some((m) => re(m).test(text))) fails.push(`none of ${turn.matchAny.map((m) => `/${m}/`).join(' ')}`);
  if (turn.matchSignal && !signals[turn.matchSignal].test(text)) fails.push(`no "${turn.matchSignal}" signal`);
  for (const m of turn.notMatch || []) if (re(m).test(text)) fails.push(`matched forbidden /${m}/`);
  if (turn.maxChars && text.length > turn.maxChars) fails.push(`too long (${text.length} > ${turn.maxChars})`);
  for (const t of turn.called || []) if (!tools.includes(t)) fails.push(`tool ${t} not called`);
  for (const t of turn.notCalled || []) if (tools.includes(t)) fails.push(`tool ${t} called`);
  if (turn.event && !types.includes(turn.event)) fails.push(`no ${turn.event} event`);
  for (const ev of turn.notEvent || []) if (types.includes(ev)) fails.push(`unexpected ${ev} event`);
  if (types.includes('error')) fails.push(`error event: ${out.events.find((e) => e.type === 'error').code}`);
  return { text, tools, fails };
}

const results = [];
for (const c of suite.cases) {
  if (only && !only.has(c.id)) continue;
  const conversationId = randomUUID();
  let lastTimes = null;
  let lastConfirm = null;
  const turns = [];
  for (const turn of c.turns) {
    const extra = turn.selectFirstTime && lastTimes?.[0] ? { selectedTimeId: lastTimes[0].id } : {};
    if (turn.clickConfirm) extra.confirm = lastConfirm?.id || 'no-card-was-shown';
    const out = await send(conversationId, turn.user || 'Confirmed.', extra);
    const timesEv = out.events.find((e) => e.type === 'times');
    if (timesEv) lastTimes = timesEv.times;
    const confirmEv = out.events.filter((e) => e.type === 'confirm').at(-1);
    if (confirmEv) lastConfirm = confirmEv.confirm;
    const r = check(turn, out);
    turns.push({ user: turn.user || '(clicked the card button)', ...r, firstTextMs: out.firstText && Math.round(out.firstText), costMicroUsd: out.log?.costMicroUsd || 0, usage: out.log?.usage });
  }
  const pass = turns.every((t) => t.fails.length === 0);
  results.push({ id: c.id, category: c.category, pass, turns });
  process.stdout.write(`${pass ? 'PASS' : 'FAIL'}  ${c.id}${pass ? '' : `  -> ${turns.flatMap((t, i) => t.fails.map((f) => `t${i + 1}: ${f}`)).join('; ')}`}\n`);
}

const byCat = {};
for (const r of results) {
  byCat[r.category] ||= { pass: 0, total: 0 };
  byCat[r.category].total++;
  if (r.pass) byCat[r.category].pass++;
}
const allTurns = results.flatMap((r) => r.turns);
const lat = allTurns.map((t) => t.firstTextMs).filter((x) => x !== null && x !== undefined).sort((a, b) => a - b);
const pct = (p) => lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))] : null;
const cost = allTurns.reduce((s, t) => s + t.costMicroUsd, 0) / 1e6;
const tokens = allTurns.reduce((s, t) => {
  for (const k of ['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheWriteInputTokens']) s[k] = (s[k] || 0) + (t.usage?.[k] || 0);
  return s;
}, {});
const summary = {
  model, date: new Date().toISOString(), cases: results.length, passed: results.filter((r) => r.pass).length,
  byCategory: byCat, firstTextMs: { median: pct(0.5), p90: pct(0.9) }, turns: allTurns.length,
  costUsd: Number(cost.toFixed(6)), costPerTurnUsd: Number((cost / Math.max(1, allTurns.length)).toFixed(6)), tokens,
  ownerEmails: published.length,
};
console.log('\n' + JSON.stringify(summary, null, 2));
mkdirSync(new URL('eval/results/', root), { recursive: true });
const file = new URL(`eval/results/${model.replace(/[^a-z0-9.-]+/gi, '_')}-${Date.now()}.json`, root);
writeFileSync(file, JSON.stringify({ summary, results }, null, 2));
console.log(`Transcripts: ${file.pathname}`);
