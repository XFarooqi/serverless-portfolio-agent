// HTML versions of the owner's emails (sent next to the plain-text version when Amazon SES is configured).
// Every value is escaped; only http(s) and mailto links become clickable. Layout uses tables and inline styles,
// the only styling most mail apps keep.

export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function safeHref(u) {
  try {
    const x = new URL(String(u));
    return ['https:', 'http:', 'mailto:'].includes(x.protocol) ? x.href : null;
  } catch {
    return null;
  }
}

const URL_RE = /(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])/g;
// Escaped text with bare http(s) addresses turned into links (the address itself is the visible text).
function linkify(text) {
  return String(text).split(URL_RE).map((part, i) => {
    if (i % 2 === 0) return escapeHtml(part);
    const href = safeHref(part);
    return href ? `<a href="${escapeHtml(href)}" style="color:#2563eb;word-break:break-all">${escapeHtml(part)}</a>` : escapeHtml(part);
  }).join('');
}

const HEX = /^#[0-9a-fA-F]{6}$/;

// sections: { brand, heading, intro, rows: [[label, value]], quote: {label, text}, buttons: [{label, url}], notes: [], footer }
export function renderEmail({ accent, brand = '', heading, intro = '', paragraphs = [], rows = [], quote = null, buttons = [], notes = [], footer = '' }) {
  const color = HEX.test(accent || '') ? accent : '#2563eb';
  const p = (t, style = '') => (t ? `<p style="margin:0 0 12px;font-size:15px;line-height:1.55;color:#1f2937;${style}">${linkify(t)}</p>` : '');
  const rowHtml = rows.filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `<tr><td style="padding:6px 12px 6px 0;font-size:13px;color:#6b7280;white-space:nowrap;vertical-align:top">${escapeHtml(k)}</td><td style="padding:6px 0;font-size:14px;color:#111827;vertical-align:top">${linkify(v)}</td></tr>`).join('');
  const btnHtml = buttons.map((b) => {
    const href = safeHref(b.url);
    if (!href) return '';
    const primary = b.primary !== false && buttons.indexOf(b) === 0;
    const style = primary
      ? `background:${color};color:#ffffff;border:1px solid ${color}`
      : 'background:#ffffff;color:#111827;border:1px solid #d1d5db';
    return `<a href="${escapeHtml(href)}" style="display:inline-block;margin:0 8px 8px 0;padding:10px 16px;border-radius:8px;font-size:14px;font-weight:600;text-decoration:none;${style}">${escapeHtml(b.label)}</a>`;
  }).join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px">
<tr><td style="height:4px;background:${color};border-radius:12px 12px 0 0;font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td style="padding:22px 28px 6px">
${brand ? `<div style="font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:#6b7280;margin-bottom:6px">${escapeHtml(brand)}</div>` : ''}
<h1 style="margin:0 0 14px;font-size:20px;line-height:1.3;color:#111827">${escapeHtml(heading)}</h1>
${p(intro)}
${paragraphs.filter(Boolean).map((x) => p(x)).join('')}
${rowHtml ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 14px">${rowHtml}</table>` : ''}
${quote && quote.text ? `<div style="margin:0 0 16px"><div style="font-size:13px;color:#6b7280;margin-bottom:4px">${escapeHtml(quote.label)}</div><div style="border-left:3px solid #e5e7eb;padding:6px 12px;font-size:14px;line-height:1.5;color:#374151;white-space:pre-wrap">${escapeHtml(quote.text)}</div></div>` : ''}
${btnHtml ? `<div style="margin:4px 0 10px">${btnHtml}</div>` : ''}
${notes.filter(Boolean).map((n) => p(n, 'font-size:13px;color:#4b5563')).join('')}
</td></tr>
<tr><td style="padding:14px 28px 22px;border-top:1px solid #f0f1f3;font-size:12px;line-height:1.5;color:#9ca3af">${linkify(footer)}</td></tr>
</table></td></tr></table></body></html>`;
  return html;
}

// A plain text email as simple HTML: paragraphs, escaped, with links. For the less frequent emails.
export function textToHtml(text, { accent, brand = '', heading = '' } = {}) {
  const paras = String(text).split(/\n{2,}/);
  return renderEmail({ accent, brand, heading: heading || paras.shift() || '', paragraphs: paras.map((x) => x.replace(/\n/g, ' ')) });
}
