# Contract: owner page and owner API

## Pages

- `GET /owner` serves `pages/owner.html`; `GET /owner.js` serves `pages/owner.js`. Same security headers as
  `/book` (contracts/http-api.md), plus `cache-control: no-store`. The page holds no data until signed in.

## Sign-in flow

1. The page shows "Email me a sign-in link". Pressing it sends `POST /owner/api/link`.
2. The function creates a token (32 random bytes, base64url), stores `OWNER / LINK#sha256(token)` for 15 minutes,
   and publishes to the SNS topic:

   ```text
   Subject: Sign-in link for your website assistant (example.com)

   Someone asked to sign in to the owner page of the assistant on example.com. If it was you, open this link
   within 15 minutes. It works once:
   https://<function URL host>/owner#k=<token>
   If it wasn't you, ignore this email. Nobody can sign in without the link.
   ```

3. Opening the link loads the page, which reads the token from the URL fragment (never sent in a request
   line or logged), removes it from the address bar, and shows a "Sign in" button. Link scanners that open the
   URL therefore don't use the token.
4. Pressing "Sign in" sends `POST /owner/api/session {"token": "..."}`. The function deletes the link item with
   a conditional delete (single use), checks it hasn't expired, creates `OWNER / SESSION#sha256(session)` for
   12 hours and returns `{"session": "...", "expiresAt": "..."}`. The page keeps the session in `localStorage`
   (this browser, until it expires or the owner signs out) and sends it as `authorization: Bearer <session>`.
   Implementation note: `localStorage` instead of the planned `sessionStorage`, so that an owner whose session
   ends while editing can sign in from the emailed link in a new tab and still save the unsaved edits in the
   first tab (spec edge case).
5. `./manage.sh owner-link example.com` writes a link item directly with the caller's AWS credentials
   (`via: cli`) and prints the URL. No email.

## API

All routes are `POST`, JSON in and out, at most 16 KB, and require `Origin` equal to the function URL's own origin.
Every route except `link` and `session` requires a valid session; without one: `401 {"error":"signed_out"}` and
no data.

| Route | Body | Response |
|---|---|---|
| `/owner/api/link` | `{}` | always `202 {"sent": true}` (also when rate-limited or the topic fails) |
| `/owner/api/session` | `{"token"}` | `200 {"session","expiresAt"}` or `401 {"error":"link_invalid"}` |
| `/owner/api/state` | `{}` | `{ownerName, domain, settings, source: "profile"|"page", profileSettings, bookings: [...], outsideHours: [timeId...], calendars: [{id,label,maskedUrl,status}], feedUrl, paused, spend: {dayUsd, monthUsd, dailyCeilingUsd, monthlyCeilingUsd}, meetingLink}` |
| `/owner/api/preview` | `{"settings"}` | `{"times": [timeId...], "errors": []}`: open times in the next 7 days with these settings |
| `/owner/api/settings` | `{"settings"}` | `{"settings", "outsideHours": [...]}` or `400 {"errors": ["..."]}` |
| `/owner/api/reset` | `{}` | deletes saved settings; returns the profile's values |
| `/owner/api/cancel` | `{"timeId"}` | `{"cancelled": true, "mailto": "mailto:...?subject=...&body=..."}` or `404` |
| `/owner/api/calendar/add` | `{"label","url"}` | reads it first: `{"calendar": {...status}}` or `400 {"error": "..."}` (not saved) |
| `/owner/api/calendar/refresh` | `{"id"}` | `{"calendar": {...status}}` |
| `/owner/api/calendar/remove` | `{"id"}` | `{"removed": true}` |
| `/owner/api/feed/replace` | `{}` | `{"feedUrl"}` (old link stops working) |
| `/owner/api/pause` | `{"paused": true|false}` | `{"paused"}` |
| `/owner/api/signout` | `{"everywhere": false|true}` | `{"signedOut": true}` |

Calendar `status`: `{lastGoodAt, error, errorSince, busyInWindow, events, unreadable}`.

Booking rows: `{timeId, ownerLabel, name, email, company, topic, source, outsideHours}`.

The `mailto` link for a cancelled booking is addressed to the visitor, from the owner's own mail app, with a
prefilled subject ("Our call on <date>") and a short body the owner edits; the function sends nothing.

## Limits and logging

- Sign-in emails: 3 per hour, 10 per day (counters in data-model.md).
- Logs record the route and outcome only (`{"event":"owner","action":"settings","outcome":"ok"}`): no tokens,
  calendar addresses, names or emails.
