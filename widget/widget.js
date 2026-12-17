/* Portfolio assistant widget (serverless-portfolio-agent, MIT license).
   Embed with one script tag whose src is https://<your-function-url>/widget.js (see README).
   Everything lives in a shadow root; model text is rendered as text nodes, never as HTML. */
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

  if (testHook) {
    testHook.renderMarkdown = renderMarkdown;
    testHook.safeUrl = safeUrl;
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
  const ownerName = CONFIG.ownerName || 'the site owner';
  const first = ownerName.split(' ')[0];
  const title = String(data.title || CONFIG.title || `Ask ${first}`).slice(0, 40);
  const maxChars = Number(CONFIG.maxChars) || 1000;
  const contactUrl = safeUrl(CONFIG.contactUrl || '', { mailto: true });
  const STORE_KEY = `portfolio-agent:${base}`;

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
:host { all: initial; }
* { box-sizing: border-box; }
.root { --accent: ${accent}; --bg: #ffffff; --fg: #111827; --muted: #6b7280; --line: #e5e7eb; --bubble: #f3f4f6;
  --shadow: 0 12px 40px rgba(0,0,0,.18); font: 15px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--fg); }
@media (prefers-color-scheme: dark) {
  .root { --bg: #111827; --fg: #f3f4f6; --muted: #9ca3af; --line: #374151; --bubble: #1f2937; --shadow: 0 12px 40px rgba(0,0,0,.6); }
}
.launcher { position: fixed; bottom: 20px; ${side}: 20px; width: 56px; height: 56px; border-radius: 50%; border: 0;
  background: var(--accent); color: #fff; cursor: pointer; box-shadow: var(--shadow); display: grid; place-items: center;
  transition: transform .15s ease; z-index: 2147483000; }
.launcher:hover { transform: scale(1.05); }
.launcher:focus-visible, button:focus-visible, a:focus-visible, textarea:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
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
.chip { border: 1px solid var(--accent); color: var(--accent); background: transparent; border-radius: 999px; padding: 6px 11px;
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
.card a { color: var(--accent); }
.confirm { border-left-color: #f59e0b; }
.notice { align-self: stretch; font-size: 13px; color: var(--muted); border: 1px dashed var(--line); border-radius: 10px; padding: 8px 10px; }
.notice a { color: var(--accent); }
.suggest { padding: 0 16px 8px; display: flex; flex-wrap: wrap; gap: 6px; }
form { display: flex; gap: 8px; padding: 10px 12px; border-top: 1px solid var(--line); align-items: flex-end; }
textarea { flex: 1; resize: none; max-height: 120px; min-height: 40px; border: 1px solid var(--line); border-radius: 12px; padding: 9px 12px;
  font: inherit; color: var(--fg); background: var(--bg); }
.send { width: 40px; height: 40px; flex: none; border: 0; border-radius: 12px; background: var(--accent); color: #fff; cursor: pointer; display: grid; place-items: center; }
.send:disabled { opacity: .5; cursor: default; }
.note { margin: 0; padding: 0 14px 10px; font-size: 11px; color: var(--muted); }
@media (max-width: 480px) {
  .panel { inset: 0; width: 100%; max-width: none; height: 100%; max-height: none; border-radius: 0; border: 0; }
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

  const host = el('div', { 'data-portfolio-agent': '' });
  const shadow = host.attachShadow({ mode: 'open' });
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    shadow.adoptedStyleSheets = [sheet];
  } catch (e) {
    shadow.appendChild(el('style', {}, CSS));
  }

  const log = el('div', { class: 'log', role: 'log', 'aria-live': 'polite' });
  const suggest = el('div', { class: 'suggest' });
  const input = el('textarea', { rows: 1, maxlength: maxChars, placeholder: `Ask about ${first}…`, 'aria-label': 'Your message' });
  const sendBtn = el('button', { class: 'send', type: 'submit', 'aria-label': 'Send' }, svg(ICON_SEND, 20));
  const form = el('form', {}, input, sendBtn);
  const panel = el('section', { class: 'panel', id: 'pa-panel', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'pa-title', hidden: true },
    el('header', {},
      el('h2', { id: 'pa-title' }, title),
      el('button', { class: 'ghost', type: 'button', onclick: () => newChat() }, 'New chat'),
      el('button', { class: 'ghost', type: 'button', 'aria-label': 'Close chat', onclick: () => toggle(false) }, svg(ICON_CLOSE, 18))),
    log, suggest, form,
    CONFIG.privacyNote ? el('p', { class: 'note' }, CONFIG.privacyNote) : null);
  const launcher = el('button', { class: 'launcher', type: 'button', 'aria-label': `Open chat: ${title}`, 'aria-expanded': 'false', 'aria-controls': 'pa-panel', onclick: () => toggle() }, svg(ICON_CHAT, 26));
  const root = el('div', { class: 'root' }, panel, launcher);
  shadow.appendChild(root);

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

  function downloadIcs(text) {
    const href = URL.createObjectURL(new Blob([text], { type: 'text/calendar' }));
    const a = el('a', { href, download: 'meeting.ics' });
    shadow.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(href); a.remove(); }, 1000);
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
    if (item.booking) {
      const b = item.booking;
      const google = safeUrl(b.calendar && b.calendar.google, { hosts: ['calendar.google.com'] });
      const outlook = safeUrl(b.calendar && b.calendar.outlook, { hosts: ['outlook.live.com'] });
      const meet = safeUrl(b.meetingLink);
      wrap.appendChild(el('div', { class: 'card' },
        el('strong', {}, `Booked: ${b.visitorLabel}`),
        el('p', {}, `${b.ownerLabel} for ${first}`),
        meet ? el('p', {}, 'Meeting link: ', link(meet, meet)) : el('p', {}, `${first} will email you a meeting link.`),
        el('div', { class: 'actions' },
          google ? el('a', { href: google, target: '_blank', rel: 'noopener noreferrer' }, 'Google Calendar') : null,
          outlook ? el('a', { href: outlook, target: '_blank', rel: 'noopener noreferrer' }, 'Outlook') : null,
          b.calendar && typeof b.calendar.ics === 'string' ? el('button', { type: 'button', onclick: () => downloadIcs(b.calendar.ics) }, 'Download .ics') : null)));
    }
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
    if (e.key === 'Escape') toggle(false);
  });

  const mount = () => {
    document.body.appendChild(host);
    renderAll();
    if (data.open === 'true') toggle(true);
  };
  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount);
})();
