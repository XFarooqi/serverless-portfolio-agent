import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Minimal DOM: enough for the widget's renderer. Nodes record tag, attributes and children.
class Node {
  constructor(tag, text) { this.tagName = tag; this.text = text; this.attributes = {}; this.children = []; this.listeners = {}; }
  appendChild(c) { if (c.tagName === '#fragment') this.children.push(...c.children); else this.children.push(c); return c; }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  addEventListener(k, f) { this.listeners[k] = f; }
  set className(v) { this.attributes.class = v; }
  get textContent() { return this.tagName === '#text' ? this.text : this.children.map((c) => c.textContent).join(''); }
}
const document = {
  currentScript: null,
  createElement: (t) => new Node(t.toUpperCase()),
  createTextNode: (s) => new Node('#text', String(s)),
  createDocumentFragment: () => new Node('#fragment'),
};
const hook = {};
vm.runInNewContext(readFileSync(new URL('../widget/widget.js', import.meta.url), 'utf8'), {
  window: { __portfolioAgentTest: hook }, document, URL, console, Intl, Date,
});
const { renderMarkdown, safeUrl, dayKey, groupByDay, monthGrid, addDays, bookingCard } = hook;

const all = (n, out = []) => { out.push(n); n.children.forEach((c) => all(c, out)); return out; };
const tags = (frag) => all(frag).map((n) => n.tagName).filter((t) => !t.startsWith('#'));

test('hostile model text renders as plain text: no script, iframe or img elements', () => {
  const frag = renderMarkdown('<script>alert(1)</script> <img src=x onerror=alert(1)> <iframe src="https://evil.example"></iframe>');
  // only a paragraph and a plain https link (from the URL inside the iframe text) are created
  assert.deepEqual(tags(frag), ['P', 'A']);
  assert.equal(all(frag).find((n) => n.tagName === 'A').attributes.href, 'https://evil.example/');
  assert.match(frag.textContent, /<script>alert\(1\)<\/script>/);
  assert.ok(!all(frag).some((n) => Object.keys(n.attributes).some((k) => k.startsWith('on'))));
});

test('links: only http(s); javascript: and data: stay text; rel and target are set', () => {
  const frag = renderMarkdown('[click](javascript:alert(1)) [x](data:text/html,hi) [ok](https://example.com/a) see https://example.org/b.');
  const links = all(frag).filter((n) => n.tagName === 'A');
  assert.deepEqual(links.map((a) => a.attributes.href), ['https://example.com/a', 'https://example.org/b']);
  for (const a of links) {
    assert.equal(a.attributes.target, '_blank');
    assert.match(a.attributes.rel, /noopener/);
  }
  assert.match(frag.textContent, /click/);
  assert.ok(!frag.textContent.includes('https://example.org/b.') || links[1].attributes.href.endsWith('/b'), 'trailing period not part of the link');
});

test('markdown subset: bold, code, lists, paragraphs, line breaks', () => {
  const frag = renderMarkdown('**Parcel Pulse** uses `Lambda`.\nSecond line\n\n- one\n- two\n\n1. first\n2. second');
  assert.deepEqual(tags(frag), ['P', 'STRONG', 'CODE', 'BR', 'UL', 'LI', 'LI', 'OL', 'LI', 'LI']);
});

test('safeUrl allowlist', () => {
  assert.equal(safeUrl('javascript:alert(1)'), null);
  assert.equal(safeUrl('mailto:sam@example.com'), null);
  assert.equal(safeUrl('mailto:sam@example.com', { mailto: true }), 'mailto:sam@example.com');
  assert.equal(safeUrl('https://calendar.google.com/x', { hosts: ['calendar.google.com'] }), 'https://calendar.google.com/x');
  assert.equal(safeUrl('https://calendar.google.com.evil.example/x', { hosts: ['calendar.google.com'] }), null);
});

// ---- booking calendar (feature 002) ----

test('calendar days: times group by the visitor\'s calendar day, across the date line and clock changes', () => {
  const t = (s) => Date.parse(s);
  const times = [t('2027-02-04T10:00:00Z'), t('2027-02-04T23:30:00Z'), t('2027-02-05T10:00:00Z')];
  assert.deepEqual([...groupByDay(times, 'Europe/London').keys()], ['2027-02-04', '2027-02-05']);
  // Auckland is UTC+13 in February: 10:00Z on the 4th is 23:00 that day; the other two fall on the 5th.
  assert.deepEqual([...groupByDay(times, 'Pacific/Auckland').entries()].map(([k, v]) => [k, v.length]), [['2027-02-04', 1], ['2027-02-05', 2]]);
  assert.equal(dayKey(t('2027-03-28T00:30:00Z'), 'Europe/London'), '2027-03-28');
  assert.equal(dayKey(t('2027-03-27T23:30:00Z'), 'America/New_York'), '2027-03-27');
  assert.equal(addDays('2027-02-28', 1), '2027-03-01');
  assert.equal(addDays('2027-03-01', -1), '2027-02-28');
});

test('month grid: February 2027 starting Monday and Sunday', () => {
  const mon = monthGrid(2027, 2, 1);
  assert.equal(mon.length, 4, 'Feb 2027 starts on a Monday: exactly 4 weeks');
  assert.equal(mon[0][0], '2027-02-01');
  assert.equal(mon[3][6], '2027-02-28');
  const sun = monthGrid(2027, 2, 0);
  assert.equal(sun[0][0], null);
  assert.equal(sun[0][1], '2027-02-01');
  assert.equal(sun.length, 5);
  assert.ok(sun.every((w) => w.length === 7));
});

test('booking card renders hostile values as text and only allowed calendar links', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const card = bookingCard({
    visitorLabel: evil, ownerLabel: `${evil} GMT`, meetingLink: 'javascript:alert(1)',
    calendar: { google: 'https://calendar.google.com.evil.example/x', outlook: 'https://outlook.live.com/calendar/0/deeplink/compose?x=1', ics: 'BEGIN:VCALENDAR' },
  }, 'Sam', () => ({ appendChild() {} }));
  assert.ok(!tags(card).includes('IMG'));
  assert.match(card.textContent, /<img src=x onerror=alert\(1\)>/);
  const links = all(card).filter((n) => n.tagName === 'A').map((a) => a.attributes.href);
  assert.deepEqual(links, ['https://outlook.live.com/calendar/0/deeplink/compose?x=1'], 'look-alike Google host and javascript: dropped');
  assert.match(card.textContent, /Sam will email you a meeting link/);
});
