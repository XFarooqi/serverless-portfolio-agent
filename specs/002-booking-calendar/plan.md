# Implementation Plan: Booking calendar, owner page and calendar connection

**Branch**: `002-booking-calendar` | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/002-booking-calendar/spec.md`

## Summary

Feature 001 lets visitors book a meeting only by chatting, and the owner changes hours only by editing
`profile.md` and redeploying. This feature adds three things to the same deployment, with no new AWS service
and no runtime library:

1. **A booking calendar for visitors.** The existing `widget.js` gains a calendar view (month grid, day's
   times in the visitor's zone, details form, confirmation with add-to-calendar). It mounts inline in any
   element marked `data-portfolio-calendar`, as a full page at `<function URL>/book` (the shareable link), and
   inside the chat panel ("Pick a time", "More times"). Two new public routes serve it: `GET /availability`
   (open times, cached 30 s) and `POST /book` (re-checks the time, applies the chat's limits plus a daily cap,
   writes the booking with the same conditional put). No model call.
2. **An owner page** at `<function URL>/owner`, served by the function. Sign-in is a one-time link published to
   the existing SNS topic (the owner's email), valid 15 minutes, used by pressing a button on the page; it
   becomes a 12-hour session token held in the tab. Signed in, the owner edits weekly hours (several ranges per
   day), days off, meeting rules and bookings on/off, previews the next 7 days, cancels bookings, pauses the
   assistant and sees spend. Saved settings live in DynamoDB and override `profile.md`; a 30-second cache makes
   changes visible within a minute. `./manage.sh owner-link` prints a sign-in link without email.
3. **Calendar connection both ways.** Up to 3 private iCal addresses are fetched over HTTPS (private networks
   refused, 5 MB cap, 8 s timeout), parsed by our own reader (recurrence rules, exceptions, time zones including
   Windows names), reduced to busy periods, cached in DynamoDB and refreshed when older than 10 minutes. Titles
   and other details are discarded during parsing. Busy periods block open times like bookings do. Outbound,
   a private subscription feed `/feed/<secret>.ics` lists bookings, and each owner email links to a calendar
   file for that booking.

Details and sources: [research.md](./research.md). Data: [data-model.md](./data-model.md). Interfaces:
[contracts/](./contracts/). Validation: [quickstart.md](./quickstart.md).

## Technical Context

**Language/Version**: JavaScript (ES modules), Lambda `nodejs24.x` arm64, as in feature 001. Bash 3.2-compatible
scripts. Python 3 standard library for the one-off generator of the Windows time-zone table.

**Primary Dependencies**: None at runtime beyond Node.js built-ins (`node:https`, `node:dns`, `node:net`,
`node:crypto`, `node:zlib`) and the AWS SDK v3 already used (DynamoDB, SNS, Bedrock Runtime). The Windows to
IANA time-zone table is generated data from Unicode CLDR (`windowsZones.xml`), committed with its license notice.

**Storage**: The same DynamoDB table. New items: availability settings, connected calendars and their busy
periods, sign-in links, sessions, feed secret, a daily booking counter (see [data-model.md](./data-model.md)).

**Testing**: `node --test` unit tests for the slot engine with ranges and busy periods (DST included), the iCal
reader against fixture files in Google, Outlook and Apple style, the fetch guard, sign-in and sessions, every
owner route without a valid session, the booking route under 20 concurrent attempts, the feed, and widget
calendar rendering with the existing DOM shim. Real-browser checks with Playwright and Chrome for Testing
(keyboard booking, 360 px layout, screenshots). Booking-related evaluation cases re-run against the real model.
Live deploy-test-remove in the portfolio account.

**Target Platform**: AWS Lambda in `us-east-1`; evergreen browsers, desktop and mobile.

**Project Type**: Serverless web service + embeddable widget + owner web page + deployment template.

**Performance Goals**: `GET /availability` under 300 ms warm without a calendar refresh, under 6 s worst case
with one; the calendar shows days within 1 s on a warm function; `widget.js` under 15 KB gzipped (served
compressed when the browser accepts it).

**Constraints**: zero runtime dependencies; no new AWS resources; no email to visitors; owner settings must
survive redeploys; the part 3 post must stay accurate (profile settings keep working, chat flow unchanged).

**Scale/Scope**: one owner; a few hundred calendar views and a few dozen bookings a month; up to 3 connected
calendars of up to 5 MB each.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Check | Result |
|---|---|---|
| I. Cents a month, hard ceiling | No model calls on any new path. New per-request costs are Lambda time and a few DynamoDB reads/writes: availability responses are cached 30 s in memory; bookings are capped per visitor, per email and per day (new total cap, default 10); sign-in emails capped at 3/hour, 10/day; calendar fetches at most one per calendar per 10 minutes. No always-on resource, no Secrets Manager (calendar addresses stay in the table, encrypted at rest by DynamoDB). Cost estimate from the price list figures checked 2026-12-17 (R12). | PASS |
| II. Untrusted visitors, least privilege | IAM role unchanged (same table, topic, model, log group). Visitors reach only `/availability` (public open times, no names) and `/book` (validated, re-checked, limited, honeypot). Owner routes need a session; tokens are random 256-bit, stored only as SHA-256 hashes, single-use links via conditional delete. No cookies (no CSRF). Strict CSP on the function's own pages. Calendar fetches refuse private, loopback and link-local addresses at connect time (DNS rebinding safe), cap size and time. No visitor-typed text is emailed to anyone; sign-in emails go to the owner's topic. Calendar titles never stored or logged. | PASS |
| III. Grounded answers, real actions only | Calendar bookings come from the server's result, never generated text. Open times still computed only in code (`slots.mjs`), now including ranges and busy periods; the model's tools and prompt are unchanged, so it still only copies time IDs. | PASS |
| IV. One line, one command | Embedding stays one `<script>` tag; the inline calendar is an optional marked element, the shareable page needs no hosting. Deploy stays `./deploy.sh example.com` (packages two more files). Removal unchanged (all new data is in the same table); the docs add "remove the bookings subscription from your calendar app". No new service. The CLDR table is data in the repo, not a package. | PASS |
| V. Tested end to end | Unit tests for every new module (above), concurrency test, real-browser checks, booking eval subset, live run recorded in `docs/deployment-record.md`. Anything not run live (for example a real Outlook calendar) is listed as untested. | PASS |
| VI. Teach two readers, honestly | No post in this feature. README and a new `docs/calendar.md` teach the owner steps; provider steps carry source links (R4). `../blogs/` untouched. If a part 4 post follows, it uses the blog-writer skill. | PASS |

Post-design re-check (after Phase 1): still PASS. The design added no resource or dependency; the one thing
to watch is widget size, handled by serving it gzipped (R11).

## Project Structure

### Documentation (this feature)

```text
specs/002-booking-calendar/
├── plan.md              # this file
├── research.md          # Phase 0: decisions with sources
├── data-model.md        # Phase 1: new items and changes to bookings
├── quickstart.md        # Phase 1: how to validate the feature end to end
├── contracts/
│   ├── http-api.md      # visitor routes: /availability, /book, /book page, /booking/*.ics, /feed/*.ics
│   ├── owner-api.md     # /owner page and /owner/api/* routes, sign-in flow
│   ├── embed.md         # calendar mounts and data- attributes
│   └── ical-support.md  # what the iCal reader understands and how it decides busy
├── checklists/requirements.md
└── tasks.md             # Phase 2 (/speckit-tasks)
```

### Source Code (repository root)

```text
src/
├── index.mjs            # routes: adds /availability, /book, /book, /owner, /owner.js, /owner/api/*, /feed, /booking
├── slots.mjs            # weekly ranges per weekday, busy periods (changed)
├── availability.mjs     # NEW: effective settings = profile defaults + saved owner settings; validation; cache
├── calendar-api.mjs     # NEW: public calendar routes and the booking writer shared with chat
├── owner.mjs            # NEW: sign-in links, sessions, owner API actions
├── ical.mjs             # NEW: iCal reader -> busy periods (recurrence, exceptions, time zones)
├── windows-zones.mjs    # NEW: generated CLDR Windows -> IANA table (Unicode license notice)
├── fetch-calendar.mjs   # NEW: guarded HTTPS fetch (no private networks, size and time caps)
├── busy.mjs             # NEW: connected calendars: refresh, cache, failure notice
├── ics.mjs              # adds a multi-event feed builder
├── notify.mjs           # sign-in email, calendar-failure email, booking email links
├── tools.mjs            # chat tools read effective settings and busy periods; booking writer shared
├── profile.mjs, prompt.mjs, store.mjs (adds take()), limits.mjs (adds total and sign-in limits), config.mjs
pages/
├── book.html            # NEW: shareable full-page calendar (loads /widget.js)
├── owner.html           # NEW: owner page shell
└── owner.js             # NEW: owner page script (dependency-free, text nodes only)
widget/widget.js         # calendar view, inline mounts, panel buttons
scripts/
├── gen-windows-zones.py # NEW: regenerates src/windows-zones.mjs from CLDR
├── dev-server.mjs       # serves the new pages; prints sign-in links (emails go to the console)
└── live-test/           # drive.mjs and browser-check.cjs gain calendar and owner checks
test/
├── fixtures/ical/*.ics  # NEW: Google-, Outlook- and Apple-style samples
├── ical.test.mjs, owner.test.mjs, calendar-api.test.mjs, fetch-calendar.test.mjs, availability.test.mjs  # NEW
└── slots.test.mjs, widget-render.test.mjs (extended)
docs/calendar.md         # NEW: owner guide (owner page, connecting Google/Outlook/Apple, subscribing)
deploy.sh, manage.sh     # package pages/; new `owner-link` command
template.yaml            # unchanged: no new resources or permissions (limits are code defaults, as in feature 001)
```

**Structure Decision**: Keep the single function and single table of feature 001. New behaviour goes into new
modules named for what they do, so `index.mjs` stays a router. The owner page is two static files served by the
function, so owners host nothing new.

## Complexity Tracking

| Addition | Why needed | Simpler alternative rejected because |
|---|---|---|
| Own iCal reader with recurrence rules | The owner chose "both ways"; recurring meetings are the common case in real calendars | A library (ical.js) breaks the zero-dependency rule; reading only non-recurring events would miss weekly stand-ups and cause clashes; provider APIs with OAuth need a cloud project and stored refresh tokens |
| Owner sign-in (links + sessions) | The owner chose an owner page usable from a phone | A shared password needs storage, reset and brute-force handling; Cognito adds a service and hosted UI for one user; CLI-only sign-in doesn't work from a phone |
| Generated Windows time-zone table (142 rows) | Outlook writes Windows zone names (for example `Pakistan Standard Time`) that `Intl` doesn't accept | Parsing only VTIMEZONE blocks works but can't know future rule changes; the table plus the block as fallback covers both |
