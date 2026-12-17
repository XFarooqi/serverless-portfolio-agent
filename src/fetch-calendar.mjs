// Fetches a calendar address the owner pasted, without letting it reach anything private: https only, default
// port only, every resolved address checked at connection time (so DNS can't swap in a private address after a
// check), redirects re-checked, and caps on time and size. The body never goes back to the requester.

import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import zlib from 'node:zlib';

const blocked = new net.BlockList();
for (const [addr, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(addr, bits, 'ipv4');
for (const [addr, bits] of [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2001:db8::', 32], ['100::', 64], ['2001::', 32],
]) blocked.addSubnet(addr, bits, 'ipv6');

// IPv6 forms that carry an IPv4 address: mapped (::ffff:a.b.c.d), NAT64 (64:ff9b::/96) and 6to4 (2002::/16).
function embeddedV4(ip) {
  const lower = ip.toLowerCase();
  const dotted = /^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (dotted) return dotted[1];
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex) {
    const a = parseInt(hex[1], 16);
    const b = parseInt(hex[2], 16);
    return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  }
  const sixToFour = /^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4}):/.exec(lower);
  if (sixToFour) {
    const a = parseInt(sixToFour[1], 16);
    const b = parseInt(sixToFour[2], 16);
    return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  }
  return null;
}

export function isPublicAddress(ip) {
  const family = net.isIP(String(ip || ''));
  if (family === 4) return !blocked.check(ip, 'ipv4');
  if (family === 6) {
    if (blocked.check(ip, 'ipv6')) return false;
    if (/^::ffff:/i.test(ip) || /^64:ff9b::/i.test(ip) || /^2002:/i.test(ip)) {
      const v4 = embeddedV4(ip);
      return Boolean(v4) && !blocked.check(v4, 'ipv4');
    }
    return true;
  }
  return false;
}

export const ERRORS = {
  bad_url: "That isn't a web address.",
  not_https: 'Use an address that starts with https:// (webcal:// works too).',
  private_address: 'That address points to a private or local network.',
  dns: "The calendar's server wasn't found. Check the address.",
  network: "Couldn't connect to the calendar's server.",
  timeout: "The calendar's server didn't answer in time.",
  too_large: 'The calendar file is larger than 5 MB.',
  too_many_redirects: 'The address redirects too many times.',
  not_icalendar: "That address didn't return a calendar file. Copy the iCal or ICS link, not the web page.",
  http_401: 'The calendar server refused access (401). Is the calendar still shared or published?',
  http_403: 'The calendar server refused access (403). Is the calendar still shared or published?',
  http_404: "The calendar server says there's nothing at that address (404). The link may have been reset.",
};
export const errorText = (code) => ERRORS[code] || (code && code.startsWith('http_') ? `The calendar server answered with an error (${code.slice(5)}).` : 'The calendar could not be read.');

export function normalizeCalendarUrl(input) {
  let raw = String(input || '').trim();
  if (!raw || raw.length > 2048) return { error: 'bad_url' };
  raw = raw.replace(/^webcals?:\/\//i, 'https://');
  let u;
  try { u = new URL(raw); } catch { return { error: 'bad_url' }; }
  if (u.protocol !== 'https:') return { error: 'not_https' };
  if (u.username || u.password || (u.port && u.port !== '443')) return { error: 'not_https' };
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && !isPublicAddress(host)) return { error: 'private_address' };
  if (/^(localhost|.*\.localhost|.*\.internal|.*\.local)$/i.test(host)) return { error: 'private_address' };
  u.hash = '';
  return { url: u.href };
}

// dns.lookup wrapper that refuses private answers. Node calls it at connection time.
export function guardedLookup(lookup = dns.lookup) {
  return (hostname, options, callback) => {
    const opts = typeof options === 'object' && options ? options : { family: options };
    lookup(hostname, { ...opts, all: true }, (err, addresses) => {
      if (err) return callback(err);
      const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: opts.family || net.isIP(addresses) }];
      if (!list.length || list.some((a) => !isPublicAddress(a.address))) {
        const e = new Error('private address');
        e.code = 'EPRIVATE';
        return callback(e);
      }
      if (opts.all) return callback(null, list);
      return callback(null, list[0].address, list[0].family);
    });
  };
}

export async function fetchCalendar(address, { timeoutMs = 8000, maxBytes = 5 * 1024 * 1024, request = https.request, lookup = dns.lookup, redirects = 3 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let current = normalizeCalendarUrl(address);
  for (let hop = 0; hop <= redirects; hop++) {
    if (current.error) return current;
    const left = deadline - Date.now();
    if (left <= 0) return { error: 'timeout' };
    // eslint-disable-next-line no-await-in-loop
    const r = await once(current.url, { left, maxBytes, request, lookup });
    if (r.redirect) {
      let next;
      try { next = new URL(r.redirect, current.url).href; } catch { return { error: 'bad_url' }; }
      current = normalizeCalendarUrl(next);
      continue;
    }
    if (r.error) return r;
    if (!/^\s*BEGIN:VCALENDAR/i.test(r.text.slice(0, 200))) return { error: 'not_icalendar' };
    return { text: r.text, url: current.url };
  }
  return { error: 'too_many_redirects' };
}

function once(url, { left, maxBytes, request, lookup }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    const req = request(url, {
      method: 'GET',
      lookup: guardedLookup(lookup),
      headers: { accept: 'text/calendar, text/plain;q=0.9, */*;q=0.1', 'accept-encoding': 'gzip', 'user-agent': 'serverless-portfolio-agent calendar reader' },
    }, (res) => {
      const status = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.resume();
        return finish({ redirect: res.headers.location });
      }
      if (status !== 200) {
        res.resume();
        return finish({ error: `http_${status}` });
      }
      const gz = /gzip/i.test(res.headers['content-encoding'] || '');
      const stream = gz ? res.pipe(zlib.createGunzip()) : res;
      const chunks = [];
      let size = 0;
      stream.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) { req.destroy(); finish({ error: 'too_large' }); return; }
        chunks.push(c);
      });
      stream.on('end', () => finish({ text: Buffer.concat(chunks).toString('utf8') }));
      stream.on('error', () => finish({ error: 'network' }));
    });
    const timer = setTimeout(() => { req.destroy(); finish({ error: 'timeout' }); }, left);
    req.on('error', (err) => {
      const code = err?.code === 'EPRIVATE' ? 'private_address' : (err?.code === 'ENOTFOUND' || err?.code === 'EAI_AGAIN') ? 'dns' : 'network';
      finish({ error: code });
    });
    req.end();
  });
}
