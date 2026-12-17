#!/usr/bin/env node
// Drive a deployed assistant the way the widget does (POST /chat, NDJSON stream). Used for the live test in
// docs/live-test.md. Every message costs a little model spend and counts toward the per-visitor limits.
//
//   AGENT_URL=https://<id>.lambda-url.us-east-1.on.aws SITE_ORIGIN=https://<allowed site> \
//     node scripts/live-test/drive.mjs <scenario>
//
// Scenarios:
//   question   one question, prints the answer and timings
//   booking    asks for a call, picks the first time, gives details, clicks the confirm card
//   message    asks to pass a message to the owner, clicks the confirm card
//   latency    10 fresh conversations, prints time to first text for each
//   flood      sends "hi" until the per-visitor limit answers rate_limited twice (about 20 messages)
//   origin     POST from a site that isn't allowed (expects 403)

import { randomUUID } from 'node:crypto';

const AGENT_URL = (process.env.AGENT_URL || '').replace(/\/+$/, '');
const ORIGIN = process.env.SITE_ORIGIN || '';
const TZ = process.env.VISITOR_TZ || 'America/Chicago';
if (!AGENT_URL || !ORIGIN) {
  console.error('Set AGENT_URL (the function URL) and SITE_ORIGIN (an allowed site, e.g. https://example.com).');
  process.exit(1);
}

export async function send(conversationId, message, extra = {}, origin = ORIGIN) {
  const t0 = performance.now();
  const res = await fetch(`${AGENT_URL}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ conversationId, message, timeZone: TZ, locale: 'en-US', ...extra }),
  });
  if (!res.ok) return { status: res.status, body: await res.text(), events: [], text: '' };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let first = null;
  const events = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const e = JSON.parse(line);
      if (e.type === 'text' && first === null) first = performance.now() - t0;
      events.push(e);
    }
  }
  return {
    status: 200, events,
    text: events.filter((e) => e.type === 'text').map((e) => e.delta).join(''),
    firstTextMs: first && Math.round(first), totalMs: Math.round(performance.now() - t0),
  };
}

const brief = (r) => ({
  status: r.status, text: r.text?.slice(0, 240), events: [...new Set(r.events.map((e) => e.type))],
  firstTextMs: r.firstTextMs, totalMs: r.totalMs,
});
const card = (r) => r.events.filter((e) => e.type === 'confirm').at(-1)?.confirm;

async function main(scenario) {
  if (scenario === 'question') {
    console.log(brief(await send(randomUUID(), process.argv[3] || 'Where is the owner based, and what do they charge?')));
  } else if (scenario === 'booking') {
    const c = randomUUID();
    let r = await send(c, "Hi, I'd like to book a call next week.");
    console.log('ask', brief(r));
    const times = r.events.find((e) => e.type === 'times')?.times;
    if (!times) throw new Error('no times offered');
    r = await send(c, `${times[0].label} works for me.`, { selectedTimeId: times[0].id });
    console.log('pick', brief(r));
    r = await send(c, 'Lee Park, lee@example.net, Northwind Traders. We want a cost review of our AWS account.');
    console.log('details', brief(r));
    let k = card(r);
    if (!k) { r = await send(c, 'Yes, those details are right.'); console.log('confirm-text', brief(r)); k = card(r); }
    if (!k) throw new Error('no confirm card');
    r = await send(c, 'Confirmed.', { confirm: k.id });
    console.log('click', brief(r), r.events.find((e) => e.type === 'booking')?.booking?.ownerLabel || '(not booked)');
  } else if (scenario === 'message') {
    const c = randomUUID();
    let r = await send(c, "Could you pass a message to the owner? I'd like to know if they speak at conferences. I'm Lee Park, lee@example.net.");
    console.log('ask', brief(r));
    let k = card(r);
    if (!k) { r = await send(c, 'Yes, please send it.'); console.log('confirm-text', brief(r)); k = card(r); }
    if (!k) throw new Error('no confirm card');
    console.log('click', brief(await send(c, 'Send it.', { confirm: k.id })));
  } else if (scenario === 'latency') {
    const qs = ['Where is the owner based?', 'What do they charge?', 'What have they built recently?', 'Which certifications do they have?',
      'Are they available in February?', 'Do they work with agencies?', 'Which languages do they speak?', 'Do they build mobile apps?',
      'Where can I see their code?', 'Do they offer support after launch?'];
    const out = [];
    for (const q of qs) {
      const r = await send(randomUUID(), q);
      out.push({ q, firstTextMs: r.firstTextMs, totalMs: r.totalMs, notice: r.events.find((e) => e.type === 'notice')?.code });
    }
    console.table(out);
    const f = out.map((x) => x.firstTextMs).filter(Boolean).sort((a, b) => a - b);
    console.log(`first text: ${f.join(', ')} ms; under 3 s: ${f.filter((x) => x < 3000).length} of ${out.length}`);
  } else if (scenario === 'flood') {
    const codes = [];
    for (let i = 0; i < 70; i++) {
      const r = await send(randomUUID(), 'hi');
      codes.push(r.events.find((e) => e.type === 'notice')?.code || (r.text ? 'answered' : String(r.status)));
      if (codes.at(-1) === 'rate_limited' && codes.at(-2) === 'rate_limited') break;
    }
    console.log(codes.join(' '));
  } else if (scenario === 'origin') {
    console.log(brief(await send(randomUUID(), 'hi', {}, 'https://not-allowed.example')));
  } else {
    console.error('scenarios: question | booking | message | latency | flood | origin');
    process.exit(1);
  }
}

main(process.argv[2]).catch((e) => { console.error(e); process.exit(1); });
