/* Owner page for serverless-portfolio-agent (MIT license). Served by the function at /owner.
   Sign in with a one-time emailed link, then edit hours, days off and meeting rules, see and cancel bookings,
   connect calendars and copy links. Everything is built with DOM methods and text nodes, never HTML strings. */
(() => {
  'use strict';
  const KEY = 'portfolio-agent-owner';
  const app = document.getElementById('app');
  let brand = {};
  try { brand = JSON.parse(document.getElementById('owner-config').textContent) || {}; } catch (e) { brand = {}; }
  if (/^#[0-9a-fA-F]{6}$/.test(brand.accent || '')) document.documentElement.style.setProperty('--accent', brand.accent);
  if (brand.ownerName) document.title = `Owner page · ${brand.ownerName}`;
  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const ORDER = [1, 2, 3, 4, 5, 6, 0];

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v === null || v === undefined) continue;
      if (k === 'class') node.className = v;
      else if (k === 'value') node.value = v;
      else if (k === 'checked') node.checked = Boolean(v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false || c === '') continue;
      node.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    }
    return node;
  }
  const safeHref = (u, schemes = ['https:', 'http:']) => { try { const x = new URL(u); return schemes.includes(x.protocol) ? x.href : null; } catch (e) { return null; } };

  // ---------- session ----------
  function session() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY));
      if (s && typeof s.session === 'string' && Date.parse(s.expiresAt) > Date.now()) return s;
    } catch (e) { /* ignore */ }
    return null;
  }
  const setSession = (s) => { try { if (s) localStorage.setItem(KEY, JSON.stringify(s)); else localStorage.removeItem(KEY); } catch (e) { /* ignore */ } };

  async function api(action, body) {
    const s = session();
    let res;
    try {
      res = await fetch(`/owner/api/${action}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(s ? { authorization: `Bearer ${s.session}` } : {}) },
        body: JSON.stringify(body || {}),
      });
    } catch (e) {
      return { status: 0, data: { error: 'network' } };
    }
    let data = {};
    try { data = await res.json(); } catch (e) { /* empty */ }
    if (res.status === 401 && data.error === 'signed_out') signedOut();
    return { status: res.status, data };
  }

  // A sign-in link carries its token in the URL fragment, which browsers never send to the server.
  let linkToken = null;
  function readLink() {
    const frag = /(?:^#|&)k=([A-Za-z0-9_-]{43})/.exec(location.hash);
    if (!frag) return false;
    linkToken = frag[1];
    history.replaceState(null, '', location.pathname);
    return true;
  }
  readLink();
  // Pasting the link into a tab that already shows this page changes only the fragment, without a reload.
  window.addEventListener('hashchange', () => {
    if (readLink()) confirmLink();
    else if (state && tabOf(location.hash) && tabOf(location.hash) !== tab) { tab = tabOf(location.hash); render(); }
  });

  let toastTimer = 0;
  function toast(text) {
    let t = document.querySelector('.toast');
    if (!t) { t = el('div', { class: 'toast', role: 'status' }); document.body.appendChild(t); }
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
  }

  // ---------- sign-in screens ----------
  function screen(...children) {
    const name = brand.ownerName || 'Owner page';
    app.replaceChildren(el('div', { class: 'center' },
      el('div', { class: 'brandrow' }, el('div', { class: 'avatar', 'aria-hidden': 'true' }, name.trim().charAt(0).toUpperCase()),
        el('div', {}, el('div', { class: 'bname' }, name), el('div', { class: 'bsite' }, brand.domain || ''))),
      el('div', { class: 'card' }, ...children),
      el('p', { class: 'foot' }, 'Private page. Only the owner can sign in.')));
  }

  function askForLink(message) {
    const status = el('div', { class: 'statusbox', role: 'status', hidden: !message }, message || '');
    const btn = el('button', {
      class: 'btn wide', type: 'button',
      onclick: async () => {
        btn.disabled = true;
        btn.textContent = 'Sending…';
        const r = await api('link');
        btn.disabled = false;
        btn.textContent = 'Email me a new link';
        status.hidden = false;
        status.className = r.status === 202 ? 'statusbox ok' : 'statusbox';
        status.textContent = r.status === 202
          ? 'Check your inbox: the sign-in link is on its way. It works once, for 15 minutes.'
          : "Couldn't send the request. Check your connection and try again.";
      },
    }, 'Email me a sign-in link');
    screen(
      el('h1', {}, 'Sign in'),
      el('p', { class: 'muted' }, 'Manage your hours, days off, Google Calendar and bookings. We email a one-time sign-in link to the address that gets your booking emails.'),
      btn, status,
      el('details', {}, el('summary', {}, "Didn't get the email?"),
        el('p', { class: 'small muted', style: 'margin-top:8px' }, 'Check spam, wait a minute, then ask again (up to 3 an hour). If you use AWS notification emails, the "AWS Notification - Subscription Confirmation" email must be confirmed first. From CloudShell you can also run ./manage.sh owner-link with your domain.')),
    );
    btn.focus();
  }

  function confirmLink() {
    const status = el('p', { class: 'small', role: 'status' });
    const remember = el('input', { type: 'checkbox', checked: true });
    const btn = el('button', {
      class: 'btn wide', type: 'button',
      onclick: async () => {
        btn.disabled = true;
        const r = await api('session', { token: linkToken, remember: remember.checked });
        linkToken = null;
        if (r.status === 200 && r.data.session) {
          setSession(r.data);
          load();
        } else {
          askForLink('That link has expired or was already used. Request a new one.');
        }
      },
    }, 'Sign in');
    screen(el('h1', {}, 'Welcome back'), el('p', { class: 'muted' }, 'Press Sign in to finish on this device.'),
      el('label', { class: 'check' }, remember, el('span', {}, 'Keep me signed in on this device for 30 days')),
      btn, status);
    btn.focus();
  }

  // ---------- main page ----------
  let state = null;
  let draft = null;
  let dirty = false;
  let preview = null;
  let notice = '';
  let lastOutside = [];

  function signedOut() {
    setSession(null);
    if (state && dirty) {
      notice = 'You were signed out. Your changes are still on this page: press "Email me a sign-in link" below, open the link in a new tab, sign in there, then come back here and press Save.';
      render();
    } else {
      state = null;
      askForLink('You were signed out. Request a new sign-in link.');
    }
  }

  async function load() {
    app.replaceChildren(el('p', { class: 'muted' }, 'Loading…'));
    const r = await api('state');
    if (r.status !== 200) {
      if (r.status !== 401) app.replaceChildren(el('p', { class: 'err' }, "Couldn't load your settings. Reload the page to try again."));
      return;
    }
    state = r.data;
    draft = structuredClone(state.settings);
    dirty = false;
    if (/^#[0-9a-fA-F]{6}$/.test(state.accent || '')) document.documentElement.style.setProperty('--accent', state.accent);
    render();
    refreshPreview();
  }

  const pad = (n) => String(n).padStart(2, '0');
  const hhmm = (m) => `${pad(Math.floor((m % 1440) / 60))}:${pad(m % 60)}`;
  function minutesOf(value, isEnd) {
    const m = /^(\d{2}):(\d{2})$/.exec(value || '');
    if (!m) return NaN;
    let n = Number(m[1]) * 60 + Number(m[2]);
    n = Math.round(n / 5) * 5;
    if (isEnd && n === 0) n = 1440; // an end of 00:00 means midnight
    return n;
  }

  function change(fn, { rerender = true } = {}) {
    fn();
    dirty = true;
    if (rerender) render();
    else renderSaveBar();
    schedulePreview();
  }

  let previewTimer = 0;
  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(refreshPreview, 400);
  }
  async function refreshPreview() {
    if (!draft) return;
    const r = await api('preview', { settings: draft });
    if (r.status === 200) {
      preview = r.data;
      const box = document.getElementById('preview');
      if (box) box.replaceChildren(previewBody());
    }
  }

  // A card. title is a string, or { title, action } for a small control on the right of the title.
  function section(title, lead, ...children) {
    const head = typeof title === 'object' ? title : { title };
    return el('section', { class: 'card', 'aria-label': head.title },
      el('div', { class: 'cardhead' }, el('h2', {}, head.title), head.action || null),
      lead ? el('p', { class: 'lead' }, lead) : null, ...children);
  }
  const pill = (text, on) => el('span', { class: `pill${on ? ' on' : ''}` }, text);

  function copyRow(value, label) {
    const input = el('input', { type: 'text', readonly: true, value, 'aria-label': label });
    return el('div', { class: 'share' }, input, el('button', {
      class: 'btn2', type: 'button',
      onclick: async () => {
        try { await navigator.clipboard.writeText(value); toast('Copied.'); } catch (e) { input.select(); toast('Press Ctrl+C or Cmd+C to copy.'); }
      },
    }, 'Copy'));
  }

  function weekEditor() {
    const rows = ORDER.map((d) => {
      const ranges = draft.weekly[d];
      const on = ranges.length > 0;
      const toggle = el('input', {
        type: 'checkbox', checked: on, 'aria-label': `${DAY_NAMES[d]}: available`,
        onchange: () => change(() => { draft.weekly[d] = toggle.checked ? [[540, 1020]] : []; }),
      });
      // The + sits after the first range on wide screens and beside the day name on phones (CSS shows one).
      const addButton = (where) => (on && ranges.length < 6 ? el('button', {
        class: `icon add-${where}`, type: 'button', title: 'Add more hours', 'aria-label': `Add more hours on ${DAY_NAMES[d]}`,
        onclick: () => change(() => {
          const last = ranges[ranges.length - 1];
          const start = Math.min(last ? last[1] + 60 : 540, 1380);
          draft.weekly[d].push([start, Math.min(start + 120, 1440)]);
        }),
      }, '+') : null);
      const body = on ? el('div', { class: 'ranges' },
        ranges.map(([a, b], i) => {
          const from = el('input', { type: 'time', step: 300, value: hhmm(a), 'aria-label': `${DAY_NAMES[d]} range ${i + 1} start` });
          const to = el('input', { type: 'time', step: 300, value: hhmm(b), 'aria-label': `${DAY_NAMES[d]} range ${i + 1} end` });
          const update = () => change(() => { draft.weekly[d][i] = [minutesOf(from.value, false), minutesOf(to.value, true)]; }, { rerender: false });
          from.addEventListener('change', update);
          to.addEventListener('change', update);
          return el('div', { class: 'range' }, from, el('span', { class: 'dash' }, '–'), to,
            el('button', { class: 'icon', type: 'button', title: 'Remove these hours', 'aria-label': `Remove ${DAY_NAMES[d]} range ${i + 1}`, onclick: () => change(() => { draft.weekly[d].splice(i, 1); }) }, '×'),
            i === 0 ? addButton('row') : null,
            a < b ? null : el('span', { class: 'err' }, 'End must be after start'));
        }))
        : el('div', { class: 'unavail' }, 'Unavailable');
      return el('div', { class: `day${on ? '' : ' offday'}` },
        el('div', { class: 'dayhead' }, el('label', { class: 'dayname' }, toggle, DAY_NAMES[d]), addButton('head')), body);
    });
    return el('div', { class: 'week' }, rows);
  }
  function copyMondayAction() {
    const mon = draft.weekly[1];
    if (!mon.length) return null;
    return el('button', {
      class: 'linkbtn', type: 'button',
      onclick: () => change(() => { for (let w = 2; w <= 5; w++) draft.weekly[w] = mon.map((r) => [...r]); }),
    }, 'Copy Monday to Tue-Fri');
  }

  function select(label, key, options, format) {
    const values = [...new Set([...options, draft[key]])].sort((a, b) => a - b);
    const s = el('select', { onchange: () => change(() => { draft[key] = Number(s.value); }, { rerender: false }) },
      values.map((v) => el('option', { value: String(v) }, format(v))));
    s.value = String(draft[key]);
    return el('label', {}, label, s);
  }

  function rulesEditor() {
    let zones = [];
    try { zones = Intl.supportedValuesOf('timeZone'); } catch (e) { /* older browser */ }
    zones = [...new Set([draft.timeZone, ...zones])].sort();
    const tz = el('select', { onchange: () => change(() => { draft.timeZone = tz.value; }, { rerender: false }) }, zones.map((z) => el('option', { value: z }, z.replace(/_/g, ' '))));
    tz.value = draft.timeZone;
    const bookings = el('input', { type: 'checkbox', checked: draft.bookings, onchange: () => change(() => { draft.bookings = bookings.checked; }, { rerender: false }) });
    const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
    return el('div', {},
      el('label', { class: 'switch' }, bookings, 'Visitors can book calls'),
      el('div', { class: 'rules', style: 'margin-top:14px' },
        el('label', {}, 'Your time zone', tz),
        select('Call length', 'meetingMinutes', [15, 20, 30, 45, 60, 90, 120], (v) => `${v} minutes`),
        select('Break between calls', 'bufferMinutes', [0, 5, 10, 15, 30, 45, 60], (v) => (v ? `${v} minutes` : 'None')),
        select('Minimum notice', 'noticeHours', [0, 1, 2, 4, 8, 12, 24, 48, 72, 168], (v) => (v ? plural(v, 'hour') : 'None')),
        select('Bookable up to', 'horizonDays', [7, 14, 21, 30, 45, 60], (v) => `${v} days ahead`),
        select('Calls per day, at most', 'maxPerDay', [1, 2, 3, 4, 5, 6, 8, 10], (v) => String(v))));
  }

  function meetingEditor() {
    const meeting = draft.meeting || { type: 'none', url: '' };
    const mType = el('select', {
      'aria-label': 'Meeting link',
      onchange: () => change(() => { draft.meeting = { type: mType.value, url: mType.value === 'link' ? (meeting.url || '') : '' }; }),
    },
    el('option', { value: 'jitsi' }, 'A new Jitsi Meet room for each booking'),
    el('option', { value: 'link' }, 'My own link (Zoom, Google Meet, Teams…)'),
    el('option', { value: 'none' }, "No link: I'll email one"));
    mType.value = meeting.type;
    const mUrl = meeting.type === 'link' ? el('input', {
      type: 'url', value: meeting.url || '', placeholder: 'https://…', 'aria-label': 'Your meeting link',
      onchange: () => change(() => { draft.meeting = { type: 'link', url: mUrl.value.trim() }; }, { rerender: false }),
    }) : null;
    const googleMeet = state.google && state.google.connected && state.google.invites && meeting.type !== 'link';
    const help = googleMeet
      ? 'Google Calendar invitations are on, so each booking gets a Google Meet link. This setting is only the fallback if Google can\'t be reached.'
      : {
        jitsi: 'Free, no account for visitors. Each booking gets its own private room; at the meeting time, open the link and sign in on meet.jit.si to start it.',
        link: 'The same link goes into every booking. Use a personal room you can open any time.',
        none: 'Bookings say you will email a meeting link.',
      }[meeting.type];
    return section({ title: 'Meeting link', action: googleMeet ? pill('Google Meet', true) : null }, null,
      el('div', { class: 'stack' }, mType, mUrl, el('p', { class: 'small muted', style: 'margin:0' }, help)));
  }

  // ---------- days off ----------
  const DAY = 86400000;
  const keyMs = (k) => Date.parse(`${k}T12:00:00Z`);
  const keyOf = (ms) => new Date(ms).toISOString().slice(0, 10);
  function expand(entries) {
    const out = new Set();
    for (const e of entries) {
      const [a, b = a] = String(e).split('..');
      for (let t = keyMs(a); t <= keyMs(b) && out.size < 5000; t += DAY) out.add(keyOf(t));
    }
    return out;
  }
  function compact(set) {
    const keys = [...set].sort();
    const out = [];
    let start = null;
    let prev = null;
    for (const k of keys) {
      if (prev && keyMs(k) - keyMs(prev) === DAY) { prev = k; continue; }
      if (start) out.push(start === prev ? start : `${start}..${prev}`);
      start = k; prev = k;
    }
    if (start) out.push(start === prev ? start : `${start}..${prev}`);
    return out;
  }
  const fmtKey = (k, opts) => new Intl.DateTimeFormat(navigator.language || 'en-GB', { timeZone: 'UTC', ...opts }).format(new Date(keyMs(k)));
  const todayKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: draft.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  let offMonth = null;

  function daysOffEditor() {
    const off = expand(draft.daysOff);
    const today = todayKey();
    offMonth = offMonth || today.slice(0, 7);
    const [y, m] = offMonth.split('-').map(Number);
    const shift = (n) => { const d = new Date(Date.UTC(y, m - 1 + n, 1)); offMonth = d.toISOString().slice(0, 7); render(); };
    const maxMonth = keyOf(Date.now() + 366 * DAY).slice(0, 7);
    const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7; // Monday first
    const len = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const cells = [...Array(lead).fill(null)];
    for (let d = 1; d <= len; d++) cells.push(`${offMonth}-${pad(d)}`);
    while (cells.length % 7) cells.push(null);
    const table = el('table', { class: 'mgrid', 'aria-label': fmtKey(`${offMonth}-15`, { month: 'long', year: 'numeric' }) },
      el('thead', {}, el('tr', {}, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((n) => el('th', { scope: 'col', abbr: n }, n.slice(0, 2))))),
      el('tbody', {}, Array.from({ length: cells.length / 7 }, (_, w) => el('tr', {}, cells.slice(w * 7, w * 7 + 7).map((k) => {
        if (!k) return el('td');
        const isOff = off.has(k);
        const working = draft.weekly[new Date(keyMs(k)).getUTCDay()].length > 0;
        return el('td', {}, el('button', {
          type: 'button', class: `mday${isOff ? ' off' : ''}${working ? ' work' : ''}`, disabled: k < today,
          'aria-pressed': isOff ? 'true' : 'false', 'aria-label': `${fmtKey(k, { weekday: 'long', day: 'numeric', month: 'long' })}${isOff ? ', day off' : ''}`,
          onclick: () => change(() => { if (isOff) off.delete(k); else off.add(k); draft.daysOff = compact(off); }),
        }, String(Number(k.slice(8)))));
      })))));
    const from = el('input', { type: 'date', min: today, 'aria-label': 'First day off' });
    const to = el('input', { type: 'date', min: today, 'aria-label': 'Last day off' });
    const rangeErr = el('span', { class: 'err', role: 'alert' });
    const upcoming = draft.daysOff.filter((e) => String(e).split('..').pop() >= today);
    return el('div', { class: 'offwrap' },
      el('div', {},
        el('div', { class: 'monthbar' },
          el('button', { class: 'nav', type: 'button', 'aria-label': 'Previous month', disabled: offMonth <= today.slice(0, 7), onclick: () => shift(-1) }, '‹'),
          el('strong', {}, fmtKey(`${offMonth}-15`, { month: 'long', year: 'numeric' })),
          el('button', { class: 'nav', type: 'button', 'aria-label': 'Next month', disabled: offMonth >= maxMonth, onclick: () => shift(1) }, '›')),
        table,
        el('p', { class: 'small muted', style: 'margin-top:6px' }, 'Tap a date to block or unblock it.')),
      el('div', {},
        el('h3', {}, 'Blocked days'),
        upcoming.length ? el('div', { class: 'tags' }, upcoming.map((e) => {
          const [a, b] = String(e).split('..');
          const label = b ? `${fmtKey(a, { day: 'numeric', month: 'short' })} to ${fmtKey(b, { day: 'numeric', month: 'short', year: 'numeric' })}` : fmtKey(a, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
          return el('span', { class: 'tag' }, label, el('button', { class: 'x', type: 'button', 'aria-label': `Unblock ${label}`, onclick: () => change(() => { draft.daysOff = draft.daysOff.filter((x) => x !== e); }) }, '×'));
        })) : el('p', { class: 'small muted' }, 'None coming up.'),
        el('h3', { style: 'margin-top:16px' }, 'Block a longer stretch'),
        el('div', { class: 'row' }, from, el('span', { class: 'muted' }, 'to'), to,
          el('button', {
            class: 'btn2', type: 'button',
            onclick: () => {
              if (!from.value || !(to.value || from.value) || (to.value && to.value < from.value)) { rangeErr.textContent = 'Pick a first and last day.'; return; }
              change(() => { draft.daysOff = compact(new Set([...expand(draft.daysOff), ...expand([`${from.value}..${to.value || from.value}`])])); });
            },
          }, 'Block')),
        rangeErr));
  }

  function previewBody() {
    if (!preview) return el('p', { class: 'small muted' }, 'Working out your open times…');
    if (preview.errors && preview.errors.length) return el('div', {}, preview.errors.map((e) => el('p', { class: 'err' }, e)));
    if (!preview.bookings) return el('p', { class: 'small' }, 'Bookings are switched off: visitors see your contact link instead of times.');
    const tz = preview.timeZone;
    const dayFmt = new Intl.DateTimeFormat(navigator.language || 'en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' });
    const timeFmt = new Intl.DateTimeFormat(navigator.language || 'en-GB', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
    const byDay = new Map();
    const start = Date.now();
    for (let i = 0; i < 7; i++) byDay.set(dayFmt.format(new Date(start + i * DAY)), []);
    for (const id of preview.times) {
      const ms = Date.parse(id.replace('Z', ':00Z'));
      const k = dayFmt.format(new Date(ms));
      if (!byDay.has(k)) continue; // the window is 7 x 24 h from now: skip the part-day it reaches into on day 8
      byDay.get(k).push(timeFmt.format(new Date(ms)));
    }
    return el('div', { class: 'preview' }, [...byDay].map(([k, times]) => el('div', { class: 'pday' }, el('strong', {}, k),
      times.length ? el('div', { class: 'chips' }, times.map((t) => el('span', { class: 'chip' }, t))) : el('span', { class: 'none' }, 'No open times'))));
  }

  function bookingsList() {
    if (!state.bookings.length) return el('p', { class: 'empty' }, 'No upcoming calls. New bookings appear here and in your email.');
    return el('div', { class: 'blist' }, state.bookings.map((b) => {
      const mail = safeHref(`mailto:${b.email}`, ['mailto:']);
      const join = safeHref(b.meetingLink);
      const cancel = el('button', {
        class: 'btn2 danger', type: 'button',
        onclick: async () => {
          const google = b.inGoogle ? ' Google tells them the event is cancelled;' : '';
          if (!window.confirm(`Cancel the call with ${b.name}? The time becomes free again.${google} you'll also get a ready-made email to send.`)) return;
          cancel.disabled = true;
          const r = await api('cancel', { timeId: b.timeId });
          if (r.status === 200) {
            state.bookings = state.bookings.filter((x) => x.timeId !== b.timeId);
            const href = safeHref(r.data.mailto, ['mailto:']);
            notice = '';
            cancelledNote = href ? { name: b.name, href } : null;
            render();
            toast(`Cancelled the call with ${b.name}.`);
          } else {
            cancel.disabled = false;
            toast(r.status === 404 ? 'That booking was already cancelled.' : "Couldn't cancel. Try again.");
          }
        },
      }, 'Cancel');
      return el('div', { class: `booking${b.outsideHours ? ' outside' : ''}` },
        el('div', { class: 'bmain' },
          el('div', { class: 'when' }, b.ownerLabel,
            b.inGoogle ? el('span', { class: 'badge' }, 'In Google Calendar') : null,
            b.outsideHours ? el('span', { class: 'badge warn' }, 'Outside your hours') : null),
          el('div', {}, el('strong', {}, b.name), b.company ? ` · ${b.company}` : '', ' · ', mail ? el('a', { href: mail }, b.email) : b.email),
          el('div', { class: 'small muted' }, `${b.minutes} min · ${b.topic}`)),
        el('div', { class: 'bacts' },
          join ? el('a', { class: 'btn2', href: join, target: '_blank', rel: 'noopener noreferrer' }, 'Join') : null,
          cancel));
    }));
  }
  let cancelledNote = null;

  const GOOGLE_ERRORS = {
    denied: "Google Calendar wasn't connected: access was not allowed.",
    state: 'That Google sign-in expired or was already used. Press Connect again.',
    exchange: "Google didn't accept the client details. Check the client ID, the secret and the redirect address, then press Connect again.",
    no_refresh_token: "Google didn't grant long-term access. Remove the app at myaccount.google.com/permissions, then press Connect again.",
  };
  function googleSection() {
    const g = state.google;
    if (!g) return null;
    const link = (href, text) => el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);
    if (g.connected) {
      const invites = el('input', { type: 'checkbox', checked: g.invites });
      const busyBox = el('input', { type: 'checkbox', checked: g.busy });
      const save = async () => {
        const r = await api('google/settings', { busy: busyBox.checked, invites: invites.checked });
        if (r.status === 200) { state.google = r.data.google; toast('Saved.'); refreshPreview(); } else toast("Couldn't save.");
      };
      invites.addEventListener('change', save);
      busyBox.addEventListener('change', save);
      return section({ title: 'Google Calendar', action: pill(g.error ? 'Needs attention' : 'Connected', !g.error) }, null,
        el('div', { class: 'connected' }, el('span', { class: 'dot', 'aria-hidden': 'true' }),
          el('div', { class: 'grow' }, el('strong', {}, `Connected${g.email ? ` as ${g.email}` : ''}`), el('div', { class: 'small muted' }, g.clientIdMasked))),
        g.error ? el('p', { class: 'note', role: 'alert' }, `${g.error}${g.errorSince ? ` (since ${new Date(g.errorSince).toLocaleString()})` : ''}`) : null,
        el('div', { class: 'switches' },
          el('label', { class: 'switch' }, invites, 'Add each booking to my Google Calendar with a Google Meet link, and have Google email the visitor an invitation'),
          el('label', { class: 'switch' }, busyBox, 'Hide times when my Google Calendar is busy')),
        el('p', { class: 'small muted' }, 'The invitation shows your name, the visitor\'s name and the length; what the visitor wrote stays between you and this page. Cancelling a booking here cancels the Google event, and Google tells the visitor.'),
        el('button', { class: 'btn2 danger', type: 'button', onclick: async () => {
          if (!window.confirm('Disconnect Google Calendar? Bookings will use your meeting link setting again, and Google stops sending invitations.')) return;
          const r = await api('google/disconnect');
          if (r.status === 200) { state.google = r.data.google; render(); toast('Disconnected.'); }
        } }, 'Disconnect'));
    }
    const id = el('input', { type: 'text', placeholder: 'Client ID (…apps.googleusercontent.com)', 'aria-label': 'Google client ID', autocomplete: 'off' });
    const secret = el('input', { type: 'password', placeholder: 'Client secret', 'aria-label': 'Google client secret', autocomplete: 'off' });
    const err = el('p', { class: 'small err', role: 'alert' });
    const connect = el('button', { class: 'btn', type: 'button', onclick: async () => {
      err.textContent = '';
      connect.disabled = true;
      const r = await api('google/start', { clientId: id.value.trim(), clientSecret: secret.value.trim() });
      connect.disabled = false;
      if (r.status === 200 && r.data.authUrl) window.location.assign(r.data.authUrl);
      else err.textContent = r.data.error || "Couldn't start. Try again.";
    } }, 'Connect');
    return section({ title: 'Google Calendar', action: pill('Not connected') }, 'Each booking becomes an event in your Google Calendar with a Google Meet link, Google emails the visitor an invitation, and your busy times stop double bookings. Free; about 10 minutes, once.',
      el('details', { class: 'setup', open: googleSetupOpen },
        el('summary', { class: 'btn' }, 'Set up Google Calendar'),
        el('ol', { class: 'steps' },
          el('li', {}, link('https://console.cloud.google.com/projectcreate', 'Create a Google Cloud project'), ' with your Google account (any name, for example "Website calendar").'),
          el('li', {}, link('https://console.cloud.google.com/apis/library/calendar-json.googleapis.com', 'Turn on the Google Calendar API'), ' for that project: press Enable.'),
          el('li', {}, 'In ', link('https://console.cloud.google.com/auth/branding', 'Google Auth platform > Branding'), ', give the app a name and your email, and create it. Then in ', link('https://console.cloud.google.com/auth/audience', 'Audience'), ', keep "External" and press ', el('strong', {}, 'Publish app'), ' (apps left in "Testing" lose access after 7 days).'),
          el('li', {}, 'In ', link('https://console.cloud.google.com/auth/clients', 'Clients'), ', create a client of type ', el('strong', {}, 'Web application'), '. Under "Authorized redirect URIs", add this address:', copyRow(g.redirectUri, 'Redirect address'), 'Create it, then copy the client ID and the client secret (download the JSON: the secret may be shown only once).'),
          el('li', {}, 'Paste both below and press Connect. Google warns that the app isn\'t verified: it\'s your own, so choose Advanced, then "Go to … (unsafe)", allow every item, and continue.')),
        el('div', { class: 'gfields' }, id, secret, connect), err));
  }
  let googleSetupOpen = false;

  function calendarsSection() {
    const list = state.calendars.map((c) => {
      const st = c.status || {};
      const statusText = st.error
        ? el('p', { class: 'small err' }, `Can't read it since ${new Date(st.errorSince || Date.now()).toLocaleString()}: ${st.error}. Using the busy times from the last good read${st.lastGoodAt ? ` (${new Date(st.lastGoodAt).toLocaleString()})` : ''}.`)
        : el('p', { class: 'small good' }, `${st.busyInWindow || 0} busy times found in your booking window. Last read ${st.lastGoodAt ? new Date(st.lastGoodAt).toLocaleString() : 'not yet'}.${st.unreadable ? ` ${st.unreadable} event${st.unreadable === 1 ? '' : 's'} couldn't be read exactly and block only their first occurrence.` : ''}`);
      return el('div', { class: 'cal' },
        el('div', { class: 'grow' }, el('strong', {}, c.label), el('p', { class: 'small muted', style: 'margin:0' }, c.maskedUrl), statusText),
        el('div', { class: 'row' },
          el('button', { class: 'btn2', type: 'button', onclick: async (e) => { e.target.disabled = true; const r = await api('calendar/refresh', { id: c.id }); if (r.status === 200) { Object.assign(c, r.data.calendar); render(); toast('Read again.'); } else { e.target.disabled = false; toast("Couldn't refresh."); } } }, 'Refresh now'),
          el('button', { class: 'btn2 danger', type: 'button', onclick: async () => { if (!window.confirm(`Disconnect "${c.label}"? Its events stop blocking times.`)) return; const r = await api('calendar/remove', { id: c.id }); if (r.status === 200) { state.calendars = state.calendars.filter((x) => x.id !== c.id); render(); } } }, 'Disconnect')));
    });
    const label = el('input', { type: 'text', maxlength: 40, placeholder: 'Work', 'aria-label': 'Calendar name' });
    const url = el('input', { type: 'url', placeholder: 'https://… .ics', 'aria-label': 'Private iCal address' });
    const err = el('p', { class: 'small err', role: 'alert' });
    const add = el('button', {
      class: 'btn', type: 'button',
      onclick: async () => {
        err.textContent = '';
        add.disabled = true;
        add.textContent = 'Reading…';
        const r = await api('calendar/add', { label: label.value.trim() || 'My calendar', url: url.value.trim() });
        add.disabled = false;
        add.textContent = 'Connect';
        if (r.status === 200) { state.calendars.push(r.data.calendar); render(); toast('Connected.'); schedulePreview(); } else err.textContent = r.data.error || "Couldn't connect that address.";
      },
    }, 'Connect');
    return section({ title: 'Other calendars', action: state.calendars.length ? pill(`${state.calendars.length} connected`, true) : null },
      'Outlook, iCloud or any calendar with a private iCal address: its busy times hide matching times from visitors. Only start and end times are read.',
      list,
      state.calendars.length < 3 ? el('details', { class: 'fold' },
        el('summary', {}, 'Connect a calendar by its iCal address'),
        el('div', { class: 'addcal' }, label, url, add), err,
        el('ol', { class: 'small' },
          el('li', {}, 'Google Calendar (on a computer): Settings > your calendar under "Settings for my calendars" > Integrate calendar > "Secret address in iCal format". Work accounts may not show it.'),
          el('li', {}, 'Outlook on the web or Outlook.com: Settings > Calendar > Shared calendars > Publish a calendar. Choose "Can view when I\'m busy", Publish, then copy the ICS link.'),
          el('li', {}, 'iCloud: calendar info > turn on Public Calendar > copy the link. Anyone with that link can see the calendar.')),
        el('p', { class: 'small muted' }, 'Treat the address like a password. It is stored only in your deployment and never shown in full again.')) : null);
  }

  function feedSection() {
    return section('Your bookings in any calendar app', 'Subscribe to this private link once and new bookings appear in Apple Calendar, Outlook or Google Calendar by themselves.',
      copyRow(state.feedUrl, 'Bookings subscription link'),
      el('details', { class: 'fold' }, el('summary', {}, 'How to add it, and replacing the link'),
        el('ol', { class: 'small' },
          el('li', {}, 'Google Calendar (on a computer): next to "Other calendars", press + > From URL, paste the link, Add calendar.'),
          el('li', {}, 'Apple Calendar on a Mac: File > New Calendar Subscription, paste the link. On iPhone: Calendar > Calendars > Add Calendar > Add Subscription Calendar.'),
          el('li', {}, 'Outlook on the web: Add calendar > Subscribe from web, paste the link.')),
        el('p', { class: 'small muted' }, 'Your calendar app decides how often it re-reads the link. Microsoft says Outlook updates about every 3 to 6 hours; Google and Apple don\'t publish a figure.'),
        el('button', {
          class: 'linkbtn', type: 'button',
          onclick: async () => {
            if (!window.confirm('Replace the link? The old one stops working at once; add the new one to your calendar app.')) return;
            const r = await api('feed/replace');
            if (r.status === 200) { state.feedUrl = r.data.feedUrl; render(); toast('New link ready. The old one no longer works.'); }
          },
        }, 'Replace this link (if it leaked)')));
  }

  function renderSaveBar() {
    let bar = document.querySelector('.savebar');
    if (!dirty) { if (bar) bar.remove(); return; }
    const invalid = draft.weekly.some((r) => r.some(([a, b]) => !(a < b)));
    if (!bar) {
      bar = el('div', { class: 'savebar' });
      document.body.appendChild(bar);
    }
    bar.replaceChildren(el('div', { class: 'in' },
      el('span', { class: 'grow small' }, invalid ? 'Fix the highlighted hours to save.' : 'You have unsaved changes.'),
      el('button', { class: 'btn2', type: 'button', onclick: () => { draft = structuredClone(state.settings); dirty = false; notice = ''; render(); refreshPreview(); } }, 'Discard'),
      el('button', { class: 'btn', type: 'button', disabled: invalid, onclick: save }, 'Save changes')));
  }

  async function save() {
    const r = await api('settings', { settings: draft });
    if (r.status === 200) {
      state.settings = r.data.settings;
      state.source = 'page';
      state.savedAt = new Date().toISOString();
      draft = structuredClone(r.data.settings);
      dirty = false;
      notice = '';
      lastOutside = r.data.outsideHours || [];
      for (const b of state.bookings) b.outsideHours = lastOutside.includes(b.timeId);
      render();
      toast('Saved. Visitors see the new times within a minute.');
      refreshPreview();
    } else if (r.status === 400) {
      toast((r.data.errors || ['Check the highlighted fields.']).join(' '));
    } else if (r.status !== 401) {
      toast("Couldn't save. Try again.");
    }
  }

  const TABS = [['overview', 'Overview'], ['availability', 'Availability'], ['calendar', 'Calendar'], ['assistant', 'Assistant']];
  const tabOf = (hash) => { const m = /^#(overview|availability|calendar|assistant)$/.exec(hash || ''); return m ? m[1] : null; };
  let tab = tabOf(location.hash) || 'overview';
  function go(next) {
    tab = next;
    history.replaceState(null, '', `#${next}`);
    render();
    window.scrollTo(0, 0);
    const t = document.querySelector('.tab[aria-selected="true"]');
    if (t) t.focus();
  }

  const SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function daysSummary() {
    const on = ORDER.filter((d) => draft.weekly[d].length);
    if (!on.length) return 'No hours set';
    const idx = on.map((d) => ORDER.indexOf(d));
    const consecutive = idx.every((v, i) => i === 0 || v === idx[i - 1] + 1);
    return consecutive && on.length > 2 ? `${SHORT[on[0]]}-${SHORT[on[on.length - 1]]}` : on.map((d) => SHORT[d]).join(', ');
  }

  function appBar() {
    const book = safeHref(state.bookUrl);
    const menu = el('details', { class: 'menu' },
      el('summary', { class: 'btn2' }, 'Account ▾'),
      el('div', { class: 'menulist' },
        book ? el('a', { href: book, target: '_blank', rel: 'noopener noreferrer' }, 'Open my booking page ↗') : null,
        el('button', { type: 'button', onclick: async () => { await api('signout'); setSession(null); state = null; askForLink('Signed out.'); } }, 'Sign out'),
        el('button', { type: 'button', onclick: async () => { if (!window.confirm('Sign out on every device?')) return; await api('signout', { everywhere: true }); setSession(null); state = null; askForLink('Signed out everywhere.'); } }, 'Sign out everywhere')));
    return el('header', { class: 'appbar' },
      el('div', { class: 'who' }, el('div', { class: 'avatar', 'aria-hidden': 'true' }, (state.ownerName || '?').trim().charAt(0).toUpperCase()),
        el('div', { class: 'grow' }, el('div', { class: 'bname' }, state.ownerName), el('div', { class: 'bsite' }, state.domain))),
      el('div', { class: 'acts' },
        book ? el('a', { class: 'btn2 wideonly', href: book, target: '_blank', rel: 'noopener noreferrer' }, 'Booking page ↗') : null,
        session() ? menu : el('button', { class: 'btn2', type: 'button', onclick: async () => { const r = await api('link'); toast(r.status === 202 ? 'Sign-in link sent to your notification email.' : "Couldn't send it."); } }, 'Email me a sign-in link')));
  }

  function tabBar() {
    const buttons = TABS.map(([id, label]) => el('button', {
      class: 'tab', type: 'button', role: 'tab', id: `tab-${id}`, 'aria-controls': 'panel', 'aria-selected': tab === id ? 'true' : 'false', tabindex: tab === id ? '0' : '-1',
      onclick: () => go(id),
    }, label));
    const bar = el('nav', { class: 'tabs', role: 'tablist', 'aria-label': 'Owner page sections' }, buttons);
    bar.addEventListener('keydown', (e) => {
      const i = TABS.findIndex(([id]) => id === tab);
      const n = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : null;
      if (n === null) return;
      e.preventDefault();
      go(TABS[(n + TABS.length) % TABS.length][0]);
    });
    return bar;
  }

  function overviewTab() {
    const g = state.google || {};
    const next = state.bookings[0];
    const stat = (label, value, sub, target) => el('button', { class: 'stat', type: 'button', onclick: () => go(target) },
      el('span', { class: 'slabel' }, label), el('strong', {}, value), sub ? el('span', { class: 'ssub' }, sub) : null);
    const outside = state.bookings.filter((b) => b.outsideHours).length;
    return [
      el('div', { class: 'stats' },
        stat('Upcoming calls', String(state.bookings.length), next ? `Next: ${next.ownerLabel}` : 'None booked', 'overview'),
        stat('Bookings', draft.bookings ? 'Open' : 'Off', draft.bookings ? `${daysSummary()}, ${draft.meetingMinutes} min calls` : 'Visitors see your contact link', 'availability'),
        stat('Google Calendar', g.connected ? (g.error ? 'Needs attention' : 'Connected') : 'Not connected', g.connected ? (g.invites ? 'Meet links and invitations on' : 'Invitations off') : 'Set it up for Meet links', 'calendar'),
        stat('Assistant', state.paused ? 'Paused' : 'Answering', `$${state.spend.monthUsd.toFixed(2)} this month`, 'assistant')),
      section('Upcoming calls', null,
        outside ? el('p', { class: 'note' }, `${outside} booking${outside === 1 ? ' is' : 's are'} outside your hours. They stay booked; cancel ${outside === 1 ? 'it' : 'them'} here if needed.`) : null,
        cancelledNote ? el('p', { class: 'note ok' }, `Cancelled the call with ${cancelledNote.name}. `, el('a', { href: cancelledNote.href }, `Write to ${cancelledNote.name}`), ' (opens your mail app with a draft).') : null,
        bookingsList()),
      section('Your booking page', 'Share this link in your email signature or social profiles. A booked time disappears for everyone else.',
        state.bookUrl ? copyRow(state.bookUrl, 'Booking link') : null),
    ];
  }

  function availabilityTab() {
    return [el('div', { class: 'cols' },
      el('div', {},
        section({ title: 'Weekly hours', action: copyMondayAction() }, state.source === 'page'
          ? `Times in ${draft.timeZone}. Saved on this page${state.savedAt ? ` on ${new Date(state.savedAt).toLocaleString()}` : ''}.`
          : `Times in ${draft.timeZone}. Now using profile.md; changes saved here take over without redeploying.`,
        weekEditor(),
        state.source === 'page' ? el('button', {
          class: 'linkbtn', type: 'button', style: 'margin-top:10px',
          onclick: async () => {
            if (!window.confirm('Go back to the hours and rules in profile.md? This replaces what you saved here.')) return;
            const r = await api('reset');
            if (r.status === 200) { state.settings = r.data.settings; state.source = 'profile'; draft = structuredClone(r.data.settings); dirty = false; render(); refreshPreview(); toast('Back to the profile.md values.'); }
          },
        }, 'Go back to the profile.md values') : null),
        section('Booking rules', null, rulesEditor()),
        section('Days off', 'Holidays, travel, sick days: blocked days get no calls.', daysOffEditor())),
      el('div', { class: 'side' },
        section('Next 7 days, as visitors see them', 'Updates as you edit. Your calendars and existing bookings are included.', el('div', { id: 'preview' }, previewBody()))))];
  }

  function calendarTab() {
    return [meetingEditor(), googleSection(), calendarsSection(), feedSection()];
  }

  function assistantTab() {
    return [
      section({ title: 'Chat assistant', action: pill(state.paused ? 'Paused' : 'Answering', !state.paused) }, null,
        el('p', {}, state.paused ? 'Paused: visitors see your contact link instead of the chat. The booking calendar still works.' : 'Answering visitors\' questions from your profile.'),
        el('p', { class: 'small muted' }, `Model spend (estimated): $${state.spend.dayUsd.toFixed(4)} today of $${Number(state.spend.dailyCeilingUsd).toFixed(2)}, $${state.spend.monthUsd.toFixed(4)} this month of $${Number(state.spend.monthlyCeilingUsd).toFixed(2)}. AWS's bill is authoritative.`),
        el('button', {
          class: 'btn2', type: 'button',
          onclick: async () => { const r = await api('pause', { paused: !state.paused }); if (r.status === 200) { state.paused = r.data.paused; render(); toast(state.paused ? 'Paused (takes effect within 30 seconds).' : 'Resumed.'); } },
        }, state.paused ? 'Resume the assistant' : 'Pause the assistant')),
      section('The calendar on your own pages', null,
        el('p', { class: 'small' }, 'Any page that has the assistant\'s script line can show the booking calendar: add an empty element ', el('code', {}, '<div data-portfolio-calendar></div>'), ' where it should appear. Add ', el('code', {}, 'data-heading="off"'), ' if the page already has its own title.')),
    ];
  }

  function render() {
    const body = { overview: overviewTab, availability: availabilityTab, calendar: calendarTab, assistant: assistantTab }[tab]();
    app.replaceChildren(...[appBar(), tabBar(),
      notice ? el('p', { class: 'note', role: 'alert' }, notice) : null,
      el('div', { id: 'panel', role: 'tabpanel', 'aria-labelledby': `tab-${tab}` }, ...body.filter(Boolean))].filter(Boolean));
    renderSaveBar();
  }
  document.addEventListener('click', (e) => {
    for (const m of document.querySelectorAll('details.menu[open]')) if (!m.contains(e.target)) m.removeAttribute('open');
  });

  // ---------- start ----------
  const googleOutcome = /^#google=([a-z_]+)(?:&reason=([a-z_]+))?/.exec(location.hash);
  if (googleOutcome) {
    tab = 'calendar';
    history.replaceState(null, '', `${location.pathname}#calendar`);
    setTimeout(() => toast(googleOutcome[1] === 'connected' ? 'Google Calendar connected.' : (GOOGLE_ERRORS[googleOutcome[2]] || "Google Calendar wasn't connected.")), 600);
  }
  if (linkToken) confirmLink();
  else if (session()) load();
  else askForLink('');
})();
