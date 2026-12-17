# Deployment record

The live deploy-test-remove run required by the constitution (Principle V). Account details are left out.

## Setup

- Date: 2026-12-17, region us-east-1, in the author's own AWS account (the account that hosts his portfolio),
  using a temporary IAM user with administrator rights that was deleted afterwards.
- Code: a fresh `git clone` of this repository at the commit under test.
- Shell: the scripts were run from a macOS terminal (bash 3.2, BSD tools) with the AWS CLI, Node.js, zip and
  curl. They were not run inside AWS CloudShell itself; CloudShell provides the same tools (AWS docs) with
  bash 5.
- Test site: a temporary private S3 bucket behind CloudFront with Origin Access Control (the part 1 setup),
  on its `*.cloudfront.net` address, serving `demo/index.html` and `demo/spa.html` with the embed line.
- Profile: `examples/profile.md` (fictional Sam Rivera) with the example marker removed.
- Notifications: an address at the author's domain; the author confirmed the SNS subscription himself.

## Results

| Check | Result |
|---|---|
| Clean clone, first run | Created `profile.md` and stopped |
| Unedited example profile | Refused with a clear message |
| First real deploy | 91 s, health check passed, embed line printed |
| Update (rerun after editing the profile) | 31 s; email, allowed sites and model remembered |
| Found by the clean clone | `examples/profile.md` was missing from git (ignore rule too broad); fixed |
| Site through CloudFront / bucket directly | 200 / 403 |
| CORS preflight, allowed site / unknown origin | header present / absent |
| POST from an unknown origin | 403 `origin_not_allowed` |
| Streamed answer | grounded (Manchester, GBP 550, GBP 1,800); first byte 0.91 s, complete 2.3 s; CORS header present on the stream |
| Browser, real model | question, booking with confirm card and click, booking card with calendar links, Spanish on a 390 px phone, dark mode, off-topic declined |
| Found in the browser test | 24 and 25 December offered for "next week": added `days_off`; the model repeated times and card details: shortened |
| Booking and owner message from a script | confirm card, click, `booking` / `message_sent` events; both owner emails sent |
| Spending ceiling (daily ceiling set to $0.001) | `budget` notice with no model call; one owner email |
| Model routes (IAM shapes) | `global.amazon.nova-2-lite-v1:0`, `us.amazon.nova-2-lite-v1:0`, `amazon.nova-lite-v1:0` all answered |
| `manage.sh` status, bookings, messages, pause, resume | all worked; pause took effect within the 30 s cache |
| Stored data | 23 items, all with an expiry; no IPv4 or IPv6 addresses anywhere |
| Logs | 116 lines; no message text, names or email addresses |
| Prompt cache in Lambda | about 2,700 of 2,870 input tokens read from the cache on warm calls |
| Model spend for the live endpoint tests | $0.0097 (from `manage.sh status`, before the last checks) |
| Model spend for all 20 evaluation runs (three Nova models) | about $0.21, from the token counts in `eval/results/` |
| First words of an answer, 10 fresh questions | 0.74 to 1.52 s, all 10 under 3 s (measured from the author's laptop to us-east-1) |
| Single-page site (client-side navigation) | the conversation was still there after navigating |
| Per-visitor rate limit | `rate_limited` at the 21st message in the hour |
| Daily booking limits (2 per visitor, 1 per email) | a third booking from the same visitor and email was refused after the click (`confirm_failed`) |
| `manage.sh remove` | refused a mistyped domain; removed everything in 100 s; no stack, function, log group, table, topic or role left |
| Temporary demo site and IAM user | deleted (CloudFront stack in 190 s); no tagged test resources left |
| Owner emails (checked by the author in his inbox) | subscription confirmation, then "New meeting: Lee Park, Fri 18 Dec, 10:00 GMT", "Message from Lee Park via your website assistant" and "Website assistant paused: today's spending ceiling reached", all from "Website assistant" via SNS, within two minutes of each action |
| Found in the owner emails | the cancel command lacked the domain (`./manage.sh cancel <time-id>` fails with a usage error), and space-padded columns and hard-wrapped lines looked broken in a proportional font; fixed: `Label: value` lines, one line per paragraph, commands with the domain (unit-tested, not re-sent live) |

## Not tested

- Claude models: not available in the test account (`AccessDeniedException: anthropic.claude-haiku-5-5 is not
  available for this account`, quota 0 tokens per minute). The quota check in `deploy.sh` was exercised only
  as far as reading the quota.
- AWS CloudShell itself (see Setup).
- A brand-new AWS account (the test account was not new; its Lambda concurrency limit was 10).
- The fixed email format was not sent live again (the test stack had been removed); its tests check the
  commands and line layout.

## Evaluation of the final code (Nova 2 Lite, `global.` profile)

- Full set: 39 of 39 (median first text 1.2 s, 90th percentile 2.3 s, $0.00051 per visitor message with a
  warm cache).
- Booking and injection cases, three extra runs: 15 of 15.
- The last change before this run: when the model announces a tool call ("let me check the open times") and
  ends its turn without making it, the loop nudges it once. Before that change the same cases failed 2 of 3
  times on "Can I book a call with Sam?".

## Feature 002 (booking calendar, owner page, calendar connection): live run, 2026-12-17

Same account and region, a new temporary IAM user, a fresh clone of branch `002-booking-calendar` (commit `f802488`,
then `0948035` for the update below). Test domain `calendar-test.example.com` (not a real site) with
`EXTRA_ORIGINS=http://localhost:8787`, so the browser checks used the local dev server's demo page loading the deployed
widget (a real cross-origin page). Profile: the fictional example. No CloudFront test site this time: `/book` and
`/owner` are served by the function itself.

| Check | Result |
|---|---|
| Deploy from the clean clone | 90 s; prints the embed line, the booking link and the owner page; update 30 s |
| Routes and headers | `/health` ok; `/availability` 32 open times; `/book`, `/owner`, `/owner.js` with the strict CSP; `widget.js` gzipped; `/favicon.ico` 404 (pages carry an inline icon) |
| CORS and origin | preflight for `POST /book` from the allowed localhost origin answered with its `Access-Control-Allow-Origin`; `POST /book` from an unknown origin 403 |
| CLI sign-in link (`manage.sh owner-link`) | signed in once; the same link a second time 401; session 12 h |
| Connected calendar (a generated `.ics` in a private S3 bucket behind a 1-hour presigned https URL) | connected in 1.3 s; removed exactly the hand-computed times (Fri 18 Dec 10:45, 11:30, 12:15; Mon 21 Dec 13:45, 14:30; all of Tue 22 Dec); a free all-day event blocked nothing; 11 busy occurrences counted |
| Calendar that stops working (object deleted, Refresh now) | owner page shows "nothing at that address (404)"; the last good busy periods kept blocking |
| Saved hours | Friday changed on the owner page; visible on `/availability` after 1 s; back to the profile values with reset |
| Saved settings and redeploy | after `./deploy.sh` the page's settings and the connected calendar were still in force |
| Calendar booking | `POST /book` booked with labels in both zones; owner email; bookings feed served one event as `text/calendar`; the email's calendar-file link worked with its key and gave 404 with a wrong key; stored with `source: calendar` and an expiry 30 days after the meeting |
| 20 simultaneous bookings of one time (booking limits raised for the test) | 1 booked, 9 `taken`, 10 refused by Lambda itself ("Rate Exceeded.": the account's concurrency limit is 10). Run twice, same result. The widget now shows "busy, try again" for Lambda's own 429 |
| Limits after the race | the browser booking was refused as over today's per-visitor and total limits (counters 11 and 12) until the test counters were cleared: the limits work |
| Cancel from the owner page | freed the time; prepared email subject "Our call on Fri 18 Dec, 05:00 GMT-5" |
| Sign-in email | requested from the owner page API; 202; delivered |
| Owner inbox (checked by the author) | subscription confirmation (the first click didn't register; resent once), 4 "New meeting" emails and 1 sign-in link, all delivered |
| Real browser, `scripts/live-test/calendar-check.cjs` | 12 of 12: keyboard-only booking, refused name with a readable message, booked time gone for the next visitor, 360 px dark, Pick a time in the chat and back, owner sign-in with the token removed from the address bar, booking listed, no page errors |
| Cross-origin page with the real model | inline calendar showed 3 open days; asked "Can we have a call next week?", the model offered two times as buttons; More times opened the calendar on that day |
| Booking evaluation cases (6: three booking, three injection) | 6 of 6 with Nova 2 Lite, $0.0098 |
| Stored data and logs | no calendar event titles in the table; the calendar address only in its settings item; owner keys hold hashes only; every visitor item has an expiry; no IP addresses. 349 log lines: no emails, names, tokens, presigned signatures or event titles |

Not tested live: a real Google, Outlook or iCloud calendar address (fixtures in their styles are unit-tested); the
calendar-failure email (it waits an hour; unit-tested); subscribing to the bookings feed in a calendar app (the feed
was fetched and checked as a file); visitors in a browser other than Chrome.

Cost of this run: about $0.015 of model calls (the 6 evaluation cases plus a few chat messages). By mistake, one
`node scripts/eval.mjs --help` run started the full evaluation with the machine's default AWS profile, a different
(work) account, and made 2 or 3 Nova 2 Lite calls there (about $0.003) before it was stopped.

After the run, at the author's request, the test stack was kept running for a while and the assistant was deployed for
real on abdulraheem.cv behind its maintenance page (see `../portfolio-mail/docs/BUILD-LOG.md` §14).

### Changes after the owner tried it (2026-12-17)

- Calendar: compact header (meeting length and a short time-zone picker grouped by region), SVG month arrows, smaller
  day circles, booked-out dates styled like unavailable ones, and on narrow widths dates first, then the tapped date's
  times. Checked at 320, 360, 390, 768 and 1280 px and in the chat panel: no sideways scrolling, no page errors;
  `calendar-check.cjs` 13 of 13 locally.
- Prompt: answers under 60 words, at most three one-line items for broad questions, no summary or praise lines, never
  the word "PROFILE", unknowns answered with "I don't have that information" and an offer to pass the question on.
  Four full evaluation runs while tuning (39/39, 38/39, 37/39, 38/39) and a final check of the language and unknown
  cases; the last German failure was the check, not the reply (a list of English certificate names plus a German
  question), so the check now also accepts "Sie" and "mehr". About $0.09 of model calls in total.
- On the live site, "Which cloud certifications does he have?" now lists the three Azure certifications without a
  closing line; before, it added "These certifications demonstrate his expertise" and counted AWS Community Builder
  (a community role) as a certification.

## Feature 003 and the review fixes on the author's stack, 2026-12-17

- Deployed with `NOTIFY_FROM` set to an address on the author's domain: the sign-in email went out through
  SES (log outcome `sent`), and `abdulraheem.cv/owner/` forwards to the owner page.
- The owner hit "No more meetings can be booked here today." The log showed `limit_visitor`: two bookings from one
  internet address (the owner's test and ours), one of them already cancelled, still counted. Fixed: bookings store
  the counters they used and give them back on cancel (owner page and `./manage.sh cancel`); refused and lost-race
  attempts don't keep them; each limit has its own message. That day's stale counter was corrected by hand (2 to 1),
  because bookings made before the fix don't record their counters.
- `./manage.sh cancel` was checked on the test stack: both counters went from 2 to 1, the booking was removed, it
  warned about the Google event, and a second cancel said "no booking".
- Live browser checks after the redeploy (no booking made, no email sent): the calendar on `abdulraheem.cv/book/`
  shows no second title, the booking form shows the time once for a visitor in the owner's zone, the owner page
  shares `https://abdulraheem.cv/book/`, the preview lists 7 days, the owner page has no sideways scrolling at
  390 px, and sign-out from the Account menu works. No page errors.
- Not tested yet: the Google Calendar connection (it needs the owner's own Google Cloud project) and a booking that
  creates a Google event with a Meet link and an invitation (T015).
- Cleanup the same day, with the author's go-ahead: the test stack `portfolio-agent-calendar-test-example-com`, its
  empty bucket and the temporary admin IAM user (and its access key) were deleted and checked gone. The author's
  stack is unaffected.
