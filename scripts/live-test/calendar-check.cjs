#!/usr/bin/env node
// Real-browser check of the booking calendar and the owner page, with screenshots. Needs Playwright; point
// PLAYWRIGHT at its module folder and CHROME at a Chrome or Chrome for Testing binary if they aren't found.
//
//   node scripts/live-test/calendar-check.cjs <function-or-dev-url> <output-folder> [sign-in-url]
//   e.g. node scripts/live-test/calendar-check.cjs http://localhost:8787 /tmp/shots
//
// Without a sign-in URL it reads the owner's sign-in link from the dev server's log (DEV_LOG, default
// dev-server.log), so the owner-page part only runs locally unless you pass a link from ./manage.sh owner-link.
// SITE_PAGE: a page that embeds the widget, for the chat-panel check (default <url>/, the dev server's demo).
// Checks: /book on desktop and at 360 px in dark mode, booking with the keyboard alone, a second visitor no
// longer sees the booked time, the calendar inside the chat panel and back, the owner page signed in.
// On a live deployment each booking sends the owner an email and counts toward the booking limits.

const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const fs = require('fs');
const path = require('path');

const [BASE, OUT, SIGN_IN] = process.argv.slice(2);
if (!BASE || !OUT) {
  console.error('usage: node scripts/live-test/calendar-check.cjs <function-or-dev-url> <output-folder> [sign-in-url]');
  process.exit(1);
}
const CHROME = process.env.CHROME || undefined;
const cal = (s) => `[data-portfolio-agent-calendar] >> css=${s}`;
const panel = (s) => `[data-portfolio-agent] >> css=${s}`;
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); };

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  const errors = [];
  // Script errors and server failures count; expected 4xx answers (like the refused name below) don't.
  const watch = (page) => {
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    page.on('response', (r) => { if (r.status() >= 500 || (r.status() === 404 && !/\/owner\/api\//.test(r.url()))) errors.push(`${r.status()} ${r.url()}`); });
  };

  // 1. Desktop /book, keyboard only, New York visitor.
  const desk = await browser.newContext({ viewport: { width: 1100, height: 900 }, timezoneId: 'America/New_York', locale: 'en-US', deviceScaleFactor: 2 });
  const page = await desk.newPage();
  watch(page);
  await page.goto(`${BASE}/book`);
  await page.waitForSelector(cal('.slot'));
  await page.screenshot({ path: path.join(OUT, 'calendar-book.png'), fullPage: false, clip: { x: 0, y: 0, width: 1100, height: 560 } });
  const firstDay = await page.locator(cal('.day[tabindex="0"]')).getAttribute('data-key');
  await page.locator(cal('.day[tabindex="0"]')).focus();
  // Move right until the next open day, then pick it with Enter.
  let key = firstDay;
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press('ArrowRight');
    key = await page.evaluate(() => document.querySelector('[data-portfolio-agent-calendar]').shadowRoot.activeElement?.getAttribute('data-key'));
    const open = await page.evaluate(() => document.querySelector('[data-portfolio-agent-calendar]').shadowRoot.activeElement?.classList.contains('open'));
    if (open) break;
  }
  await page.keyboard.press('Enter');
  const onSlot = await page.evaluate(() => document.querySelector('[data-portfolio-agent-calendar]').shadowRoot.activeElement?.className);
  check('keyboard: Enter on a day moves focus to its first time', onSlot === 'slot', `day ${key}, focus on ${onSlot}`);
  const picked = await page.evaluate(() => document.querySelector('[data-portfolio-agent-calendar]').shadowRoot.activeElement?.textContent);
  await page.keyboard.press('Enter');
  const onName = await page.evaluate(() => document.querySelector('[data-portfolio-agent-calendar]').shadowRoot.activeElement?.getAttribute('name'));
  check('keyboard: Enter on a time opens the form with focus on the name', onName === 'name', onName);
  await page.keyboard.type('Lee <b>Park</b>');
  await page.keyboard.press('Tab');
  await page.keyboard.type(`lee+${Date.now()}@example.org`);
  await page.keyboard.press('Tab');
  await page.keyboard.type('Moving our <script>alert(1)</script> API to Lambda');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  const onSubmit = await page.evaluate(() => document.querySelector('[data-portfolio-agent-calendar]').shadowRoot.activeElement?.textContent);
  check('keyboard: the hidden field is skipped; Tab reaches Confirm booking', onSubmit === 'Confirm booking', onSubmit);
  await page.screenshot({ path: path.join(OUT, 'calendar-form.png'), clip: { x: 0, y: 0, width: 1100, height: 760 } });
  await page.waitForTimeout(3100);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /name/.test(document.querySelector('[data-portfolio-agent-calendar]').shadowRoot.querySelector('.err[role=alert]')?.textContent || ''), null, { timeout: 15000 });
  const nameError = await page.locator(cal('form .err')).textContent();
  check('a name with < > is refused with a readable message', /Please check your name/.test(nameError), nameError);
  await page.locator(cal('input[name="name"]')).fill('Lee Park');
  await page.locator(cal('button[type="submit"]')).focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector(cal('.card'), { timeout: 15000 });
  const booked = await page.locator(cal('.card strong')).textContent();
  check('booked card shows the time', /^Booked: /.test(booked), booked);
  await page.screenshot({ path: path.join(OUT, 'calendar-booked.png'), clip: { x: 0, y: 0, width: 1100, height: 420 } });

  // 2. A second visitor no longer sees that time.
  const other = await browser.newContext({ viewport: { width: 1100, height: 900 }, timezoneId: 'America/New_York', locale: 'en-US' });
  const p2 = await other.newPage();
  watch(p2);
  await p2.goto(`${BASE}/book`);
  await p2.waitForSelector(cal('.slot'));
  await p2.locator(cal(`.day[data-key="${key}"]`)).click();
  const times2 = await p2.locator(cal('.slot')).allTextContents();
  check('the booked time is gone for the next visitor', !times2.includes(picked), `${picked} not in [${times2.join(', ')}]`);

  // 3. 360 px, dark mode, Karachi.
  const phone = await browser.newContext({ viewport: { width: 360, height: 780 }, timezoneId: 'Asia/Karachi', locale: 'en-GB', colorScheme: 'dark', deviceScaleFactor: 2 });
  const p3 = await phone.newPage();
  watch(p3);
  await p3.goto(`${BASE}/book`);
  await p3.waitForSelector(cal('.day.open'));
  const width = await p3.evaluate(() => document.documentElement.scrollWidth);
  check('360 px: no sideways scrolling', width <= 360, `scrollWidth ${width}`);
  await p3.screenshot({ path: path.join(OUT, 'calendar-phone-dark.png'), fullPage: true });
  // Narrow screens show the dates first; tapping one replaces them with that date's times.
  await p3.locator(cal('.day.open')).first().click();
  await p3.waitForSelector(cal('.slot'));
  const gridLeft = await p3.locator(cal('table.grid')).count();
  check('360 px: tapping a date shows its times in place of the dates', gridLeft === 0, `${await p3.locator(cal('.slot')).count()} times shown`);
  await p3.screenshot({ path: path.join(OUT, 'calendar-phone-times.png'), fullPage: true });

  // 4. Inside the chat panel (demo page of the dev server, or any page with the widget).
  const p4 = await desk.newPage();
  watch(p4);
  await p4.goto(process.env.SITE_PAGE || `${BASE}/`); // a page with the widget line, e.g. the dev server with --widget-url
  if (await p4.locator(panel('.launcher')).count()) {
    await p4.locator(panel('.launcher')).click();
    await p4.locator(panel('textarea')).fill('Hello');
    await p4.locator(panel('textarea')).press('Enter');
    await p4.waitForFunction(() => { const t = document.querySelector('[data-portfolio-agent]').shadowRoot.querySelector('textarea'); return t && !t.disabled; }, null, { timeout: 40000 });
    const before = await p4.locator(panel('.msg')).count();
    await p4.locator('[data-portfolio-agent] >> text=Pick a time').click();
    await p4.waitForSelector(panel('.calview .day.open'));
    await p4.screenshot({ path: path.join(OUT, 'calendar-in-chat.png'), clip: { x: 1100 - 20 - 380 - 14, y: 900 - 88 - 580 - 14, width: 408, height: 676 } });
    await p4.keyboard.press('Escape');
    const after = await p4.locator(panel('.msg')).count();
    const textareaVisible = await p4.locator(panel('textarea')).isVisible();
    check('chat: Pick a time opens the calendar; Escape returns with the conversation', after === before && textareaVisible, `${before} -> ${after} messages`);
  } else {
    check('chat: skipped (no chat widget on the start page)', true);
  }

  // 5. Owner page.
  let signIn = SIGN_IN;
  if (!signIn) {
    const owner = await desk.newPage();
    await owner.goto(`${BASE}/owner`);
    await owner.getByRole('button', { name: 'Email me a sign-in link' }).click();
    await owner.waitForTimeout(600);
    const log = fs.existsSync(process.env.DEV_LOG || 'dev-server.log') ? fs.readFileSync(process.env.DEV_LOG || 'dev-server.log', 'utf8') : '';
    const m = [...log.matchAll(/(https?:\/\/\S+\/owner#k=[A-Za-z0-9_-]{43})/g)].pop();
    signIn = m && m[1];
    await owner.close();
  }
  if (signIn) {
    const o = await phone.newPage();
    watch(o);
    await o.goto(signIn);
    check('owner: the token is removed from the address bar', !o.url().includes('#k='), o.url());
    await o.getByRole('button', { name: 'Sign in' }).click();
    await o.waitForSelector('text=Your weekly hours');
    await o.waitForTimeout(700);
    const w = await o.evaluate(() => document.documentElement.scrollWidth);
    check('owner: signed in; 360 px without sideways scrolling', w <= 360, `scrollWidth ${w}`);
    await o.screenshot({ path: path.join(OUT, 'owner-phone-dark.png'), fullPage: false });
    const ownerDesk = await desk.newPage();
    const s = await o.evaluate(() => localStorage.getItem('portfolio-agent-owner'));
    await ownerDesk.goto(`${BASE}/owner`);
    await ownerDesk.evaluate((v) => localStorage.setItem('portfolio-agent-owner', v), s);
    await ownerDesk.setViewportSize({ width: 1000, height: 1300 });
    await ownerDesk.reload();
    await ownerDesk.waitForSelector('text=Your weekly hours');
    await ownerDesk.waitForTimeout(700);
    await ownerDesk.screenshot({ path: path.join(OUT, 'owner-page.png'), fullPage: false });
    const listed = await ownerDesk.locator('.booking').count();
    check('owner: the booking made above is listed', listed >= 1, `${listed} bookings`);
  } else {
    check('owner: skipped (no sign-in link; pass one from ./manage.sh owner-link)', true);
  }

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `  (${r.detail})` : ''}`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
