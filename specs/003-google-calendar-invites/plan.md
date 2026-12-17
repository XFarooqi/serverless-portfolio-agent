# Implementation Plan: Google Calendar connection, real invitations and an easier owner page

**Branch**: `003-google-calendar-invites` | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)

## Summary

Add an optional Google Calendar connection to the owner page (OAuth web-server flow, called with `fetch`, no SDK):
bookings become events in the owner's Google Calendar with a Google Meet link and a Google-sent invitation to the
visitor; free/busy blocks open times; cancellations cancel the event. Owner emails move to Amazon SES from the owner's
domain when configured (HTML with buttons, no subscription confirmation). The owner page gets a branded sign-in screen,
30-day sessions and a short address on the owner's site. Research: [research.md](./research.md).

## Technical Context

**Language/Version**: unchanged (Node.js 24 Lambda, ES modules, bash 3.2-compatible scripts).

**Primary Dependencies**: none new. Google APIs via `fetch` (global in Node.js 24); SES via `@aws-sdk/client-sesv2`,
which ships in the Lambda runtime.

**Storage**: same table. New items: `CONFIG/GOOGLE` (connection), `OWNER/GSTATE#<hash>` (OAuth state, 15 min).
Bookings gain `googleEventId`.

**Testing**: unit tests with an injected `fetch` that plays Google's token, events and free/busy endpoints, and an
injected SES sender; owner page in a real browser; live: SES emails to the owner; Google with the owner's own project
(the owner performs the Google Cloud steps).

**Constraints**: zero runtime dependencies; Google failures must never block or undo a booking; no secret leaves the
table; invitations carry no visitor-written text except the name.

## Constitution Check (v1.1.0)

| Principle | Check | Result |
|---|---|---|
| I. Cents a month | Google APIs are free at this volume; SES $0.10 per 1,000 emails; no new always-on resource; no Secrets Manager (credentials in the table, encrypted at rest). | PASS |
| II. Untrusted visitors, least privilege | The only message to a visitor-typed address is Google's invitation/cancellation for a confirmed booking, owner-enabled, fixed text plus the validated name, inside the booking limits (1.1.0 exception). SES permission limited to the owner's address as recipient and the configured sender. OAuth state single-use and bound to a signed-in owner. Tokens never reach the browser or logs. | PASS |
| III. Grounded, real actions | The meeting link shown comes from Google's response (or the Jitsi fallback), never from generated text. | PASS |
| IV. One line, one command | Embed unchanged; deploy still one command (new optional `NOTIFY_FROM`); Google setup is optional and done on the owner page. | PASS |
| V. Tested | Unit tests for every Google path including failures; live SES test; live Google test with the owner's project. | PASS (Google live test needs the owner) |
| VI. Teach honestly | Docs state the unverified-app warning, the 7-day trap, what Google sees, and what wasn't tested. | PASS |

## Project Structure

```text
src/google.mjs        NEW  OAuth start/callback, token refresh, free/busy, create/cancel events, revoke, status
src/emails.mjs        NEW  owner emails as { subject, text, html } with escaping and buttons
src/notify.mjs        notifier picks SES (NOTIFY_FROM) or SNS; email builders return html too
src/calendar-api.mjs  booking desk: create the Google event after the booking is committed; cancel hook
src/busy.mjs          adds Google free/busy as a source
src/owner.mjs         google/start, google/settings, google/disconnect; 30-day sessions; cancel cancels the event
src/index.mjs         GET /owner/google/callback; owner page gets public branding injected
pages/owner.html|js   branded sign-in, Keep me signed in, Google section with guided steps
template.yaml         NotifyFrom/NotifyIdentity params, SES statement, subscription only without SES
deploy.sh             NOTIFY_FROM (remembered), SES identity check, prints the owner page and redirect address
docs/calendar.md, README.md   Google setup guide, SES option, owner shortcut
```

## Complexity Tracking

| Addition | Why needed | Simpler alternative rejected because |
|---|---|---|
| OAuth flow with stored refresh token | Creating events and Meet links needs the owner's authorization | iCal feeds are read-only; SES-sent .ics invites can't create Meet links or put the event into the owner's calendar |
| SES sender option | Branded emails and no SNS confirmation step (the owner hit it three times) | SNS email can't send HTML or a custom sender |
