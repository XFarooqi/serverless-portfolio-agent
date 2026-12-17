#!/usr/bin/env node
// Real-browser check of the widget on a page that embeds it (live site or the local dev server), with
// screenshots of the chat panel. Needs Playwright; point PLAYWRIGHT at its module folder and CHROME at a
// Chrome or Chrome for Testing binary if they aren't found by default.
//
//   node scripts/live-test/browser-check.cjs <site-url> <output-folder>
//   e.g. node scripts/live-test/browser-check.cjs http://localhost:8787 /tmp/shots
//
// Checks: the host page keeps its own styles, a question, a "doesn't know" answer, the booking flow (times,
// confirm card, click, booked card), Escape closes the panel, a 360 px phone layout, dark mode, and that a
// single-page site keeps the conversation after client-side navigation (needs /spa/ like demo/spa.html).
// Each message costs a little model spend and counts toward the per-visitor limits on a live site.

const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const path = require('path');

const [SITE, OUT] = process.argv.slice(2);
if (!SITE || !OUT) {
  console.error('usage: node scripts/live-test/browser-check.cjs <site-url> <output-folder>');
  process.exit(1);
}
const W = 1280;
const H = 860;
const CLIP = { x: W - 20 - 380 - 14, y: H - 88 - 580 - 14, width: 380 + 28, height: 580 + 88 + 8 };
const sel = (s) => `[data-portfolio-agent] >> css=${s}`;
const shot = (page, name, clip = CLIP) => page.screenshot({ path: path.join(OUT, name), ...(clip ? { clip } : {}) });

async function idle(page) {
  await page.waitForFunction(() => {
    const t = document.querySelector('[data-portfolio-agent]').shadowRoot.querySelector('textarea');
    return t && !t.disabled;
  }, null, { timeout: 40000 });
}
async function say(page, text) {
  const t0 = Date.now();
  await page.locator(sel('textarea')).fill(text);
  await page.locator(sel('textarea')).press('Enter');
  await page.waitForTimeout(150);
  await idle(page);
  await page.waitForTimeout(350);
  return Date.now() - t0;
}

(async () => {
  require('fs').mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const result = { errors: [] };
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, timezoneId: 'America/New_York', locale: 'en-US', deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => result.errors.push(String(e)));
  await page.goto(SITE + '/');
  result.hostFontBefore = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
  await page.locator(sel('.launcher')).click();
  await page.waitForTimeout(400);
  await shot(page, '00-open.png');
  result.msQuestion = await say(page, 'Where is the owner based, and are they free for a project in February?');
  await shot(page, '01-answer.png');
  result.msUnknown = await say(page, 'Which university did they go to?');
  await shot(page, '02-unknown.png');
  await page.locator(sel('header .ghost')).first().click(); // New chat
  await page.waitForTimeout(300);
  result.msBookingAsk = await say(page, 'Could I book a 30-minute call next week?');
  await page.locator(sel('.chips .chip')).first().waitFor({ timeout: 20000 });
  await shot(page, '03-times.png');
  await page.locator(sel('.chips .chip')).first().click();
  await page.waitForTimeout(200);
  await idle(page);
  await say(page, 'Jane Doe, jane@example.org. We want to move our booking app to serverless.');
  if (!(await page.locator(sel('.card.confirm')).count())) await say(page, 'Yes, those details are right.');
  await shot(page, '04-confirm.png');
  await page.locator(sel('.card.confirm .primary')).last().click();
  await page.waitForTimeout(500);
  await idle(page);
  await page.waitForTimeout(400);
  result.booked = await page.locator(sel('.card:not(.confirm)')).count() > 0;
  await shot(page, '05-after-confirm.png');
  await shot(page, '06-page.png', null);
  result.hostFontAfter = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
  await page.locator(sel('textarea')).press('Escape');
  result.closedWithEscape = await page.locator(sel('.panel')).evaluate((p) => p.hidden);

  const phone = await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const mp = await phone.newPage();
  await mp.goto(SITE + '/');
  await mp.locator(sel('.launcher')).tap();
  await mp.waitForTimeout(300);
  result.phonePanel = await mp.locator(sel('.panel')).boundingBox();
  await mp.screenshot({ path: path.join(OUT, '07-phone.png') });

  const dark = await browser.newContext({ viewport: { width: W, height: H }, colorScheme: 'dark', deviceScaleFactor: 2 });
  const dp = await dark.newPage();
  await dp.goto(SITE + '/');
  await dp.locator(sel('.launcher')).click();
  await say(dp, 'Can you write my history homework essay?');
  await shot(dp, '08-dark-offtopic.png');

  const spa = await ctx.newPage();
  const spaUrl = SITE.replace(/\/+$/, '') + (process.env.SPA_PATH || '/spa/');
  await spa.goto(spaUrl);
  if (await spa.locator('a[href="/spa/projects"]').count()) {
    await spa.locator(sel('.launcher')).click();
    await say(spa, 'Do they work with agencies?');
    await spa.click('a[href="/spa/projects"]');
    await spa.waitForTimeout(300);
    result.spa = { url: spa.url(), visitorMessagesKept: await spa.locator(sel('.msg.user')).count() };
  }
  console.log(JSON.stringify(result, null, 1));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
