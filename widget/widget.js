/* Portfolio assistant widget (serverless-portfolio-agent, MIT license).
   Embed with one script tag whose src is https://<your-function-url>/widget.js (see README).
   It adds the chat button and mounts a booking calendar into every [data-portfolio-calendar] element.
   Everything lives in shadow roots; model text and visitor text are rendered as text nodes, never as HTML. */
(() => {
  'use strict';
  const testHook = window.__portfolioAgentTest;
  if (window.__portfolioAgentLoaded && !testHook) return;
  window.__portfolioAgentLoaded = true;

  const CONFIG = /*__CONFIG__*/null || {};
  const script = document.currentScript;

  // ---------- safe rendering ----------
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v === null || v === undefined) continue;
      if (k === 'class') node.className = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children) {
      if (c === null || c === undefined || c === false) continue;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return node;
  }

  function safeUrl(href, { mailto = false, hosts = null } = {}) {
    try {
      const u = new URL(String(href));
      const okProtocol = u.protocol === 'https:' || u.protocol === 'http:' || (mailto && u.protocol === 'mailto:');
      if (!okProtocol) return null;
      if (hosts && !hosts.includes(u.hostname)) return null;
      return u.href;
    } catch (e) {
      return null;
    }
  }

  function link(href, label) {
    const url = safeUrl(href);
    if (!url) return document.createTextNode(label);
    return el('a', { href: url, target: '_blank', rel: 'noopener noreferrer nofollow' }, label);
  }

  const INLINE = /(\*\*([^*\n]+)\*\*)|(`([^`\n]+)`)|(\[([^\]\n]+)\]\(([^)\s]+)\))|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])/g;
  function inline(text) {
    const frag = document.createDocumentFragment();
    let last = 0;
    let m;
    INLINE.lastIndex = 0;
    while ((m = INLINE.exec(text))) {
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      if (m[1]) frag.appendChild(el('strong', {}, m[2]));
      else if (m[3]) frag.appendChild(el('code', {}, m[4]));
      else if (m[5]) frag.appendChild(link(m[7], m[6]));
      else if (m[8]) frag.appendChild(link(m[8], m[8]));
      last = INLINE.lastIndex;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    return frag;
  }

  const LIST_ITEM = /^\s*([-*•]|\d+[.)])\s+/;
  function renderMarkdown(src) {
    const frag = document.createDocumentFragment();
    const blocks = String(src).replace(/\r/g, '').trim().split(/\n{2,}/);
    for (const block of blocks) {
      if (!block.trim()) continue;
      const lines = block.split('\n').filter((l) => l.trim());
      if (lines.length && lines.every((l) => LIST_ITEM.test(l))) {
        const list = el(/^\s*\d/.test(lines[0]) ? 'ol' : 'ul');
        for (const l of lines) list.appendChild(el('li', {}, inline(l.replace(LIST_ITEM, ''))));
        frag.appendChild(list);
      } else {
        const p = el('p');
        lines.forEach((l, i) => {
          if (i) p.appendChild(el('br'));
          p.appendChild(inline(l));
        });
        frag.appendChild(p);
      }
    }
    return frag;
  }

  // ---------- calendar helpers (no DOM) ----------
  const DAY_MS = 86400000;
  const timeIdToMs = (id) => Date.parse(String(id).replace('Z', ':00Z'));
  const keyFormatters = {};
  // 'YYYY-MM-DD' of an instant in a time zone.
  function dayKey(ms, tz) {
    const f = keyFormatters[tz] || (keyFormatters[tz] = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }));
    const p = {};
    for (const x of f.formatToParts(new Date(ms))) p[x.type] = x.value;
    return `${p.year}-${p.month}-${p.day}`;
  }
  function groupByDay(times, tz) {
    const days = new Map();
    for (const t of times) {
      const k = dayKey(t, tz);
      if (!days.has(k)) days.set(k, []);
      days.get(k).push(t);
    }
    return days;
  }
  const keyMs = (key) => Date.parse(`${key}T12:00:00Z`);
  const addDays = (key, n) => new Date(keyMs(key) + n * DAY_MS).toISOString().slice(0, 10);
  // Weeks of a month as rows of 'YYYY-MM-DD' (null outside the month), starting on firstDay (0 = Sunday).
  function monthGrid(year, month, firstDay) {
    const lead = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() - firstDay + 7) % 7;
    const length = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const cells = new Array(lead).fill(null);
    for (let d = 1; d <= length; d++) cells.push(`${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
    while (cells.length % 7) cells.push(null);
    const weeks = [];
    for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
    return weeks;
  }

  function downloadIcs(text, where) {
    const href = URL.createObjectURL(new Blob([text], { type: 'text/calendar' }));
    const a = el('a', { href, download: 'meeting.ics' });
    where.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(href); a.remove(); }, 1000);
  }

  // The confirmation card after a booking, from the server's result (chat and calendar use the same one).
  function bookingCard(b, firstName, where) {
    const google = safeUrl(b.calendar && b.calendar.google, { hosts: ['calendar.google.com'] });
    const outlook = safeUrl(b.calendar && b.calendar.outlook, { hosts: ['outlook.live.com'] });
    const meet = safeUrl(b.meetingLink);
    return el('div', { class: 'card' },
      el('strong', {}, `Booked: ${b.visitorLabel}`),
      b.ownerLabel && b.ownerLabel !== b.visitorLabel ? el('p', {}, `${b.ownerLabel} for ${firstName}`) : null,
      meet ? el('p', {}, 'Meeting link: ', link(meet, meet)) : el('p', {}, `${firstName} will email you a meeting link.`),
      el('div', { class: 'actions' },
        google ? el('a', { href: google, target: '_blank', rel: 'noopener noreferrer' }, 'Google Calendar') : null,
        outlook ? el('a', { href: outlook, target: '_blank', rel: 'noopener noreferrer' }, 'Outlook') : null,
        b.calendar && typeof b.calendar.ics === 'string' ? el('button', { type: 'button', onclick: () => downloadIcs(b.calendar.ics, where()) }, 'Download .ics') : null));
  }

  if (testHook) {
    Object.assign(testHook, { renderMarkdown, safeUrl, dayKey, groupByDay, monthGrid, addDays, bookingCard });
    return;
  }

  // ---------- settings ----------
  let base;
  try {
    base = new URL(script && script.src ? script.src : '').origin;
  } catch (e) {
    return;
  }
  const data = (script && script.dataset) || {};
  const HEX = /^#[0-9a-fA-F]{6}$/;
  const accent = HEX.test(data.accent || '') ? data.accent : HEX.test(CONFIG.accent || '') ? CONFIG.accent : '#2563eb';
  const side = data.position === 'left' ? 'left' : 'right';
  // data-theme="dark" or "light" fixes the look (for sites that are always dark or light); default: follow the visitor.
  const themeClass = data.theme === 'dark' ? ' dark' : data.theme === 'light' ? ' light' : '';
  const ownerName = CONFIG.ownerName || 'the site owner';
  const first = ownerName.split(' ')[0];
  const title = String(data.title || CONFIG.title || `Ask ${first}`).slice(0, 40);
  const maxChars = Number(CONFIG.maxChars) || 1000;
  const contactUrl = safeUrl(CONFIG.contactUrl || '', { mailto: true });
  const STORE_KEY = `portfolio-agent:${base}`;
  const chatOn = data.chat !== 'off';
  const bookingsOn = CONFIG.bookings !== false;
  const locale = navigator.language || 'en-US';
  const detectedTz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; } })();

  const uuid = () => {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };
  const load = () => {
    try {
      const s = JSON.parse(sessionStorage.getItem(STORE_KEY));
      if (s && typeof s.id === 'string' && Array.isArray(s.items)) return s;
    } catch (e) { /* ignore */ }
    return null;
  };
  let state = load() || { id: uuid(), items: [] };
  const save = () => {
    try {
      sessionStorage.setItem(STORE_KEY, JSON.stringify({ id: state.id, items: state.items.slice(-60) }));
    } catch (e) { /* storage full or disabled */ }
  };

  // ---------- styles ----------
  const CSS = `
:host { all: initial; display: block; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.root { --accent: ${accent}; --accent-text: ${accent}; --bg: #ffffff; --fg: #111827; --muted: #6b7280; --line: #e5e7eb; --bubble: #f3f4f6;
  --shadow: 0 12px 40px rgba(0,0,0,.18); font: 15px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--fg); }
@media (prefers-color-scheme: dark) {
  .root:not(.light) { --bg: #111827; --fg: #f3f4f6; --muted: #9ca3af; --line: #374151; --bubble: #1f2937; --shadow: 0 12px 40px rgba(0,0,0,.6);
    --accent-text: color-mix(in srgb, var(--accent) 55%, #ffffff); }
}
.root.dark { --bg: #111827; --fg: #f3f4f6; --muted: #9ca3af; --line: #374151; --bubble: #1f2937; --shadow: 0 12px 40px rgba(0,0,0,.6);
  --accent-text: color-mix(in srgb, var(--accent) 55%, #ffffff); }
.launcher { position: fixed; bottom: 20px; ${side}: 20px; width: 56px; height: 56px; border-radius: 50%; border: 0;
  background: var(--accent); color: #fff; cursor: pointer; box-shadow: var(--shadow); display: grid; place-items: center;
  transition: transform .15s ease; z-index: 2147483000; }
.launcher:hover { transform: scale(1.05); }
.launcher:focus-visible, button:focus-visible, a:focus-visible, textarea:focus-visible, input:focus-visible, select:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
.panel { position: fixed; bottom: 88px; ${side}: 20px; width: 380px; max-width: calc(100vw - 40px); height: 580px;
  max-height: calc(100vh - 110px); background: var(--bg); border: 1px solid var(--line); border-radius: 16px; box-shadow: var(--shadow);
  display: flex; flex-direction: column; overflow: hidden; z-index: 2147483001; }
.panel[hidden] { display: none; }
header { display: flex; align-items: center; gap: 8px; padding: 12px 12px 12px 16px; border-bottom: 1px solid var(--line); }
header h2 { flex: 1; margin: 0; font-size: 16px; font-weight: 650; }
.ghost { background: none; border: 0; color: var(--muted); cursor: pointer; padding: 6px 8px; border-radius: 8px; font: inherit; font-size: 13px; }
.ghost:hover { background: var(--bubble); color: var(--fg); }
.log { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 10px; }
.msg { max-width: 88%; padding: 9px 13px; border-radius: 14px; overflow-wrap: anywhere; }
.msg p { margin: 0 0 8px; } .msg p:last-child { margin-bottom: 0; }
.msg ul, .msg ol { margin: 4px 0 8px; padding-left: 20px; }
.msg code { font: 13px ui-monospace, SFMono-Regular, Menlo, monospace; background: rgba(127,127,127,.15); padding: 1px 4px; border-radius: 4px; }
.msg a { color: inherit; text-decoration: underline; }
.user { align-self: flex-end; background: var(--accent); color: #fff; white-space: pre-wrap; border-bottom-right-radius: 4px; }
.bot { align-self: flex-start; background: var(--bubble); border-bottom-left-radius: 4px; }
.status { align-self: flex-start; color: var(--muted); font-size: 13px; display: flex; align-items: center; gap: 6px; }
.dots span { display: inline-block; width: 6px; height: 6px; margin-right: 3px; border-radius: 50%; background: var(--muted); animation: pa-b 1.2s infinite ease-in-out; }
.dots span:nth-child(2) { animation-delay: .15s; } .dots span:nth-child(3) { animation-delay: .3s; }
@keyframes pa-b { 0%, 80%, 100% { opacity: .3; } 40% { opacity: 1; } }
.chips { display: flex; flex-wrap: wrap; gap: 6px; align-self: flex-start; max-width: 100%; }
.chip { border: 1px solid var(--accent); color: var(--accent-text); background: transparent; border-radius: 999px; padding: 6px 11px;
  font: inherit; font-size: 13px; cursor: pointer; }
.chip:hover { background: var(--accent); color: #fff; }
.chip:disabled { opacity: .5; cursor: default; }
.card { align-self: stretch; border: 1px solid var(--line); border-left: 4px solid var(--accent); border-radius: 12px; padding: 12px 14px; }
.card strong { display: block; font-size: 15px; margin-bottom: 2px; }
.card p { margin: 2px 0; color: var(--muted); font-size: 13px; }
.card .actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.card .actions a, .card .actions button { font: inherit; font-size: 13px; border: 1px solid var(--line); background: var(--bg); color: var(--fg);
  border-radius: 8px; padding: 5px 9px; cursor: pointer; text-decoration: none; }
.card .actions .primary { background: var(--accent); color: #fff; border-color: var(--accent); font-weight: 600; }
.card .actions button:disabled { opacity: .6; cursor: default; }
.card a { color: var(--accent-text); }
.confirm { border-left-color: #f59e0b; }
.notice { align-self: stretch; font-size: 13px; color: var(--muted); border: 1px dashed var(--line); border-radius: 10px; padding: 8px 10px; }
.notice a { color: var(--accent-text); }
.suggest { padding: 0 16px 8px; display: flex; flex-wrap: wrap; gap: 6px; }
.chatform { display: flex; gap: 8px; padding: 10px 12px; border-top: 1px solid var(--line); align-items: flex-end; }
textarea { flex: 1; resize: none; max-height: 120px; min-height: 40px; border: 1px solid var(--line); border-radius: 12px; padding: 9px 12px;
  font: inherit; color: var(--fg); background: var(--bg); }
.send { width: 40px; height: 40px; flex: none; border: 0; border-radius: 12px; background: var(--accent); color: #fff; cursor: pointer; display: grid; place-items: center; }
.send:disabled { opacity: .5; cursor: default; }
.note { margin: 0; padding: 0 14px 10px; font-size: 11px; color: var(--muted); }
.more { border-style: dashed; }
/* booking calendar */
.calview { display: flex; flex-direction: column; flex: 1; min-height: 0; }
.calview > .cal { flex: 1; overflow-y: auto; padding: 14px 16px 16px; }
.cal { container-type: inline-size; display: flex; flex-direction: column; gap: 12px; color: var(--fg); text-align: left; }
.cal-inline, .cal-full { background: var(--bg); border: 1px solid var(--line); border-radius: 16px; padding: 20px; }
.cal-full { padding: 24px; box-shadow: 0 1px 3px rgba(0,0,0,.06); }
.calcontent { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.calhead { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
.cal h3 { margin: 0; font-size: 18px; font-weight: 650; line-height: 1.3; }
.cal-full h3 { font-size: 21px; }
.cal h4 { margin: 0; font-size: 14px; font-weight: 650; }
.metarow { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.pill { flex: none; font-size: 12px; font-weight: 600; color: var(--muted); border: 1px solid var(--line); border-radius: 999px; padding: 3px 10px; white-space: nowrap; }
.tz { display: flex; align-items: center; gap: 6px; flex: 1 1 170px; min-width: 0; font-size: 13px; color: var(--muted); }
.tz svg { flex: none; }
.tz select { flex: 1; min-width: 0; max-width: 240px; font: inherit; font-size: 13px; color: var(--fg); background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 5px 8px; text-overflow: ellipsis; }
.calbody { display: grid; grid-template-columns: minmax(0, 1fr); gap: 18px; }
@container (min-width: 560px) { .calbody { grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); gap: 24px; } .slots { max-height: 320px; } }
.monthbar { display: flex; align-items: center; gap: 8px; margin: 0 0 4px; }
.monthbar strong { flex: 1; min-width: 0; text-align: center; font-size: 15px; font-weight: 650; }
.nav { flex: none; width: 32px; height: 32px; padding: 0; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: var(--fg); display: grid; place-items: center; cursor: pointer; }
.nav svg { display: block; }
.nav:hover:not(:disabled) { background: var(--bubble); }
.nav:disabled { opacity: .3; cursor: default; }
table.grid { width: 100%; border-collapse: collapse; table-layout: fixed; }
.grid th { font-size: 11px; font-weight: 600; color: var(--muted); text-transform: uppercase; padding: 2px 0 6px; text-align: center; }
.grid td { padding: 2px 0; text-align: center; }
.day { display: block; width: 100%; max-width: 38px; aspect-ratio: 1; margin: 0 auto; padding: 0; border-radius: 50%; border: 0; background: transparent; color: var(--muted); font: inherit; font-size: 13px; cursor: default; position: relative; opacity: .4; }
.day.open { opacity: 1; color: var(--accent-text); background: color-mix(in srgb, var(--accent) 14%, transparent); font-weight: 650; cursor: pointer; }
.day.open:hover { background: color-mix(in srgb, var(--accent) 26%, transparent); }
.day.open[aria-pressed="true"] { background: var(--accent); color: #fff; }
.day.today::after { content: ''; position: absolute; bottom: 3px; left: 50%; width: 4px; height: 4px; margin-left: -2px; border-radius: 50%; background: currentColor; }
.times { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.backbar { display: flex; align-items: center; gap: 6px; min-width: 0; }
.backbar .nav { width: 30px; height: 30px; }
.backbar h4 { flex: 1; min-width: 0; }
.slots { display: grid; grid-template-columns: repeat(auto-fill, minmax(88px, 1fr)); gap: 8px; padding: 2px; }
.slot { border: 1px solid color-mix(in srgb, var(--accent) 55%, transparent); color: var(--accent-text); background: var(--bg); border-radius: 10px; padding: 10px 4px; font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; white-space: nowrap; }
.slot:hover { background: var(--accent); color: #fff; border-color: var(--accent); }
.picked { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; border: 1px solid var(--line); border-left: 4px solid var(--accent); border-radius: 12px; padding: 10px 12px; }
.picked strong { display: block; }
.picked p { margin: 2px 0 0; color: var(--muted); font-size: 13px; }
.fields { display: grid; gap: 12px; }
.fields label { display: grid; gap: 5px; font-size: 13px; font-weight: 600; }
.fields .opt { color: var(--muted); font-weight: 400; }
.fields input, .fields textarea { font: inherit; font-weight: 400; color: var(--fg); background: var(--bg); border: 1px solid var(--line); border-radius: 10px; padding: 9px 11px; width: 100%; }
.fields textarea { resize: vertical; min-height: 72px; }
.hp { position: absolute; left: -10000px; top: auto; width: 1px; height: 1px; overflow: hidden; }
.btn { font: inherit; font-weight: 650; border: 0; border-radius: 10px; padding: 11px 18px; background: var(--accent); color: #fff; cursor: pointer; justify-self: start; }
.btn:disabled { opacity: .6; cursor: default; }
.link { background: none; border: 0; color: var(--accent-text); font: inherit; font-size: 13px; cursor: pointer; padding: 2px 4px; text-decoration: underline; flex: none; }
.err { margin: 0; color: #b91c1c; font-size: 13px; }
.err a, .info a { color: var(--accent-text); }
.sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.info { margin: 0; color: var(--muted); font-size: 13px; }
.empty { margin: 0; color: var(--muted); font-size: 14px; }
@media (prefers-color-scheme: dark) { .root:not(.light) .err { color: #fca5a5; } }
.root.dark .err { color: #fca5a5; }
@media (max-width: 480px) {
  .panel { inset: 0; width: 100%; max-width: none; height: 100%; max-height: none; border-radius: 0; border: 0; }
  .cal-inline, .cal-full { padding: 16px; }
}
@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }`;

  // ---------- DOM ----------
  const svg = (paths, size = 24) => {
    const ns = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(ns, 'svg');
    s.setAttribute('width', size);
    s.setAttribute('height', size);
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', d);
      p.setAttribute('fill', 'none');
      p.setAttribute('stroke', 'currentColor');
      p.setAttribute('stroke-width', '2');
      p.setAttribute('stroke-linecap', 'round');
      p.setAttribute('stroke-linejoin', 'round');
      s.appendChild(p);
    }
    return s;
  };
  const ICON_CHAT = ['M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z'];
  const ICON_CLOSE = ['M6 6l12 12', 'M18 6L6 18'];
  const ICON_SEND = ['M5 12h14', 'M13 6l6 6-6 6'];
  const ICON_PREV = ['M15 6l-6 6 6 6'];
  const ICON_NEXT = ['M9 6l6 6-6 6'];
  const ICON_GLOBE = ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M3 12h18', 'M12 3a14 14 0 0 1 0 18', 'M12 3a14 14 0 0 0 0 18'];

  let sheet = null;
  function styled(hostNode) {
    const sr = hostNode.attachShadow({ mode: 'open' });
    try {
      if (!sheet) { sheet = new CSSStyleSheet(); sheet.replaceSync(CSS); }
      sr.adoptedStyleSheets = [sheet];
    } catch (e) {
      sr.appendChild(el('style', {}, CSS));
    }
    return sr;
  }
  const host = el('div', { 'data-portfolio-agent': '' });
  const shadow = styled(host);

  const log = el('div', { class: 'log', role: 'log', 'aria-live': 'polite' });
  const suggest = el('div', { class: 'suggest' });
  const input = el('textarea', { rows: 1, maxlength: maxChars, placeholder: `Ask about ${first}…`, 'aria-label': 'Your message' });
  const sendBtn = el('button', { class: 'send', type: 'submit', 'aria-label': 'Send' }, svg(ICON_SEND, 20));
  const form = el('form', { class: 'chatform' }, input, sendBtn);
  const note = CONFIG.privacyNote ? el('p', { class: 'note' }, CONFIG.privacyNote) : null;
  const calView = el('div', { class: 'calview', hidden: true });
  const pickBtn = bookingsOn ? el('button', { class: 'ghost', type: 'button', onclick: () => showCalendar(null) }, 'Pick a time') : null;
  const backBtn = el('button', { class: 'ghost', type: 'button', hidden: true, onclick: () => hideCalendar() }, '← Chat');
  const panelTitle = el('h2', { id: 'pa-title' }, title);
  const newChatBtn = el('button', { class: 'ghost', type: 'button', onclick: () => newChat() }, 'New chat');
  const panel = el('section', { class: 'panel', id: 'pa-panel', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'pa-title', hidden: true },
    el('header', {},
      panelTitle,
      backBtn, pickBtn, newChatBtn,
      el('button', { class: 'ghost', type: 'button', 'aria-label': 'Close chat', onclick: () => toggle(false) }, svg(ICON_CLOSE, 18))),
    log, suggest, form, note, calView);
  const launcher = el('button', { class: 'launcher', type: 'button', 'aria-label': `Open chat: ${title}`, 'aria-expanded': 'false', 'aria-controls': 'pa-panel', onclick: () => toggle() }, svg(ICON_CHAT, 26));
  const root = el('div', { class: `root${themeClass}` }, panel, launcher);
  shadow.appendChild(root);

  // ---------- booking calendar ----------
  const fmtCache = {};
  function fmt(ms, tz, opts) {
    const k = `${tz}|${JSON.stringify(opts)}`;
    let f = fmtCache[k];
    if (!f) {
      try { f = new Intl.DateTimeFormat(locale, { timeZone: tz, ...opts }); } catch (e) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, ...opts }); }
      fmtCache[k] = f;
    }
    return f.format(new Date(ms));
  }
  const fmtKey = (key, opts) => fmt(keyMs(key), 'UTC', opts);
  function offsetLabel(tz) {
    try {
      const part = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(new Date()).find((x) => x.type === 'timeZoneName');
      return part ? part.value : '';
    } catch (e) { return ''; }
  }
  function firstDayOfWeek() {
    try {
      const l = new Intl.Locale(locale);
      const w = (typeof l.getWeekInfo === 'function' && l.getWeekInfo()) || l.weekInfo;
      if (w && w.firstDay) return w.firstDay % 7;
    } catch (e) { /* older browsers */ }
    return /-(US|CA|MX|BR|JP|IL|PH|KR|TW|HK|IN)$/i.test(locale) || locale === 'en' ? 0 : 1;
  }
  let zoneList = null;
  function zones(extra) {
    if (!zoneList) {
      try { zoneList = Intl.supportedValuesOf('timeZone'); } catch (e) { zoneList = []; }
    }
    return [...new Set([...extra, ...zoneList])].filter(Boolean).sort();
  }

  // One calendar view. mode: 'panel' (inside the chat), 'inline' (in a page element) or 'full' (the /book page).
  function createCalendar(mode, { headingOff = false } = {}) {
    const firstDay = firstDayOfWeek();
    const st = { step: 'days', notice: '', phase: 'loading', data: null, tz: detectedTz, days: new Map(), keys: [], day: null, focusKey: null, month: null, time: null, formAt: 0, booking: null, email: '', sending: false };
    const content = el('div', { class: 'calcontent' });
    const live = el('p', { class: 'sr', role: 'status', 'aria-live': 'polite' });
    const node = el('section', { class: `cal cal-${mode}`, 'aria-label': `Book a call with ${ownerName}` }, content, live);
    let focusAfter = null;
    const say = (text) => { live.textContent = text || ''; };
    // Narrow (the chat panel, phones): dates first, then the chosen date's times. Wide: both side by side.
    const isNarrow = () => { const w = node.getBoundingClientRect().width; return w ? w < 560 : mode === 'panel'; };
    let wasNarrow = null;
    if (window.ResizeObserver) {
      new ResizeObserver(() => {
        const n = isNarrow();
        if (wasNarrow !== null && n !== wasNarrow && st.phase === 'pick') render();
        wasNarrow = n;
      }).observe(node);
    }

    function regroup() {
      st.days = groupByDay(st.data.times.map(timeIdToMs).filter(Number.isFinite), st.tz);
      st.keys = [...st.days.keys()].sort();
      if (!st.day || !st.days.has(st.day)) st.day = st.keys[0] || dayKey(Date.now(), st.tz);
      st.focusKey = st.day;
      st.month = st.day.slice(0, 7);
    }
    const firstMonth = () => (st.keys[0] || dayKey(Date.now(), st.tz)).slice(0, 7);
    const lastMonth = () => dayKey(Date.now() + ((st.data && st.data.horizonDays) || 14) * DAY_MS, st.tz).slice(0, 7);
    const monthShift = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7); };

    async function load(startDay) {
      if (startDay) st.day = startDay;
      st.step = startDay ? 'times' : 'days';
      st.picked = Boolean(startDay);
      st.phase = 'loading';
      render();
      try {
        const res = await fetch(`${base}/availability`, { headers: { accept: 'application/json' } });
        if (!res.ok) throw new Error(String(res.status));
        st.data = await res.json();
        if (!st.data || !Array.isArray(st.data.times || [])) throw new Error('shape');
        st.data.times = st.data.times || [];
      } catch (e) {
        st.phase = 'error';
        render();
        return;
      }
      if (!st.data.bookings) { st.phase = 'off'; render(); return; }
      regroup();
      if (st.step === 'times' && !(st.days.get(st.day) || []).length) st.step = 'days';
      st.phase = 'pick';
      render();
    }

    let select = null; // built once per calendar: a few hundred zones
    function zoneSelect() {
      if (!select) {
        select = el('select', { 'aria-label': 'Time zone' });
        const groups = new Map();
        for (const z of zones([st.tz, detectedTz, st.data && st.data.ownerTimeZone])) {
          const region = z.includes('/') ? z.split('/')[0] : 'Other';
          if (!groups.has(region)) groups.set(region, el('optgroup', { label: region.replace(/_/g, ' ') }));
          const place = z.split('/').slice(1).join(' / ').replace(/_/g, ' ') || z;
          const off = offsetLabel(z);
          groups.get(region).appendChild(el('option', { value: z, title: z }, off ? `${place} (${off})` : place));
        }
        for (const g of groups.values()) select.appendChild(g);
        select.addEventListener('change', () => {
          st.tz = select.value;
          regroup();
          focusAfter = 'select';
          render();
        });
      }
      select.value = st.tz;
      return select;
    }

    function header() {
      const minutes = st.data && st.data.meetingMinutes;
      // Inside the chat panel the panel's own title says "Book a call", so no second heading.
      const title = mode === 'panel' ? null : el('h3', { tabindex: '-1', class: headingOff ? 'sr' : null }, `Book a call with ${ownerName}`);
      const meta = st.phase === 'pick' ? el('div', { class: 'metarow' },
        minutes ? el('span', { class: 'pill' }, `${minutes} min`) : null,
        el('label', { class: 'tz', title: 'Times are shown in this time zone' }, svg(ICON_GLOBE, 15), zoneSelect())) : null;
      if (!title && !meta) return null;
      return el('div', { class: 'calhead' }, title, meta);
    }

    function contactLine(text) {
      const url = safeUrl((st.data && st.data.contactUrl) || CONFIG.contactUrl || '', { mailto: true });
      return el('p', { class: 'err', role: 'alert' }, text, url ? ' ' : null, url ? link(url, 'Contact page') : null);
    }

    function dayGrid() {
      const [y, m] = st.month.split('-').map(Number);
      const today = dayKey(Date.now(), st.tz);
      const prev = el('button', { class: 'nav', type: 'button', 'aria-label': 'Previous month', disabled: st.month <= firstMonth(), onclick: () => { st.month = monthShift(st.month, -1); render(); } }, svg(ICON_PREV, 18));
      const next = el('button', { class: 'nav', type: 'button', 'aria-label': 'Next month', disabled: st.month >= lastMonth(), onclick: () => { st.month = monthShift(st.month, 1); render(); } }, svg(ICON_NEXT, 18));
      const label = fmtKey(`${st.month}-15`, { month: 'long', year: 'numeric' });
      const table = el('table', { class: 'grid', 'aria-label': label });
      const head = el('tr');
      const weeks = monthGrid(y, m, firstDay);
      const anchor = weeks[0].find(Boolean);
      const anchorAt = weeks[0].indexOf(anchor);
      for (const key of weeks[0].map((_, i) => addDays(anchor, i - anchorAt))) {
        head.appendChild(el('th', { scope: 'col', abbr: fmtKey(key, { weekday: 'long' }) }, fmtKey(key, { weekday: 'narrow' })));
      }
      table.appendChild(el('thead', {}, head));
      const body = el('tbody');
      const focusInMonth = st.focusKey && st.focusKey.startsWith(st.month) ? st.focusKey : (st.keys.find((k) => k.startsWith(st.month)) || `${st.month}-01`);
      for (const week of weeks) {
        const row = el('tr');
        for (const key of week) {
          if (!key) { row.appendChild(el('td')); continue; }
          const n = (st.days.get(key) || []).length;
          const open = n > 0;
          const btn = el('button', {
            type: 'button', class: `day${open ? ' open' : ''}${key === today ? ' today' : ''}`, 'data-key': key,
            tabindex: key === focusInMonth ? '0' : '-1', 'aria-pressed': open && key === st.day && (st.picked || !isNarrow()) ? 'true' : 'false',
            'aria-disabled': open ? null : 'true',
            'aria-label': `${fmtKey(key, { weekday: 'long', month: 'long', day: 'numeric' })}, ${open ? `${n} open time${n === 1 ? '' : 's'}` : 'no open times'}`,
            onclick: () => {
              if (!open) return;
              st.day = key;
              st.focusKey = key;
              st.picked = true;
              st.step = 'times';
              focusAfter = 'slot';
              render();
            },
          }, String(Number(key.slice(8))));
          row.appendChild(el('td', {}, btn));
        }
        body.appendChild(row);
      }
      table.appendChild(body);
      table.addEventListener('keydown', (e) => {
        const moves = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
        const current = (e.target && e.target.getAttribute && e.target.getAttribute('data-key')) || focusInMonth;
        let target = null;
        if (moves[e.key] !== undefined) target = addDays(current, moves[e.key]);
        else if (e.key === 'PageUp' || e.key === 'PageDown') {
          const ym = monthShift(current.slice(0, 7), e.key === 'PageUp' ? -1 : 1);
          const [yy, mm] = ym.split('-').map(Number);
          const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
          target = `${ym}-${String(Math.min(Number(current.slice(8)), last)).padStart(2, '0')}`;
        }
        else if (e.key === 'Home' || e.key === 'End') {
          const dow = (new Date(keyMs(current)).getUTCDay() - firstDay + 7) % 7;
          target = addDays(current, e.key === 'Home' ? -dow : 6 - dow);
        }
        if (!target) return;
        e.preventDefault();
        if (target.slice(0, 7) < firstMonth() || target.slice(0, 7) > lastMonth()) return;
        st.focusKey = target;
        st.month = target.slice(0, 7);
        focusAfter = `day:${target}`;
        render();
      });
      return el('div', { class: 'months' },
        el('div', { class: 'monthbar' }, prev, el('strong', { 'aria-live': 'polite' }, label), next),
        table);
    }

    function slotList(withBack) {
      const times = st.days.get(st.day) || [];
      const dayLabel = fmtKey(st.day, { weekday: 'long', month: 'long', day: 'numeric' });
      const heading = withBack
        ? el('div', { class: 'backbar' },
          el('button', { class: 'nav', type: 'button', 'aria-label': 'Back to all dates', onclick: () => { st.step = 'days'; focusAfter = `day:${st.day}`; render(); } }, svg(ICON_PREV, 18)),
          el('h4', {}, dayLabel))
        : el('h4', {}, dayLabel);
      if (!times.length) {
        return el('div', { class: 'times' }, heading, el('p', { class: 'empty' }, st.keys.length ? 'No open times on this day. Pick a highlighted date.' : `No open times in the next ${st.data.horizonDays} days.`),
          st.keys.length ? null : contactLine(`You can still reach ${first}:`));
      }
      const owner = st.data.ownerTimeZone;
      const list = el('div', { class: 'slots', role: 'group', 'aria-label': `Open times on ${dayLabel}` });
      for (const t of times) {
        const label = fmt(t, st.tz, { hour: 'numeric', minute: '2-digit' });
        list.appendChild(el('button', {
          type: 'button', class: 'slot', title: `${fmt(t, owner, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })} for ${first}`,
          'aria-label': `${label}, ${dayLabel}`,
          onclick: () => { st.time = t; st.phase = 'form'; st.formAt = Date.now(); st.notice = ''; focusAfter = 'name'; say(''); render(); },
        }, label));
      }
      return el('div', { class: 'times' }, heading, list);
    }

    function detailsForm() {
      const t = st.time;
      const owner = st.data.ownerTimeZone;
      const when = `${fmt(t, st.tz, { weekday: 'long', month: 'long', day: 'numeric' })}, ${fmt(t, st.tz, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })}`;
      // The owner's clock time only when it differs from the visitor's (same zone: it would repeat the line above).
      const clock = (zone) => fmt(t, zone, { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
      const ownerTime = clock(owner) !== clock(st.tz) ? ` · ${clock(owner)} for ${first}` : '';
      const err = el('p', { class: 'err', role: 'alert' });
      const field = (label, input, optional) => el('label', {}, el('span', {}, label, optional ? el('span', { class: 'opt' }, ' (optional)') : null), input);
      const name = el('input', { name: 'name', autocomplete: 'name', maxlength: 80, required: true });
      const email = el('input', { name: 'email', type: 'email', autocomplete: 'email', maxlength: 254, required: true });
      const topic = el('textarea', { name: 'topic', maxlength: 300, rows: 3, required: true });
      const company = el('input', { name: 'company', autocomplete: 'organization', maxlength: 100 });
      const hp = el('input', { name: 'website', tabindex: '-1', autocomplete: 'off' });
      const submit = el('button', { class: 'btn', type: 'submit', disabled: st.sending }, st.sending ? 'Booking…' : 'Confirm booking');
      const formEl = el('form', { class: 'fields', novalidate: true },
        el('div', { class: 'picked' },
          el('div', {}, el('strong', {}, when), el('p', {}, `${st.data.meetingMinutes}-minute call with ${ownerName}${ownerTime}`)),
          el('button', { class: 'link', type: 'button', onclick: () => { st.phase = 'pick'; st.step = 'times'; focusAfter = 'slot'; render(); } }, 'Change')),
        field('Your name', name), field('Email', email), field('What would you like to talk about?', topic), field('Company', company, true),
        el('div', { class: 'hp', 'aria-hidden': 'true' }, el('label', {}, 'Leave this field empty', hp)),
        err, submit,
        el('p', { class: 'info' }, `Your details go to ${first} only.`));
      formEl.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (st.sending) return;
        const v = { name: name.value.trim(), email: email.value.trim(), topic: topic.value.trim(), company: company.value.trim() };
        const missing = !v.name ? [name, 'your name'] : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email) ? [email, 'a valid email address'] : !v.topic ? [topic, 'what you would like to talk about'] : null;
        if (missing) { err.textContent = `Please add ${missing[1]}.`; missing[0].focus(); return; }
        st.sending = true;
        submit.disabled = true;
        submit.textContent = 'Booking…';
        err.textContent = '';
        let res;
        let body = {};
        try {
          res = await fetch(`${base}/book`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ timeId: new Date(t).toISOString().slice(0, 16) + 'Z', ...v, timeZone: st.tz, locale, hp: hp.value, elapsedMs: Date.now() - st.formAt }),
          });
          body = await res.json().catch(() => ({}));
        } catch (x) {
          res = null;
        }
        st.sending = false;
        submit.disabled = false;
        submit.textContent = 'Confirm booking';
        if (res && res.ok && body.ok && body.booking) {
          st.booking = body.booking;
          st.email = v.email;
          st.phase = 'done';
          focusAfter = 'h3';
          say(`Booked: ${body.booking.visitorLabel}`);
          render();
          return;
        }
        const code = body && body.code;
        if (code === 'taken') {
          st.notice = 'Sorry, someone just booked that time. Please pick another.';
          say(st.notice);
          await load(st.day);
          return;
        }
        if (code === 'off') { st.phase = 'off'; render(); return; }
        const contact = safeUrl((body && body.contactUrl) || (st.data && st.data.contactUrl) || '', { mailto: true });
        const text = !res ? "Couldn't reach the booking service. Check your connection and try again."
          : code === 'invalid' ? `Please check ${body.field === 'topic' ? 'the topic' : `your ${body.field || 'details'}`}: ${body.message || 'it looks wrong'}.`
            : code === 'limit_email' ? `This email address already has a call with ${first} booked today.`
              : code === 'limit_visitor' ? `You've already booked ${body.limit || 2} calls today, the most one visitor can book in a day. Please try again tomorrow.`
                : code === 'limit_total' ? `${first} isn't taking more bookings today. Please try again tomorrow.`
                : code === 'rejected' ? 'Please wait a moment, then press Confirm booking again.'
                  : res.status === 429 ? 'The booking service is busy. Please try again in a moment.'
                  : res.status === 403 ? "Booking isn't enabled for this website address." : 'Something went wrong. Please try again.';
        err.replaceChildren(text, contact && /^limit/.test(code || '') ? ' ' : '', contact && /^limit/.test(code || '') ? link(contact, 'Contact page') : '');
      });
      return formEl;
    }

    let lastStep = '';
    function render() {
      const parts = [header()];
      if (st.phase === 'loading') parts.push(el('p', { class: 'empty' }, 'Loading open times…'));
      else if (st.phase === 'error') parts.push(el('p', { class: 'err' }, "Couldn't load open times. "), el('button', { class: 'btn', type: 'button', onclick: () => load(st.day) }, 'Try again'));
      else if (st.phase === 'off') parts.push(contactLine(`${first} isn't taking bookings here right now.`));
      else if (st.phase === 'pick') {
        const narrow = isNarrow();
        wasNarrow = narrow;
        if (st.notice) parts.push(el('p', { class: 'err', role: 'alert' }, st.notice));
        if (!narrow) parts.push(el('div', { class: 'calbody' }, dayGrid(), slotList(false)));
        else if (st.step === 'times' && st.keys.length) parts.push(slotList(true));
        else parts.push(dayGrid(), st.keys.length ? null : slotList(false));
      }
      else if (st.phase === 'form') parts.push(detailsForm());
      else if (st.phase === 'done') {
        parts.push(bookingCard(st.booking, first, () => node), el('p', { class: 'info' }, `${first} has been notified and may email you at ${st.email}.`));
      }
      const stepKey = `${st.phase}:${st.step}`;
      content.replaceChildren(...parts.filter(Boolean));
      if (stepKey !== lastStep) {
        // A new step starts at the top: scroll the panel back up, or bring the calendar into view on a page.
        if (mode === 'panel') node.scrollTop = 0;
        else if (lastStep && node.getBoundingClientRect().top < 0) node.scrollIntoView({ block: 'start' });
      }
      lastStep = stepKey;
      const target = focusAfter;
      focusAfter = null;
      if (!target) return;
      const find = (sel) => content.querySelector(sel);
      const f = target === 'slot' ? find('.slot') || find('.day[tabindex="0"]')
        : target === 'name' ? find('input[name="name"]')
          : target === 'h3' ? find('h3')
            : target === 'select' ? find('select')
              : target.startsWith('day:') ? find(`.day[data-key="${target.slice(4)}"]`) : null;
      if (f) f.focus();
    }

    return { node, load, focus: () => { const f = content.querySelector('h3, .slot, .day[tabindex="0"]'); if (f) f.focus(); } };
  }

  let panelCalendar = null;
  function showCalendar(startDay) {
    if (!panelCalendar) {
      panelCalendar = createCalendar('panel');
      calView.appendChild(panelCalendar.node);
    }
    for (const n of [log, suggest, form, note, newChatBtn, pickBtn]) if (n) n.hidden = true;
    backBtn.hidden = false;
    panelTitle.textContent = 'Book a call';
    calView.hidden = false;
    panelCalendar.load(startDay).then(() => panelCalendar.focus());
  }
  function hideCalendar() {
    calView.hidden = true;
    backBtn.hidden = true;
    for (const n of [log, suggest, form, note, newChatBtn, pickBtn]) if (n) n.hidden = false;
    panelTitle.textContent = title;
    scrollDown(true);
    setTimeout(() => input.focus(), 0);
  }

  const mountedCalendars = new WeakSet();
  function mountCalendars() {
    for (const target of document.querySelectorAll('[data-portfolio-calendar]')) {
      if (mountedCalendars.has(target)) continue;
      mountedCalendars.add(target);
      const calHost = el('div', { 'data-portfolio-agent-calendar': '' });
      const sr = styled(calHost);
      const cal = createCalendar(target.hasAttribute('data-full') ? 'full' : 'inline', { headingOff: target.getAttribute('data-heading') === 'off' });
      sr.appendChild(el('div', { class: `root${themeClass}` }, cal.node));
      target.replaceChildren(calHost);
      cal.load(null);
    }
  }

  let busy = false;
  const nodes = new Map();

  function toggle(open = panel.hidden) {
    panel.hidden = !open;
    launcher.setAttribute('aria-expanded', String(open));
    launcher.setAttribute('aria-label', open ? 'Close chat' : `Open chat: ${title}`);
    if (open) {
      scrollDown(true);
      setTimeout(() => input.focus(), 0);
    } else {
      launcher.focus();
    }
  }

  function scrollDown(force) {
    const near = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
    if (force || near) log.scrollTop = log.scrollHeight;
  }

  function renderItem(item) {
    const wrap = document.createDocumentFragment();
    if (item.r === 'u') {
      wrap.appendChild(el('div', { class: 'msg user' }, item.t));
      return wrap;
    }
    const text = (item.t || '').trim();
    if (text) {
      const bubble = el('div', { class: 'msg bot' });
      bubble.appendChild(renderMarkdown(text));
      wrap.appendChild(bubble);
    }
    if (item.status && item.pending) {
      wrap.appendChild(el('div', { class: 'status' }, el('span', { class: 'dots', 'aria-hidden': 'true' }, el('span'), el('span'), el('span')), item.status));
    } else if (item.pending && !text) {
      wrap.appendChild(el('div', { class: 'status', 'aria-label': 'Typing' }, el('span', { class: 'dots' }, el('span'), el('span'), el('span'))));
    }
    if (Array.isArray(item.times) && item.times.length) {
      const chips = el('div', { class: 'chips' });
      for (const t of item.times.slice(0, 8)) {
        chips.appendChild(el('button', {
          class: 'chip', type: 'button', title: `${t.ownerLabel} for ${first}`,
          onclick: () => send(`${t.label} works for me.`, { selectedTimeId: t.id }),
        }, t.label));
      }
      if (bookingsOn) {
        const firstMs = timeIdToMs(item.times[0].id);
        chips.appendChild(el('button', { class: 'chip more', type: 'button', onclick: () => showCalendar(Number.isFinite(firstMs) ? dayKey(firstMs, detectedTz) : null) }, 'More times'));
      }
      wrap.appendChild(chips);
    }
    if (item.confirm && item.confirm.id) {
      const c = item.confirm;
      const used = Boolean(c.used);
      wrap.appendChild(el('div', { class: 'card confirm' },
        el('strong', {}, String(c.title || 'Please confirm')),
        ...(Array.isArray(c.lines) ? c.lines.slice(0, 8).map((l) => el('p', {}, String(l))) : []),
        el('div', { class: 'actions' },
          el('button', {
            type: 'button', class: 'primary', disabled: used || busy,
            onclick: () => {
              if (c.used || busy) return;
              c.used = true;
              paint(item);
              send(c.kind === 'message' ? 'Send it.' : 'Confirmed.', { confirm: c.id });
            },
          }, used ? 'Done' : String(c.button || 'Confirm')),
          used ? null : el('button', { type: 'button', onclick: () => { input.focus(); } }, 'Change something'))));
    }
    if (item.booking) wrap.appendChild(bookingCard(item.booking, first, () => shadow));
    if (item.sent) wrap.appendChild(el('div', { class: 'notice' }, `Message sent to ${first}. Expect a reply by email.`));
    if (item.notice) {
      const url = safeUrl(item.notice.contactUrl || contactUrl, { mailto: true });
      wrap.appendChild(el('div', { class: 'notice' }, item.notice.text, url ? ' ' : null, url ? link(url, 'Contact page') : null));
    }
    return wrap;
  }

  function paint(item) {
    // Follow new content only if the visitor was already at the bottom (they may have scrolled up to read).
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    let node = nodes.get(item);
    if (!node) {
      node = el('div', { class: 'item' });
      node.style.display = 'contents';
      nodes.set(item, node);
      log.appendChild(node);
    }
    node.replaceChildren(renderItem(item));
    if (atBottom) log.scrollTop = log.scrollHeight;
  }

  let frame = 0;
  const schedule = (item) => {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; paint(item); });
  };

  function renderAll() {
    log.replaceChildren();
    nodes.clear();
    paint({ r: 'a', t: CONFIG.greeting || `Hi! Ask me about ${first}'s work.` });
    for (const item of state.items) paint(item);
    suggest.replaceChildren();
    if (!state.items.length) {
      for (const s of (CONFIG.suggestions || []).slice(0, 3)) {
        suggest.appendChild(el('button', { class: 'chip', type: 'button', onclick: () => send(s) }, s));
      }
    }
  }

  function newChat() {
    if (busy) return;
    state = { id: uuid(), items: [] };
    save();
    renderAll();
    input.focus();
  }

  const MESSAGES = {
    network: "Couldn't reach the assistant. Check your connection and try again.",
    busy: 'The assistant is busy right now. Please try again in a moment.',
    origin: "The assistant isn't enabled for this website address.",
    error: 'Something went wrong. Please try again.',
    interrupted: 'The answer was cut off. Please try again.',
  };

  function setBusy(on) {
    busy = on;
    sendBtn.disabled = on;
    input.disabled = on;
    log.setAttribute('aria-busy', String(on));
    if (!on) setTimeout(() => input.focus(), 0);
  }

  async function send(text, extra = {}) {
    const message = String(text || '').trim().slice(0, maxChars);
    if (!message || busy) return;
    setBusy(true);
    suggest.replaceChildren();
    const userItem = { r: 'u', t: message };
    const reply = { r: 'a', t: '', pending: true };
    state.items.push(userItem, reply);
    paint(userItem);
    paint(reply);
    scrollDown(true);

    const finish = (code) => {
      if (code) reply.notice = { text: MESSAGES[code] || MESSAGES.error };
      reply.pending = false;
      reply.status = '';
      if (!reply.t.trim() && !reply.notice && !reply.times && !reply.booking && !reply.sent && !reply.confirm) reply.notice = { text: MESSAGES.error };
      paint(reply);
      save();
      setBusy(false);
    };

    let res;
    try {
      res = await fetch(`${base}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          conversationId: state.id,
          message,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          locale: navigator.language,
          ...(extra.selectedTimeId ? { selectedTimeId: extra.selectedTimeId } : {}),
          ...(extra.confirm ? { confirm: extra.confirm } : {}),
        }),
      });
    } catch (e) {
      finish('network');
      return;
    }
    if (!res.ok || !res.body) {
      finish(res.status === 429 ? 'busy' : res.status === 403 ? 'origin' : 'error');
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let gotDone = false;
    const onEvent = (ev) => {
      switch (ev.type) {
        case 'text': reply.t += String(ev.delta || ''); reply.status = ''; break;
        case 'status': reply.status = String(ev.label || ''); break;
        case 'times': reply.times = Array.isArray(ev.times) ? ev.times : []; break;
        case 'booking': reply.booking = ev.booking; break;
        case 'confirm': reply.confirm = ev.confirm && typeof ev.confirm === 'object' ? ev.confirm : null; break;
        case 'message_sent': reply.sent = true; break;
        case 'notice':
        case 'error': reply.notice = { text: String(ev.text || MESSAGES.error), contactUrl: ev.contactUrl }; break;
        case 'done': gotDone = true; break;
        default: break;
      }
      schedule(reply);
    };
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let i;
        while ((i = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, i);
          buffer = buffer.slice(i + 1);
          if (line.trim()) {
            try { onEvent(JSON.parse(line)); } catch (e) { /* skip a broken line */ }
          }
        }
      }
    } catch (e) {
      finish('interrupted');
      return;
    }
    finish(gotDone ? null : 'interrupted');
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const value = input.value;
    input.value = '';
    input.style.height = '';
    send(value);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
  });
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!calView.hidden) hideCalendar();
      else toggle(false);
    }
  });

  const mount = () => {
    mountCalendars();
    // Single-page apps add the calendar element later: mount it when it appears.
    let queued = false;
    new MutationObserver(() => {
      if (queued) return;
      queued = true;
      setTimeout(() => { queued = false; mountCalendars(); }, 50);
    }).observe(document.body, { childList: true, subtree: true });
    if (!chatOn) return;
    document.body.appendChild(host);
    renderAll();
    if (data.open === 'true') toggle(true);
  };
  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount);
})();
