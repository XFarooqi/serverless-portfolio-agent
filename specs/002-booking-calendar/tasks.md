---

description: "Tasks for the booking calendar, owner page and calendar connection"
---

# Tasks: Booking calendar, owner page and calendar connection

**Input**: Design documents from `specs/002-booking-calendar/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Tests**: Required by the constitution (Principle V). Unit tests with `node --test`; real-browser checks with
Playwright; booking evaluation cases against the real model; live run recorded in `docs/deployment-record.md`.

**Organization**: by user story (spec.md): US1 visitor calendar (P1), US2 owner page (P1), US3 owner's calendar
blocks times (P2), US4 bookings reach the owner's calendar and owner page (P2), US5 chat and calendar together (P3).

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Setup

- [x] T001 Create `pages/`, `test/fixtures/ical/` and the feature branch layout from plan.md; add `pages/` to the deploy package list in deploy.sh
- [x] T002 [P] Generator for the CLDR Windows to IANA table (research.md R7) and the generated module with the Unicode License V3 notice in scripts/gen-windows-zones.py and src/windows-zones.mjs

---

## Phase 2: Foundational (blocking prerequisites)

- [x] T003 [P] Store: `take(pk, sk)` (conditional delete returning the old item, live items only) for DynamoDB and memory, plus tests, in src/store.mjs and test/foundation.test.mjs
- [x] T004 [P] Limits: daily total bookings counter (`BOOKTOTAL`), sign-in email counters (`OWNERLINK` 3/hour, 10/day), config entry `LIMIT_BOOKINGS_PER_DAY_TOTAL` (default 10, a code default like the other limits) in src/limits.mjs and src/config.mjs
- [x] T005 Slot engine: `weekly` ranges per weekday and `busy` periods (research.md R10); profile `days`+`hours` converted to ranges; existing tests unchanged plus new tests for several ranges, busy periods with buffer, DST weeks in Europe and the US, `maxPerDay` counting bookings only, in src/slots.mjs and test/slots.test.mjs
- [x] T006 Effective settings: profile defaults converted to the settings shape, `CONFIG/AVAILABILITY` override with 30 s cache, validation of owner settings per data-model.md (ranges merged, bounds, daysOff entries), reset; tests in src/availability.mjs and test/availability.test.mjs
- [x] T007 Shared booking writer used by chat and calendar: re-check open time, limits (visitor, email, total), conditional put with `source` and `calKey`, owner email, booking card; chat tools switched to effective settings and busy periods; static prompt built for bookings on and off, in src/calendar-api.mjs, src/tools.mjs and src/index.mjs

**Checkpoint**: `npm test` passes; a profile-only setup offers exactly the same times as before.

---

## Phase 3: User Story 1 - visitor picks a time on a calendar and books it (P1) MVP

**Goal**: `/availability`, `/book` (POST), the `/book` page, and the calendar view in `widget.js`.

**Independent Test**: spec.md User Story 1.

- [x] T008 [P] [US1] Contract tests for `GET /availability` and `POST /book` (shape, origin rules, honeypot and elapsed time, validation errors, bookings off, taken, every limit, 20 concurrent attempts produce one booking) in test/calendar-api.test.mjs
- [x] T009 [US1] Routes `GET /availability`, `POST /book`, `GET /book` with security headers, gzip for `/widget.js` (contracts/http-api.md) in src/calendar-api.mjs and src/index.mjs
- [x] T010 [P] [US1] Shareable page in pages/book.html
- [x] T011 [US1] Calendar view in the widget: month grid with roving tab index, day's times in the visitor's zone with a zone select, details form with hidden field and timer, confirmation card reuse, errors (taken refreshes the day, limits, off), inline mounts for `[data-portfolio-calendar]`, `data-chat="off"` (contracts/embed.md) in widget/widget.js
- [x] T012 [P] [US1] Widget tests: calendar renders hostile names and topics as text, days without times are disabled, keyboard movement across months, in test/widget-render.test.mjs
- [x] T013 [US1] Dev server serves `/book` and the inline calendar on the demo page in scripts/dev-server.mjs and demo/index.html

**Checkpoint**: a visitor can book from `/book` and from an inline calendar locally; the owner email prints.

---

## Phase 4: User Story 2 - owner changes hours from a phone (P1)

**Goal**: `/owner`, sign-in links, sessions, settings editor with preview, days off, pause and spend.

**Independent Test**: spec.md User Story 2.

- [x] T014 [P] [US2] Tests for sign-in and sessions (link emailed only to the topic, same response when limited, expiry, single use under two concurrent uses, tampered token, session expiry, sign out, sign out everywhere) and for every owner route without a session, in test/owner.test.mjs
- [x] T015 [US2] Sign-in links, sessions and the owner API actions `link`, `session`, `state`, `preview`, `settings`, `reset`, `pause`, `signout` (contracts/owner-api.md), sign-in email text in src/owner.mjs, src/notify.mjs and src/index.mjs
- [x] T016 [US2] Owner page: sign-in screen, weekly hours editor (ranges per day, add/remove, copy to weekdays), meeting rules, bookings on/off, days-off month view, 7-day preview, outside-hours warnings, assistant pause and spend, sign out, all text nodes, 360 px layout, in pages/owner.html and pages/owner.js
- [x] T017 [P] [US2] `./manage.sh owner-link example.com` (bash 3.2, openssl for the token and hash) in manage.sh
- [x] T018 [US2] Dev server serves `/owner` and `/owner.js` and prints sign-in emails in scripts/dev-server.mjs

**Checkpoint**: sign in locally from the printed link, change hours, see the change on `/book` within 30 s.

---

## Phase 5: User Story 3 - the owner's other meetings block times (P2)

**Goal**: connect up to 3 iCal addresses; busy periods block open times.

**Independent Test**: spec.md User Story 3 with the fixture calendars.

- [x] T019 [P] [US3] Fixture calendars in Google, Outlook and Apple style (research.md R6 corpus) and expected busy periods in test/fixtures/ical/
- [x] T020 [P] [US3] iCal reader tests against the fixtures, plus unit tests for unfolding, durations, free/busy rules, RRULE parts, EXDATE/RDATE/RECURRENCE-ID, Windows and VTIMEZONE zones, limits, in test/ical.test.mjs
- [x] T021 [US3] iCal reader per contracts/ical-support.md in src/ical.mjs
- [x] T022 [P] [US3] Fetch guard tests (address classifier for IPv4/IPv6 ranges and mapped forms, webcal rewrite, non-https refused, redirect limit, size cap, timeout, non-calendar body) with a local test server, in test/fetch-calendar.test.mjs
- [x] T023 [US3] Guarded fetch (research.md R8) in src/fetch-calendar.mjs
- [x] T024 [US3] Busy-period cache with 10-minute refresh, lease, visitor wait cap, last-good fallback, daily failure email; owner actions `calendar/add`, `calendar/refresh`, `calendar/remove`; open-time computations use busy periods, in src/busy.mjs, src/owner.mjs, src/calendar-api.mjs and src/tools.mjs
- [x] T025 [US3] Owner page section "Your calendars" (connect with test result, masked address, status, refresh, remove) in pages/owner.js
- [x] T026 [US3] Dev server `--calendar-fixtures` serving fixture files through a fetch stub in scripts/dev-server.mjs

**Checkpoint**: connecting a fixture calendar hides exactly its busy periods on `/book`.

---

## Phase 6: User Story 4 - bookings reach the owner's calendar and owner page (P2)

**Goal**: bookings feed, per-booking calendar file, links in the owner email, bookings list with cancel.

**Independent Test**: spec.md User Story 4.

- [x] T027 [P] [US4] Tests: feed contents and secret check, replacement stops the old link, `/booking.ics` key check, owner email contains both links, cancel frees the time and returns a mailto, in test/calendar-api.test.mjs and test/owner.test.mjs
- [x] T028 [US4] Multi-event feed builder in src/ics.mjs; routes `/feed/<token>.ics` and `/booking.ics` in src/calendar-api.mjs; owner actions `feed/replace` and `cancel` in src/owner.mjs; booking email links in src/notify.mjs
- [x] T029 [US4] Owner page sections "Bookings" (list, outside-hours marks, cancel with prepared email) and "Bookings in your calendar app" (copy, replace, how to subscribe) in pages/owner.js

**Checkpoint**: a local booking appears in the feed; cancelling it removes it from the feed and frees the time.

---

## Phase 7: User Story 5 - the chat and the calendar work together (P3)

- [x] T030 [US5] "Pick a time" in the chat panel and "More times" under time buttons, opening the calendar view with Back, in widget/widget.js
- [x] T031 [P] [US5] Widget test: panel switches to the calendar and back without losing the conversation (done as a real-browser check in scripts/live-test/calendar-check.cjs; the DOM shim can't run the panel)

---

## Phase 8: Polish, verification and release

- [x] T032 [P] Owner guide: owner page and sign-in, connecting Google/Outlook/Apple calendars (research.md R4), subscribing to bookings (R5), privacy, removal note, in docs/calendar.md
- [x] T033 [P] README (calendar section, shareable link, owner page, cost line), docs/architecture.md, docs/cost.md, contracts in feature 001 left as history, CLAUDE.md status and rules
- [x] T034 Real-browser checks (keyboard booking, 360 px `/book` and `/owner`, hostile text) and screenshots in scripts/live-test/browser-check.cjs and docs/screenshots/
- [x] T035 `cfn-lint`, `bash -n deploy.sh manage.sh`, `npm test`, clean-clone check
- [x] T036 Live run in the portfolio account per quickstart.md (deploy, book, owner email links, sign-in email, settings change, connected test calendar, feed, 20 concurrent bookings, booking eval cases, remove, verify) recorded in docs/deployment-record.md and scripts/live-test/drive.mjs
- [ ] T037 Merge `002-booking-calendar` into `main`; tag `v1.0.0` at 6e51229 and `v1.1.0` at the merge; check authors and messages for AI attribution
- [ ] T038 After the owner creates the empty GitHub repository: add `origin`, push `main` and both tags (research.md R16)

## Dependencies

- Phase 2 blocks everything. US1 and US2 can proceed in parallel after Phase 2. US3 needs US2's owner API
  (T015) for its owner actions but its reader and fetch (T019 to T023) can start any time. US4 needs T007 and T015.
  US5 needs T011. T036 needs all stories. T038 needs T037 and the owner's go-ahead (repository created).

## Implementation notes (2026-12-17)

- Tests: 112 unit tests pass (`npm test`), including the clean clone. Real-browser check
  `scripts/live-test/calendar-check.cjs` passes 12 of 12 against the local dev server (keyboard booking, 360 px,
  dark mode, chat panel, owner sign-in).
- Changed from the plan: the owner session is kept in `localStorage` (contracts/owner-api.md note); the owner's
  calendar file is `/booking.ics?t=…&k=…` (contracts/http-api.md note); `template.yaml` needed no change at all.
- Found in browser checks and fixed: a sign-in link pasted into a tab already showing the owner page changed only
  the URL fragment (now handled with `hashchange`); the chat's `form` style leaked into the booking form; the
  calendar header overflowed by 8 px at 360 px; `/favicon.ico` requests hit the function (pages now carry an
  empty icon); dark-mode accent text was below 4.5:1 contrast (lighter accent text in dark mode).
- Real-network checks of the fetch guard: a public name that resolves to 127.0.0.1 is refused at connection
  time; Google's public US holidays calendar (317 events, all `TRANSP:TRANSPARENT`) parses with 0 busy periods.

- T036: live run recorded in docs/deployment-record.md. The remove step is postponed at the author's request (the test
  stack is kept for now); the assistant was also deployed for real on abdulraheem.cv behind the maintenance page.
