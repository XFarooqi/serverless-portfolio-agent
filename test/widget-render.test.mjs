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
  window: { __portfolioAgentTest: hook }, document, URL, console,
});
const { renderMarkdown, safeUrl } = hook;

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
