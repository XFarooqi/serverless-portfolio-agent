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
