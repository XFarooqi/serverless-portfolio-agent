import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { isPublicAddress, normalizeCalendarUrl, guardedLookup, fetchCalendar, errorText } from '../src/fetch-calendar.mjs';

test('address classifier: private, loopback, link-local and special ranges are refused', () => {
  const refused = [
    '127.0.0.1', '127.0.0.53', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1',
    '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '192.0.2.10',
    '::1', '::', 'fe80::1', 'fd00::1', 'fc00::abcd', 'ff02::1', '2001:db8::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '64:ff9b::a9fe:a9fe', '2002:7f00:0001::1', 'not-an-ip', '',
  ];
  for (const ip of refused) assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of ['142.250.80.46', '52.96.1.2', '17.253.144.10', '2607:f8b0:4004:c1b::64', '::ffff:142.250.80.46']) {
    assert.equal(isPublicAddress(ip), true, ip);
  }
  assert.equal(isPublicAddress('172.32.0.1'), true, 'just outside 172.16/12');
});

test('URL rules: https on the default port only, webcal rewritten, no credentials, no local names', () => {
  assert.deepEqual(normalizeCalendarUrl('webcal://p01-caldav.icloud.com/published/2/abc'), { url: 'https://p01-caldav.icloud.com/published/2/abc' });
  assert.deepEqual(normalizeCalendarUrl(' https://calendar.google.com/calendar/ical/x/private-y/basic.ics#frag '), { url: 'https://calendar.google.com/calendar/ical/x/private-y/basic.ics' });
  assert.equal(normalizeCalendarUrl('http://example.com/a.ics').error, 'not_https');
  assert.equal(normalizeCalendarUrl('ftp://example.com/a.ics').error, 'not_https');
  assert.equal(normalizeCalendarUrl('https://user:pw@example.com/a.ics').error, 'not_https');
  assert.equal(normalizeCalendarUrl('https://example.com:8443/a.ics').error, 'not_https');
  assert.equal(normalizeCalendarUrl('https://127.0.0.1/a.ics').error, 'private_address');
  assert.equal(normalizeCalendarUrl('https://[::1]/a.ics').error, 'private_address');
  assert.equal(normalizeCalendarUrl('https://169.254.169.254/latest').error, 'private_address');
  assert.equal(normalizeCalendarUrl('https://localhost/a.ics').error, 'private_address');
  assert.equal(normalizeCalendarUrl('https://db.internal/a.ics').error, 'private_address');
  assert.equal(normalizeCalendarUrl('not a url').error, 'bad_url');
  assert.equal(normalizeCalendarUrl('').error, 'bad_url');
  assert.match(errorText('http_500'), /\(500\)/);
});

test('guarded lookup refuses a name that resolves to a private address (checked at connection time)', async () => {
  const fakeDns = (answers) => (_host, _opts, cb) => cb(null, answers);
  const run = (answers, opts = {}) => new Promise((resolve) => guardedLookup(fakeDns(answers))('cal.example', opts, (err, a, f) => resolve({ err, a, f })));
  assert.equal((await run([{ address: '10.0.0.5', family: 4 }])).err.code, 'EPRIVATE');
  assert.equal((await run([{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }])).err.code, 'EPRIVATE', 'any private answer refuses');
  const ok = await run([{ address: '93.184.216.34', family: 4 }]);
  assert.deepEqual([ok.err, ok.a, ok.f], [null, '93.184.216.34', 4]);
  const all = await run([{ address: '93.184.216.34', family: 4 }], { all: true });
  assert.deepEqual(all.a, [{ address: '93.184.216.34', family: 4 }]);
});

