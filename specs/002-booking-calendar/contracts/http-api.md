# Contract: public calendar routes

All on the existing function URL. Times are opaque UTC time IDs (`2027-02-03T10:00Z`), as in feature 001.

## Origin rules

- `GET` routes below answer any origin (they serve public data or are protected by a secret in the URL).
- `POST /book` requires an `Origin` header equal to one of `ALLOWED_ORIGINS` or the function URL's own origin
  (the shareable page). Otherwise `403 {"error":"origin_not_allowed"}`.
- CORS headers come only from the function URL configuration (`GET`, `POST`, `content-type`), unchanged.

## GET /availability

Open times for the whole booking window. No query parameters; the browser groups times into days in whatever
time zone the visitor picks.

`200`, `cache-control: no-store`:

```json
{
  "bookings": true,
  "ownerName": "Sam Rivera",
  "ownerTimeZone": "Europe/London",
  "meetingMinutes": 30,
  "horizonDays": 14,
  "times": ["2027-02-04T10:00Z", "2027-02-04T10:45Z"],
  "contactUrl": "https://example.com/#contact"
}
```

- With bookings switched off: `{"bookings": false, "ownerName": ..., "contactUrl": ...}`.
- Settings come from a 30 s cache and busy periods from the 10-minute calendar cache; bookings are queried on every
  request, so a confirmed booking disappears for every later request.

## POST /book

Request (`content-type: application/json`, at most 4 KB):

```json
{
  "timeId": "2027-02-04T10:00Z",
  "name": "Lee Park",
  "email": "lee@example.org",
  "topic": "Moving our API to Lambda",
  "company": "Optional Ltd",
  "timeZone": "America/New_York",
  "locale": "en-US",
  "hp": "",
  "elapsedMs": 41250
}
```

Checks, in order (all before any write): origin; JSON shape; `hp` empty and `elapsedMs >= 3000` (else
`400 {"ok":false,"code":"rejected"}`); field validation as in chat bookings (else `400 {"ok":false,"code":"invalid","field":"email"}`);
bookings on (else `200 {"ok":false,"code":"off"}`); the time is open right now, recomputed with fresh bookings
(else `409 {"ok":false,"code":"taken"}`); per-visitor, per-email and daily total limits (else
`429 {"ok":false,"code":"limit_visitor"|"limit_email"|"limit_total"}`); conditional put of the booking (lost race:
`409 taken`).

Success `200`:

```json
{
  "ok": true,
  "booking": {
    "timeId": "2027-02-04T10:00Z",
    "startUtc": "2027-02-04T10:00:00.000Z",
    "endUtc": "2027-02-04T10:30:00.000Z",
    "visitorLabel": "Thu, Feb 4, 5:00 AM EST",
    "ownerLabel": "Thu, Feb 4, 10:00 AM GMT",
    "title": "Call with Sam Rivera",
    "meetingLink": "https://meet.example.com/sam-rivera",
    "calendar": { "google": "https://...", "outlook": "https://...", "ics": "BEGIN:VCALENDAR..." }
  }
}
```

The `booking` object has the same shape as the chat's `booking` event, so the widget renders both with the same code.
The owner is notified by the same SNS email as chat bookings, which gains the two links below.

## GET /book

The shareable full-page calendar: a small HTML page that loads `/widget.js` with `data-chat="off"` and one
`data-portfolio-calendar` element. Headers: `content-security-policy: default-src 'none'; script-src 'self';
connect-src 'self'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none';
frame-ancestors 'none'`, `x-content-type-options: nosniff`, `referrer-policy: no-referrer`.

## GET /booking.ics?t=<timeId>&k=<calKey>

(Implementation note: a query string instead of the time ID in the path, because the ID contains a
colon and mail apps handle plain query strings more predictably.)

The owner's calendar file for one booking (linked from the owner email): visitor name, email, company, topic and
meeting link. `404` unless the booking exists and `k` matches its `calKey` (compared in constant time).
`content-type: text/calendar; charset=utf-8`, `content-disposition: attachment; filename="booking.ics"`.

## GET /feed/<token>.ics

The owner's bookings subscription. `404` unless `token` matches `CONFIG/FEED` (constant time). One `VEVENT` per
booking from 30 days ago onwards, `UID` stable per booking, `X-WR-CALNAME` "Bookings: <domain>",
`REFRESH-INTERVAL;VALUE=DURATION:PT1H` and `X-PUBLISHED-TTL:PT1H` as refresh hints. Cancelled bookings are simply
absent. `cache-control: no-store`.

## GET /widget.js (changed)

Served gzip-compressed when the request's `accept-encoding` includes `gzip` (`content-encoding: gzip`,
`vary: accept-encoding`); otherwise as before.
