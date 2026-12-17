#!/usr/bin/env node
// Local server: the demo pages, the widget and the real handler code, with an in-memory table.
//   node scripts/dev-server.mjs --mock                     rule-based stand-in model, no AWS needed
//   AWS_PROFILE=... node scripts/dev-server.mjs            real Bedrock (npm install @aws-sdk/client-bedrock-runtime first)
// Options: --port 8787  --profile examples/profile.md  --model <bedrock model id>  --limits-low
//          --calendar-fixtures   calendar addresses https://fixtures.test/<file>.ics read test/fixtures/ical/<file>.ics
// Owner notifications (bookings, sign-in links) are printed to this terminal instead of being emailed.
// Pages: / (demo with chat and inline calendar), /spa/, /book (shareable calendar), /owner (owner page).

import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/index.mjs';
import { loadConfig } from '../src/config.mjs';
import { createMemoryStore } from '../src/store.mjs';
import { mockModel } from './mock-model.mjs';
import { createMockConverse } from '../test/helpers/mock-bedrock.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : def; };
const flag = (name) => args.includes(`--${name}`);
const root = new URL('..', import.meta.url);
const port = Number(opt('port', 8787));
const origin = `http://localhost:${port}`;
const mock = flag('mock');

const config = loadConfig({
  ...process.env,
  ALLOWED_ORIGINS: origin,
  MODEL_ID: opt('model', process.env.MODEL_ID || ''),
  ...(flag('limits-low') ? { LIMIT_MESSAGES_PER_HOUR: '5', DAILY_BUDGET_USD: '0.002' } : {}),
});
config.topicArn = 'local';
config.publicBaseUrl = origin; // links in owner emails point at this server

let converseStream;
if (mock) {
  converseStream = createMockConverse(mockModel());
} else {
  let br;
  try {
    br = await import('@aws-sdk/client-bedrock-runtime');
  } catch {
    console.error('Real mode needs the Bedrock SDK locally: npm install --no-save @aws-sdk/client-bedrock-runtime\nOr run with --mock.');
    process.exit(1);
  }
  const client = new br.BedrockRuntimeClient({ region: config.region });
  converseStream = async (request) => (await client.send(new br.ConverseStreamCommand(request))).stream;
}

// Locally, connected calendars can come from the test fixtures instead of the internet.
const fetchCalendar = flag('calendar-fixtures') ? async (url) => {
  const m = /^https:\/\/fixtures\.test\/([a-z0-9-]+\.ics)$/.exec(String(url).replace(/^webcal:/, 'https:'));
  if (!m) return { error: 'http_404' };
  try { return { text: readFileSync(new URL(`test/fixtures/ical/${m[1]}`, root), 'utf8') }; } catch { return { error: 'http_404' }; }
} : undefined;

const app = createApp({
  config,
  profileText: readFileSync(new URL(opt('profile', 'examples/profile.md'), root), 'utf8'),
  widgetSource: readFileSync(new URL('widget/widget.js', root), 'utf8'),
  pages: {
    book: readFileSync(new URL('pages/book.html', root), 'utf8'),
    owner: readFileSync(new URL('pages/owner.html', root), 'utf8'),
    ownerJs: readFileSync(new URL('pages/owner.js', root), 'utf8'),
  },
  store: createMemoryStore(),
  fetchCalendar,
  converseStream,
  publish: async (input) => console.log(`\n----- email to the owner -----\nSubject: ${input.Subject}\n\n${input.Message}\n------------------------------\n`),
  log: { log: (l) => console.log(l), warn: (l) => console.warn(l), error: (l) => console.error(l) },
});

const page = (file) => readFileSync(new URL(`demo/${file}`, root), 'utf8').replace('__WIDGET_SRC__', opt('widget-url', '/widget.js'));

http.createServer(async (req, res) => {
  const url = new URL(req.url, origin);
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(page('index.html'));
  }
  if (req.method === 'GET' && url.pathname.startsWith('/spa')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(page('spa.html'));
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const event = {
    rawPath: url.pathname,
    rawQueryString: url.search.slice(1),
    headers: req.headers,
    body: Buffer.concat(chunks).toString('utf8'),
    isBase64Encoded: false,
    requestContext: { http: { method: req.method, sourceIp: req.socket.remoteAddress } },
  };
  const open = (stream, meta) => { stream.writeHead(meta.statusCode, meta.headers); return stream; };
  try {
    await app.handle(event, res, open);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
}).listen(port, () => {
  console.log(`Demo: ${origin}  (single-page demo: ${origin}/spa/)  model: ${mock ? 'local mock' : config.modelId}`);
});
