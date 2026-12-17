# Research: booking calendar, owner page and calendar connection

Decisions for feature 002, each with the reason and the alternatives considered. Prices refer to the AWS price
list figures already checked on 2026-12-17 for feature 001 (`docs/cost.md`).

## R1. How the owner signs in

**Decision**: A one-time link published to the deployment's existing SNS topic (the owner's confirmed email),
valid 15 minutes, single use, completed by pressing "Sign in" on the page. It becomes a 12-hour session. A
command-line fallback (`./manage.sh owner-link`) writes a link item with the owner's AWS credentials.

**Rationale**: The owner asked for a page they can use from a phone. The topic already reaches only the owner, so
the link needs no new address, password or service. Requiring a button press after opening the link keeps link
scanners in mail systems (which open URLs, and some run scripts) from using the token: the token sits in the URL
fragment, which browsers never send to the server, and nothing is exchanged until a person presses the button.

**Alternatives considered**: a password chosen at deploy time (needs hashing, reset and brute-force limits, and a
secret in the deploy flow); Amazon Cognito (a second service and hosted UI for one user); signing requests with
AWS credentials in the browser (breaks the "no credentials in the browser" rule); CLI-only links (no phone use).

**Risks noted**: every address subscribed to the topic receives sign-in links (normally just the owner); if the
owner unsubscribes from the topic, sign-in emails stop and the CLI path remains. Both go in `docs/calendar.md`.

## R2. Session transport

**Decision**: A bearer token in `localStorage` (changed from `sessionStorage` during implementation, see below),
sent in the `authorization` header. Only its SHA-256 hash is
stored. No cookies.

**Rationale**: The owner page and its API share the function URL's origin, so no CORS is involved. Without cookies
there is no cross-site request forgery to defend against. The token expires after 12 hours whatever the storage,
and `localStorage` lets a new tab opened from the sign-in email rescue unsaved edits in an older tab. The page renders
everything as text nodes under a strict Content Security Policy (`script-src 'self'`), which is the defence
against the token being read by injected script.

**Alternatives considered**: an `HttpOnly` cookie hides the token from scripts but needs CSRF tokens and
`SameSite` handling on a `lambda-url` host; long-lived "remember me" tokens (larger window if a phone is lost; the
page offers "Sign out everywhere" instead).

## R3. Where saved settings live

**Decision**: One table item, `CONFIG / AVAILABILITY`, holding the full settings as JSON. If it exists it wins over
`profile.md`; "Reset to profile" deletes it. The function reads it through a 30-second in-memory cache.

**Rationale**: The profile is packaged with the code and can't be rewritten at run time. The table already exists
and the role can already read and write it. Thirty seconds keeps reads to at most two a minute per warm function
and meets "visible within one minute".

**Alternatives considered**: SSM Parameter Store (another service in the role and the template); S3 (another
resource); writing changes back into `profile.md` (needs a redeploy, which is what the owner wanted to avoid).

## R4. Getting a calendar's private iCal address (Google, Outlook, Apple)

Checked against the providers' help pages on 2026-12-17.

