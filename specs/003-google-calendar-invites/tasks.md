# Tasks: Google Calendar connection, real invitations and an easier owner page

**Input**: spec.md, plan.md, research.md, contracts/google.md. Tests required (constitution V).

## Phase 1: Foundation

- [x] T001 Constitution 1.1.0: invitation exception and credentials rule in .specify/memory/constitution.md
- [x] T002 [P] Owner emails as { subject, text, html } with escaping, buttons and plain-text twins in src/emails.mjs; tests in test/emails.test.mjs
- [x] T003 Notifier: SES when NOTIFY_FROM is set (only to OWNER_EMAIL), else SNS; booking, message, ceiling, sign-in and calendar-failure emails use src/emails.mjs, in src/notify.mjs and src/config.mjs
- [x] T004 template.yaml: NotifyFrom/NotifyIdentity parameters, SES statement with FromAddress/Recipients conditions, SNS subscription only without SES; deploy.sh: NOTIFY_FROM remembered, SES identity check

## Phase 2: US4 owner access (P2, small, unblocks testing)

- [x] T005 30-day sessions with "Keep me signed in" in src/owner.mjs; tests in test/owner.test.mjs
- [x] T006 Branded sign-in: public branding injected into /owner (JSON data block), redesigned sign-in and confirm screens, in src/index.mjs, pages/owner.html, pages/owner.js
- [x] T007 Short address page for the owner's site in docs and the author's portfolio (`owner/index.html`), published in preview mode by ../portfolio-mail/deploy.sh

## Phase 3: US2 + US1 Google connection and invitations (P1)

- [x] T008 [P] Tests with a fake Google (token, events, freeBusy, revoke): start/callback/state rules, token refresh and invalid_grant, event creation and fallback, cancel, disconnect, no secrets in responses or logs, in test/google.test.mjs
- [x] T009 src/google.mjs per contracts/google.md
- [x] T010 Owner API google/start, google/settings, google/disconnect; GET /owner/google/callback; state gains google status, in src/owner.mjs and src/index.mjs
- [x] T011 Booking desk creates the event after the conditional put, stores googleEventId and meetingLink, falls back to Jitsi and tells the owner; owner cancel cancels the event, in src/calendar-api.mjs and src/owner.mjs
- [x] T012 Owner page "Google Calendar" section: steps, redirect address with copy, client fields, Connect, connected state with switches, Disconnect, reconnect-needed state, in pages/owner.js

## Phase 4: US3 free/busy (P2)

- [x] T013 Google free/busy as a busy source with 60 s cache and last-good fallback in src/busy.mjs; tests

## Phase 5: Verification and docs

- [x] T014 docs/calendar.md, README, CLAUDE.md, cost note (SES); browser check of the owner page
- [ ] T015 Live: deploy with NOTIFY_FROM to the author's stack; sign-in and booking emails arrive from the domain; Google connection with the author's project; a booking creates an event with a Meet link and an invitation; cancel sends a cancellation; record in docs/deployment-record.md

## Notes (2026-12-17)

- 125 unit tests (7 Google, 3 email). A mutation that put the visitor's topic into the event was caught.
- Live: SES sign-in email sent from an address on the author's domain (log outcome "sent"); `abdulraheem.cv/owner/` forwards to the owner page. T015's Google part waits for the owner's Google Cloud project.
