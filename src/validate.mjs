// Validation for everything that comes from a visitor or from the model's tool calls.
// Each validator returns { ok: true, value } or { ok: false, reason } with a reason the model can relay.

// C0 controls except tab and newline, DEL, C1 controls, line/paragraph separators, bidi overrides.
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]/;
const URLISH = /(https?:\/\/|www\.)\S/i;

export const ok = (value) => ({ ok: true, value });
export const fail = (reason) => ({ ok: false, reason });

export function isUuidV4(value) {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function isTimeZone(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) return false;
  if (!/^[A-Za-z0-9_+\-/]+$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function normalizeLocale(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 35) return 'en-US';
  try {
    const [canonical] = Intl.getCanonicalLocales(value);
    return canonical || 'en-US';
  } catch {
    return 'en-US';
  }
}

export function text(value, { field, min = 1, max, multiline = false, allowUrls = true }) {
  if (typeof value !== 'string') return fail(`${field} is missing`);
  let v = value.normalize('NFC').replace(/\r\n?/g, '\n').trim();
  if (!multiline) v = v.replace(/\s+/g, ' ');
  if (CONTROL.test(v)) return fail(`${field} contains characters that aren't allowed`);
  if (!multiline && v.includes('\n')) return fail(`${field} must be one line`);
  if (v.length < min) return fail(`${field} is missing`);
  if (v.length > max) return fail(`${field} is too long (maximum ${max} characters)`);
  if (!allowUrls && URLISH.test(v)) return fail(`${field} can't contain a web address`);
  return ok(v);
}

export function name(value) {
  const r = text(value, { field: 'name', max: 80, allowUrls: false });
  if (!r.ok) return r;
  if (/[<>@{}[\]\\]/.test(r.value)) return fail("name contains characters that aren't allowed");
  return r;
}

export function email(value) {
  if (typeof value !== 'string') return fail('email is missing');
  const v = value.trim();
  if (v.length === 0) return fail('email is missing');
  if (v.length > 254) return fail('email is too long');
  if (CONTROL.test(v) || /\s/.test(v)) return fail("email can't contain spaces");
  const m = /^([^@<>()[\]\\,;:"]+)@([^@<>()[\]\\,;:"]+)$/.exec(v);
  if (!m) return fail("that doesn't look like an email address");
  const [, local, domain] = m;
  if (local.length > 64) return fail("that doesn't look like an email address");
  if (!/^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(domain) || domain.includes('..')
      || domain.startsWith('.') || domain.startsWith('-')) {
    return fail("that doesn't look like an email address");
  }
  return ok(`${local}@${domain.toLowerCase()}`);
}

export const topic = (value) => text(value, { field: 'topic', max: 300 });

export function company(value) {
  if (value === undefined || value === null || value === '') return ok('');
  return text(value, { field: 'company', min: 0, max: 100 });
}

export const ownerMessage = (value) => text(value, { field: 'message', max: 1500, multiline: true });

export function visitorMessage(value, max = 1000) {
  return text(value, { field: 'message', max, multiline: true });
}

export const TIME_ID = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/;

export function timeId(value) {
  if (typeof value !== 'string' || !TIME_ID.test(value)) return fail('time_id is not one of the offered times');
  const ms = Date.parse(value.replace('Z', ':00Z'));
  if (!Number.isFinite(ms)) return fail('time_id is not one of the offered times');
  return ok(value);
}
