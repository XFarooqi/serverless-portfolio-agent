# serverless-portfolio-agent: notes for Claude

An AI assistant for static websites on Amazon Bedrock: answers visitors from the owner's `profile.md`, books
meetings and passes messages, embedded with one `<script>` line. Part 3 of the author's portfolio-on-AWS blog
series; the post is in `../blogs/03-portfolio-agent-on-aws/` (see `../blogs/CLAUDE.md`).

Feature 002 (branch `002-booking-calendar`, spec in `specs/002-booking-calendar/`) adds a booking calendar
without the model (`/book`, inline `[data-portfolio-calendar]`, Pick a time in the chat), a private owner page
(`/owner`, one-time emailed sign-in links), and the owner's own calendar both ways (private iCal addresses block
times through our own reader; a bookings feed and per-booking calendar files go out). Owner guide: `docs/calendar.md`.

## Status (2026-12-17)

- Built and tested end to end; local git only (author Abdul Raheem). **Not pushed to GitHub yet.** The post's
  Step 1 clones `github.com/XFarooqi/serverless-portfolio-agent`, so it must be pushed (with the author's
  explicit go-ahead) before the post is published.
- Live test results: `docs/deployment-record.md`. Procedure to repeat it: `docs/live-test.md`.
- Final evaluation (default model Nova 2 Lite, `global.` profile): 39/39; costs in `docs/cost.md`.
- Feature 002: built, unit-tested (112) and live-tested (record in `docs/deployment-record.md`). The test stack,
  its test bucket and the temporary IAM user were removed on 2026-12-17 (author's go-ahead). Still to do: the
  Google Calendar live test (feature 003 T015, needs the author's Google Cloud project), then merge
  `002-booking-calendar`, `003-google-calendar-invites` and `003-review-fixes` to `main`, tag and push (T037, T038)
  once the author has created the empty GitHub repository and says go.
- **Live for the author since 2026-12-17:** stack `portfolio-agent-abdulraheem-cv` with his own `profile.md` (root of
  this repo, gitignored), embedded on the author's site and its booking page, behind the maintenance page
  (`../portfolio-mail` preview mode, BUILD-LOG §14). Redeploy with `./deploy.sh abdulraheem.cv` using the
  portfolio account's credentials, never the default profile. The author asked to push both features to a public
  `XFarooqi/serverless-portfolio-agent` once the calendar passes, with tags `v1.0.0` (6e51229, what the part 3
  post describes) and `v1.1.0`; the author creates the empty repository first.

## Commands

```bash
npm test                                  # unit tests (node --test), no AWS
node scripts/dev-server.mjs --mock        # demo page + widget on http://localhost:8787, no AWS
node scripts/dev-server.mjs --mock --calendar-fixtures   # /owner can connect https://fixtures.test/google.ics
PLAYWRIGHT=<playwright module dir> CHROME=<chrome binary> DEV_LOG=<dev server log> \
  node scripts/live-test/calendar-check.cjs http://localhost:8787 /tmp/shots   # calendar + owner page in a browser
node scripts/check-profile.mjs --strict profile.md
npm install --no-save @aws-sdk/client-bedrock-runtime   # only for the two commands below
AWS_PROFILE=<p> node scripts/eval.mjs --model global.amazon.nova-2-lite-v1:0 [--only id,id]
AWS_PROFILE=<p> node scripts/dev-server.mjs              # real model, local page
python3 -m venv .venv-lint && .venv-lint/bin/pip install -q cfn-lint && .venv-lint/bin/cfn-lint template.yaml
```

## Rules that keep it safe (don't weaken them)

- The model only **proposes** bookings and messages (`book_meeting`, `message_owner` emit a confirm card).
  The action runs only in `confirmPending()` on a request carrying the card's ID, with no model call. Prompt-only
  confirmation failed on every Nova model in testing (`specs/.../research.md` R17).
- Spending is reserved against the daily/monthly ceilings **before** each model call and settled after
  (`limits.mjs` Budget). Keep checks that cost nothing (origin, limits, pause) ahead of any model call.
- The widget renders model text as DOM text nodes only; links only http(s). Config injected into `widget.js`
  must stay `<`-escaped. Tests cover both.
- No message text, names or emails in logs; IPs only as daily-salted hashes; every item holding visitor data
  has `expiresAt` (the owner's own settings items, `CONFIG/*` and `BUSY/*`, don't expire).
- Never send email to an address a visitor typed. Notifications go to the owner via SNS only.
- CORS lives only in the function URL config; the function also rejects unknown `Origin` itself.
- Zero runtime dependencies (Node built-ins + the AWS SDK in the Lambda runtime). No build step.
- Chat bookings and calendar bookings go through one path (`createBookingDesk` in `calendar-api.mjs`): fresh
  open-time check, per-visitor/per-email/daily-total limits, conditional put. Don't add a second booking path.
- Owner sign-in: tokens are 32 random bytes; store only SHA-256 hashes; links are used with `store.take()`
  (conditional delete); every owner action needs a session and the function URL's own `Origin`. The link
  request answers 202 whatever happens. Never log tokens, sessions or calendar addresses.
- Connected calendars: only start/end/busy leave `ical.mjs`; titles etc. are never stored or logged.
  `fetch-calendar.mjs` must keep refusing private/loopback addresses at connection time (Lambda's runtime API
  is on loopback) and keep the https/default-port, redirect, 8 s and 5 MB rules.
- Pages served by the function (`/book`, `/owner`) keep `PAGE_HEADERS` (CSP `script-src 'self'`); the owner
  page builds DOM with text nodes only, like the widget.

## When changing things

- Prompt, tool or model changes: run the eval (a few cents) and read failing transcripts in `eval/results/`
  before judging; several "failures" turned out to be over-strict regexes, others were real.
- The eval clock is fixed at 2027-02-03 (an ordinary week). If you change `days_off` in `examples/profile.md`,
  keep the eval week clear of it.
- Infra or script changes: `cfn-lint`, `bash -n deploy.sh manage.sh` (must work in macOS bash 3.2 and
  CloudShell bash 5), then the live test from a clean clone.
- New features: use the spec-kit skills (`/speckit-specify` ... `/speckit-implement`); constitution in
  `.specify/memory/constitution.md`, feature 001 in `specs/001-portfolio-agent/`.

## Things learned the hard way

- Public function URLs need two permissions since Oct 2025 (`InvokeFunctionUrl` + `InvokeFunction` with
  `InvokedViaFunctionUrl`); CloudFormation adds neither.
- `global.` inference profiles need three IAM statements including the region-less foundation-model ARN.
- Nova writes `<thinking>`/`<response>` tags (filtered in `agent.mjs`) and sometimes announces a tool call
  without making it (one nudge in the loop fixes it).
- Bedrock `inputTokens` excludes cached tokens. Nova cache writes are free.
- Owner emails are read in proportional fonts: `Label: value` lines, one line per paragraph, commands with the
  domain so they paste as is.
- `.gitignore` must anchor `/profile.md`, or `examples/profile.md` is ignored too.
- In the widget's shadow root, element selectors apply to every view: the chat's `form {}` style leaked into the
  booking form until it was scoped to `.chatform`. `[hidden]` loses to `display:flex` unless forced.
- A sign-in link pasted into a tab that already shows `/owner` only changes the fragment: handle `hashchange`.
- Browsers request `/favicon.ico` from `/book` and `/owner`; the pages carry `<link rel="icon" href="data:,">`
  so that doesn't invoke the function.
- en-GB dates format as "Thu 4 Feb", en-US as "Thu, Feb 4": write test expectations from real output.
- The iCal fixture expectations in `test/ical.test.mjs` were worked out by hand from the files; keep it that way
  (don't paste the reader's own output into expectations).
- Answer style with Nova 2 Lite (owner review, 2026-12-17): "keep it short" alone gave long lists ending in praise
  ("These certifications demonstrate his expertise") and replies that named the "PROFILE". What worked: a 60-word
  limit, at most three one-line items for broad questions, quoted examples of the closers to avoid, an allowed last
  line (a one-line offer of more detail, in the visitor's language: an English example made German replies end in
  English), and "unknowns come first" so it still offers to pass the question on. Eval 39/39 after that.
- Feature 003 (branch `003-google-calendar-invites`): Google OAuth with the owner's own Cloud project; tokens and the
  client secret only in `CONFIG/GOOGLE`; the booking is committed before Google is called; invitations carry no
  visitor-written text (constitution 1.1.0). Owner emails via SES when `NOTIFY_FROM` is set (IAM: only from that
  address, only to the owner; the identity's default configuration set needs `configuration-set/*`). AWS keeps an
  unconfirmed SNS subscription listed for days after CloudFormation removes it, so deploy.sh only reminds without SES.
- Booking limits (review 2026-12-17): each booking stores the counter keys it used (`counters`); the owner page's
  cancel and `./manage.sh cancel` give them back, and refused or lost-race attempts never keep them. Before that, a
  cancelled test booking used up the author's per-visitor limit (2 a day per internet address) and the widget only
  said "No more meetings can be booked here today."
- Owner page (review 2026-12-17): header plus four tabs (Overview, Availability, Calendar, Assistant) instead of one
  3,700 px column. `replaceChildren()` turns `null` into the text "null" (the `el()` helper skips it; filter
  first). The dev server reads `pages/` once at start: restart it after editing them.
- Meeting links: `meeting_link: jitsi` makes a new `meet.jit.si/<Owner>-<random>` room per booking (no API; the
  host signs in on meet.jit.si to start it since Aug 2023, guests need no account). The link is stored on the booking
  item; old bookings without it fall back to the profile's fixed link. The test stack's dummy
  `meet.example.com` link came from the old example profile.
- Calendar UI on narrow widths (chat panel, phones): dates first, then the tapped date's times in their place, with
  a back arrow. Side by side only from 560 px of calendar width (ResizeObserver switches).

## AWS accounts and git

- Deploy and test only with the portfolio account's own AWS profile, never the machine's default profile.
  For tests, create a temporary IAM user and
  delete it after (`docs/live-test.md`). Ask the author before any AWS action that costs money or sends email.
- In the portfolio account, Claude models on Bedrock return `AccessDeniedException ... not available for this
  account` (quota 0); Lambda account concurrency is 10.
- Commits are local, authored `Abdul Raheem <58102434+XFarooqi@users.noreply.github.com>`, no AI co-author
  lines. Never push, create a remote repo, or open PRs without the author's explicit permission at that time.