// A stand-in for https.request: routes by URL to scripted responses.
function fakeRequest(routes, seen = []) {
  return (url, options, onResponse) => {
    seen.push({ url, options });
    const req = new EventEmitter();
    req.destroyed = false;
    req.destroy = () => { req.destroyed = true; };
    req.end = () => {
      const route = routes[url];
      setImmediate(() => {
        if (!route) return req.emit('error', Object.assign(new Error('nf'), { code: 'ENOTFOUND' }));
        if (route.error) return req.emit('error', Object.assign(new Error('x'), { code: route.error }));
        if (route.hang) return undefined;
        const res = new PassThrough();
        res.statusCode = route.status || 200;
        res.headers = route.headers || {};
        onResponse(res);
        res.end(route.body || '');
        return undefined;
      });
    };
    return req;
  };
}
const CAL = 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n';

test('fetch: plain and gzip bodies, headers sent, private lookup passed through', async () => {
  const seen = [];
  const routes = {
    'https://cal.example/a.ics': { body: CAL },
    'https://cal.example/gz.ics': { body: gzipSync(Buffer.from(CAL)), headers: { 'content-encoding': 'gzip' } },
  };
  assert.deepEqual(await fetchCalendar('https://cal.example/a.ics', { request: fakeRequest(routes, seen) }), { text: CAL, url: 'https://cal.example/a.ics' });
  assert.equal((await fetchCalendar('webcal://cal.example/gz.ics', { request: fakeRequest(routes) })).text, CAL);
  assert.equal(typeof seen[0].options.lookup, 'function');
  assert.match(seen[0].options.headers['accept-encoding'], /gzip/);
});

test('fetch: redirects are followed and re-checked; limits on redirects, size, time and content', async () => {
  const routes = {
    'https://a.example/1': { status: 302, headers: { location: 'https://b.example/2' } },
    'https://b.example/2': { status: 301, headers: { location: '/3' } },
    'https://b.example/3': { body: CAL },
    'https://a.example/evil': { status: 302, headers: { location: 'https://127.0.0.1/admin' } },
    'https://a.example/http': { status: 302, headers: { location: 'http://a.example/plain' } },
    'https://a.example/loop': { status: 302, headers: { location: 'https://a.example/loop' } },
    'https://a.example/big': { body: `BEGIN:VCALENDAR\n${'x'.repeat(2000)}` },
    'https://a.example/bomb': { body: gzipSync(Buffer.from(`BEGIN:VCALENDAR\n${'x'.repeat(50_000)}`)), headers: { 'content-encoding': 'gzip' } },
    'https://a.example/html': { body: '<!doctype html><title>Sign in</title>' },
    'https://a.example/gone': { status: 404 },
    'https://a.example/slow': { hang: true },
    'https://a.example/refused': { error: 'ECONNREFUSED' },
    'https://a.example/private': { error: 'EPRIVATE' },
  };
  const req = fakeRequest(routes);
  assert.equal((await fetchCalendar('https://a.example/1', { request: req })).text, CAL);
  assert.equal((await fetchCalendar('https://a.example/evil', { request: req })).error, 'private_address');
  assert.equal((await fetchCalendar('https://a.example/http', { request: req })).error, 'not_https');
  assert.equal((await fetchCalendar('https://a.example/loop', { request: req })).error, 'too_many_redirects');
  assert.equal((await fetchCalendar('https://a.example/big', { request: req, maxBytes: 1000 })).error, 'too_large');
  assert.equal((await fetchCalendar('https://a.example/bomb', { request: req, maxBytes: 10_000 })).error, 'too_large', 'size counts decoded bytes');
  assert.equal((await fetchCalendar('https://a.example/html', { request: req })).error, 'not_icalendar');
  assert.equal((await fetchCalendar('https://a.example/gone', { request: req })).error, 'http_404');
  assert.equal((await fetchCalendar('https://a.example/slow', { request: req, timeoutMs: 50 })).error, 'timeout');
  assert.equal((await fetchCalendar('https://a.example/refused', { request: req })).error, 'network');
  assert.equal((await fetchCalendar('https://a.example/private', { request: req })).error, 'private_address');
  assert.equal((await fetchCalendar('https://nowhere.example/x', { request: req })).error, 'dns');
});