- **Google Calendar**: Settings > Settings > (the calendar under "Settings for my calendars") > Integrate calendar >
  "Secret address in iCal format". Access is read-only; Google says not to share the address and offers
  **Reset** to create a new one (https://support.google.com/calendar/answer/37648). Work or school accounts may not
  show it: "your administrator may not allow you to share your calendar" (same page). Google doesn't document
  which event details the feed contains, so the docs treat it as the full calendar; our reader discards
  everything except times either way.
- **Outlook (Microsoft 365 on the web, Outlook.com, new Outlook for Windows)**: Calendar > Settings > Shared calendars
  > Publish a calendar > choose the calendar and the level of detail > Publish; it gives an HTML link and an **ICS**
  link; Unpublish stops it (https://support.microsoft.com/en-us/office/share-your-calendar-in-outlook-on-the-web-7ecef8ae-139c-40d9-bae2-a23977ee58d5,
  https://support.microsoft.com/outlook/sharing/share-an-outlook-calendar-as-view-only-with-others). Microsoft
  describes "Can view when I'm busy" as busy times only; the docs recommend that level because it is all we need.
  Organisations can switch publishing off with a sharing policy
  (https://learn.microsoft.com/en-us/exchange/sharing/publish-subscribe-calendars). Published calendars cover a date
  range (the PowerShell default is three months back and ahead), which covers our window of at most 60 days.
- **Apple iCloud**: iCloud.com Calendar, or Calendar on iPhone or Mac > the calendar's info or share button > turn on
  **Public Calendar** > copy or share the link (https://support.apple.com/guide/icloud/share-a-calendar-mm6b1a9479/icloud,
  https://support.apple.com/guide/iphone/share-icloud-calendars-iph7613c4fb/ios). Anyone with the link can view the
  calendar, and Apple offers no busy-only level, so the docs say so plainly and suggest a separate calendar for
  appointments if that matters. Links that start with `webcal://` are accepted (rewritten to `https://`).

**Decision**: document all three, recommend Outlook's busy-only level where available, warn that Google's and
Apple's links expose the calendar to anyone who has the link, and never show the saved address in full again.

**Free or busy in files from Microsoft**: Microsoft's iCalendar spec lists `X-MICROSOFT-CDO-BUSYSTATUS` values `FREE`,
`TENTATIVE`, `BUSY`, `OOF`, and says Exchange uses `TRANSP` only when that property is absent
(https://learn.microsoft.com/en-us/openspecs/exchange_server_protocols/ms-oxcical/cd68eae7-ed65-4dd3-8ea7-ad585c76c736,
https://learn.microsoft.com/en-us/openspecs/exchange_server_protocols/ms-oxcical/54d3000c-a6b3-43c0-b4b0-543578f86fa0).
On export Exchange writes working-elsewhere as `TRANSPARENT`. The reader follows the same precedence and also treats
the undocumented string `WORKINGELSEWHERE` as free. RFC 5545 §3.8.2.7: `TRANSP` defaults to `OPAQUE` (busy);
§3.6.1: a `DATE` start with no end lasts one day, a date-time start with no end has zero length.

## R5. Subscribing to the bookings feed and how fast apps refresh

- **Google Calendar**: on a computer, Other calendars > Add other calendars > **From URL**; the address must be
  public; not possible in the phone apps (https://support.google.com/calendar/answer/37100). Google's help doesn't say
  how often it re-reads the address.
- **Apple Calendar (Mac)**: File > **New Calendar Subscription**, then choose Location (iCloud syncs it to all
  devices) and Auto-refresh (https://support.apple.com/guide/calendar/icl1022/mac). **iPhone**: Calendar > Calendars
  > Add Calendar > Add Subscription Calendar (https://support.apple.com/en-us/102301). Apple doesn't document the
  refresh choices or the iPhone interval.
- **Outlook on the web / Outlook.com**: Add calendar > **Subscribe from web**. Microsoft says updates happen
  approximately every 3 hours (Outlook.com page) or every 6 hours (Outlook on the web page) and can take more than
  24 hours (https://support.microsoft.com/en-us/office/import-or-subscribe-to-a-calendar-in-outlook-com-or-outlook-on-the-web-cff1429c-5af6-41ec-a5b4-74f2c278e98c).

**Decision**: keep the feed (it saves adding each booking by hand), add `REFRESH-INTERVAL` and `X-PUBLISHED-TTL` of
one hour as hints, and tell owners plainly that their app decides when to refresh (Outlook: hours; Google and Apple:
not documented). The one-click calendar file in each booking email is the immediate route (FR-030, SC-008).

## R6. Reading iCal files without a library

**Decision**: Our own reader (`src/ical.mjs`) for the subset in `contracts/ical-support.md`: line unfolding,
`VEVENT` and `VTIMEZONE`, recurrence rules with `FREQ` daily to yearly and the `BY*` parts calendar apps write
for meetings, `RDATE`, `EXDATE`, `RECURRENCE-ID` overrides, free/busy flags. It keeps only start, end and busy.

**Rationale**: The constitution forbids runtime dependencies. Recurring meetings are the normal case in a working
calendar, so a reader that ignored `RRULE` would let visitors book over every weekly stand-up. The subset covers
what Google, Outlook and Apple write for meetings created in their apps; anything outside it still blocks its
first occurrence and is counted as "couldn't read" on the owner page, so the owner knows.

**Alternatives considered**: `ical.js` (Mozilla, complete, about 200 KB; a dependency); `node-ical` (depends on
other packages); provider APIs with OAuth (Google Cloud project, consent screen, stored refresh tokens, and
separate code per provider).

**Test corpus**: hand-written fixture files in each provider's style: Google (IANA `TZID`, `VTIMEZONE`, all-day
events `TRANSP:TRANSPARENT`, weekly `RRULE` with `EXDATE` and a moved occurrence), Outlook (Windows `TZID`,
`X-MICROSOFT-CDO-BUSYSTATUS`, `BYSETPOS`, monthly "last Friday"), Apple (`VALUE=DATE` multi-day event, `RDATE`,
floating times), and clock-change weeks in Europe and the US.

## R7. Windows time-zone names

**Decision**: Generate `src/windows-zones.mjs` from Unicode CLDR `common/supplemental/windowsZones.xml` (the 142
`territory="001"` rows, checked 2026-12-17) with `scripts/gen-windows-zones.py`, and keep the Unicode License V3
notice in the generated file.

**Rationale**: Outlook writes `TZID` values such as `Pakistan Standard Time`, which `Intl` rejects. CLDR is the
reference mapping that ICU itself uses. The `VTIMEZONE` block in the file is the fallback for custom zones.

**Alternatives considered**: only `VTIMEZONE` offsets (works for the current year's rules but can't know later
rule changes); asking the owner to pick the zone (wrong when events come from people in other zones).

## R8. Fetching calendar addresses safely

**Decision**: `src/fetch-calendar.mjs` with `node:https`:

- `webcal://` becomes `https://`; anything other than `https:` is refused.
- A custom `lookup` checks every resolved address at connection time and refuses loopback, private, link-local,
  shared (100.64/10), benchmark, multicast and reserved IPv4 ranges, and `::1`, `::`, `fc00::/7`, `fe80::/10` and
  IPv4-mapped forms of the above. Literal IP hosts get the same check. Checking at connection time (not before)
  closes the DNS-rebinding gap.
- At most 3 redirects, each re-checked. 8-second total timeout. 5 MB cap on the decoded body (gzip accepted and
  decoded with a size limit). Only `200` with a body starting `BEGIN:VCALENDAR` is accepted.

**Rationale**: The owner pastes the address, but a stolen session must not turn the function into a tool for
reaching internal endpoints. The Lambda Runtime API listens on a loopback address inside the execution
environment, so loopback has to be refused. The fetched content never goes back to the requester, only counts.

**Alternatives considered**: no guard (owner is trusted; rejected because sessions can leak); an allow-list of
provider hosts (breaks Fastmail, Proton, Nextcloud and self-hosted calendars).

## R9. When calendars are read

**Decision**: On demand. Any request that needs open times reads the cached busy periods; if a calendar's cache is
older than 10 minutes, that request refreshes it first, holding a 30-second lease (conditional update on
`attemptAt`) so concurrent requests don't all fetch. Visitor requests wait at most 5 seconds for a refresh, then
use the last good copy; owner actions (Connect, Refresh now) wait the full 8 seconds.

**Rationale**: No new resource; nothing runs when nobody visits; the data a visitor sees is never more than about
10 minutes old (SC-003), even after days without visitors.

**Alternatives considered**: an EventBridge schedule every 10 minutes (a new resource, about 4,300 runs a month
whether or not anyone visits); refreshing after the response is sent (the first visitor after a quiet weekend
would see weekend-old busy times).

## R10. Slot engine changes

**Decision**: `allOpenTimes` takes `weekly` ranges per weekday and a `busy` list. Candidate starts step by
meeting length plus buffer from the start of each range, as before; a start is dropped if it clashes with a
booking or a busy period widened by the buffer. `maxPerDay` counts bookings only. Profile settings (`days`,
`hours`) are converted to one range per working day, so a profile-only setup produces exactly the same times as
feature 001 (the existing slot tests stay green unchanged).

**Rationale**: Keeps chat behaviour and the evaluation baseline identical when the new features aren't used.

## R11. Visitor calendar in the widget

**Decision**: The calendar lives in `widget.js`, mounted in its own shadow root for each
`[data-portfolio-calendar]` element and inside the chat panel. Days are a grid of buttons with a roving tab index;
times are buttons; the time-zone select lists `Intl.supportedValuesOf('timeZone')`. The function serves `widget.js`
gzip-compressed when the browser accepts it, built once at start-up with `node:zlib`.

**Rationale**: One file keeps "one line to embed" true, and the booking card already exists in the widget. The
widget is about 23 KB today (7.5 KB gzipped); the calendar roughly doubles it, and gzip keeps the transfer small.

**Alternatives considered**: a separate `calendar.js` (a second line for owners who want both); an iframe (harder
to size, style and make accessible on the host page).

## R12. Cost

Per calendar view: one Lambda invocation of about 0.1 s at 256 MB and one DynamoDB query for bookings (settings
and busy periods come from caches). Per booking: about 5 write units (three counters, the booking, the
notification counter) and one SNS email. At 300 views and 20 bookings a month: about 600 read units ($0.000075 at
$0.125 per million), 120 write units ($0.000075 at $0.625 per million), 320 Lambda requests and under 20 GB-seconds
(inside the always-free tier; $0.0003 without it), 20 emails (inside SNS's free 1,000). Calendar refreshes add at
most one fetch per calendar per 10 minutes of visitor activity. Total: well under one cent a month (SC-006). No
model tokens.

## R13. Keeping bots from filling the calendar

**Decision**: A hidden form field that people don't see (`hp`), a minimum of 3 seconds between showing the form and
submitting, the existing per-visitor (2 a day) and per-email (1 a day) limits, a new total of 10 new bookings per
day across all visitors, and the existing notification cap (30 emails an hour).

**Rationale**: Calendar bookings cost nothing in model spend, so the risk is a calendar full of junk, not a bill.
These checks stop scripted posting and cap the damage of a determined one at 10 junk bookings a day, which the
owner can cancel from the owner page.

**Alternatives considered**: a CAPTCHA (a third-party service, tracking, and friction for real clients); AWS WAF
(a monthly fee, excluded by the constitution); email verification of visitors (would send email to visitor-typed
addresses, which the constitution forbids).

## R14. Where the owner page is hosted

**Decision**: Served by the function at `/owner` (HTML) and `/owner.js`, with a strict Content Security Policy.

**Rationale**: Nothing to upload; the API is same-origin; the function controls the security headers. The address
is long, but only the owner uses it and it arrives in every sign-in email.

**Alternatives considered**: a page on the owner's site (would need CORS with credentials and an upload step).

## R15. Chat integration and the evaluation

**Decision**: The model's prompt, tool specs and tool notes stay as they are. The chat tools read the effective
settings and busy periods, and the static prompt text is built for both "bookings on" and "bookings off", picked
per request. The widget adds "Pick a time" and "More times" on its own. The evaluation's booking cases are re-run
against the default model once, because the tools' data source changed.

## R16. Publishing

**Decision**: When the owner has created the empty public repository `XFarooqi/serverless-portfolio-agent`, add it
as `origin`, check every commit's author and message for AI attribution, push `main`, and push tags `v1.0.0`
(commit `6e51229`, the state the part 3 post describes) and `v1.1.0` (this feature after merge). No push before the
owner creates the repository; `gh` is not installed, and pushing uses the existing git credential helper.
