# Data model: booking calendar, owner page, calendar connection

Same single DynamoDB table as feature 001 (`pk`, `sk`, TTL attribute `expiresAt`, on-demand). Items below are
new unless marked changed. Owner configuration items have no `expiresAt`: they are settings, not visitor data,
and are deleted with the stack.

## Availability settings (`CONFIG` / `AVAILABILITY`)

| Attribute | Type | Notes |
|---|---|---|
| `settings` | string (JSON) | see shape below |
| `savedAt` | string | ISO time of the save |

```json
{
  "timeZone": "Europe/London",
  "weekly": [[], [[600, 720], [780, 960]], [[600, 960]], [[600, 960]], [[600, 960]], [[540, 720]], []],
  "meetingMinutes": 30,
  "bufferMinutes": 15,
  "noticeHours": 12,
  "horizonDays": 14,
  "maxPerDay": 3,
  "bookings": true,
  "daysOff": ["2026-12-24..2027-01-01", "2027-02-14"],
  "meeting": { "type": "jitsi", "url": "" }
}
```

- `weekly[0]` is Sunday. Each range is `[startMinute, endMinute]` of the owner's wall clock, `0 <= start < end <=
  1440`, multiples of 5, at most 6 ranges per day, overlapping ranges merged on save.
- Bounds as in `profile.md`: meeting 15 to 120, buffer 0 to 60, notice 0 to 168 hours, window 1 to 60 days,
  maximum 1 to 10 a day. `daysOff`: at most 100 entries, each a date or `from..to` range of at most 366 days.
- **Effective settings** = this item if present, else the profile's values converted (`days` + `hours` become one
  range on each working day). Read through a 30-second in-memory cache. "Reset to profile" deletes the item.
- Last save wins (no locking); the page reloads the saved values after saving.

## Connected calendars (`CONFIG` / `CALENDARS`)

| Attribute | Type | Notes |
|---|---|---|
| `calendars` | string (JSON) | `[{ "id": "c1a2b3", "label": "Work", "url": "https://...", "addedAt": "..." }]`, at most 3 |

- `url` is a secret: returned to the owner page only masked (scheme, host and the last 4 characters).
- A calendar is saved only after a successful first read.

## Busy periods of one calendar (`BUSY` / `<calendarId>`) 

| Attribute | Type | Notes |
|---|---|---|
| `periods` | string (JSON) | `[[startMs, endMs], ...]`, merged, sorted, only those overlapping the read window; at most 2,000 |
| `windowFrom`, `windowTo` | number | ms; the window that was read (now - 1 day to now + horizon + 1 day) |
| `lastGoodAt` | string | ISO time of the last successful read |
| `attemptAt` | number | ms; last attempt (also a short lease so only one request refreshes at a time) |
| `error` | string | short code and message of the last failure, empty when the last read worked |
| `errorSince` | string | when the current run of failures started |
| `counts` | string (JSON) | `{ "events": 812, "busy": 23, "unreadable": 1 }` from the last good read |

No titles, descriptions, attendees, locations or UIDs are kept. Deleted when the calendar is disconnected.

## Feed secret (`CONFIG` / `FEED`)

| Attribute | Type | Notes |
|---|---|---|
| `token` | string | 32 random bytes, base64url; created on the owner page's first load; replaced by "Replace link" |

## Sign-in link (`OWNER` / `LINK#<sha256 of token>`)

| Attribute | Type | Notes |
|---|---|---|
| `via` | string | `email` or `cli` |
| `createdAt` | string | |
| `expiresAt` | number | created + 15 minutes |

State: created → consumed (deleted by a conditional delete, so only one request can use it) or expired.

## Owner session (`OWNER` / `SESSION#<sha256 of token>`)

| Attribute | Type | Notes |
|---|---|---|
| `createdAt` | string | |
| `expiresAt` | number | created + 12 hours; also checked in code because TTL deletion is lazy |

State: created → expired, signed out (deleted), or revoked by "Sign out everywhere" (all `SESSION#` items deleted).

## Counters (with `expiresAt` = 2 days)

| pk / sk | Limit (default) | Purpose |
|---|---|---|
| `OWNERLINK` / `H#yyyymmddhh` | 3 | sign-in emails per hour |
| `OWNERLINK` / `D#yyyymmdd` | 10 | sign-in emails per day |
| `BOOKTOTAL` / `D#yyyymmdd` | 10 (`LIMIT_BOOKINGS_PER_DAY_TOTAL`) | new bookings per UTC day, all visitors, chat and calendar |

The existing per-visitor (`RATE#<hash>` / `B#day`) and per-email (`EMAIL#<hash>` / `B#day`) booking counters apply
to calendar bookings too. Calendar-failure emails reuse `firstTime()` with key `CAL#<id>#<yyyymmdd>`.

## Booking (`BOOKING` / `<timeId>`), changed

Adds:

| Attribute | Type | Notes |
|---|---|---|
| `source` | string | `chat` or `calendar` |
| `calKey` | string | 16 random bytes, base64url; authorises `GET /booking.ics?t=<timeId>&k=<calKey>` from the owner email |
| `meetingLink` | string | added after the owner's review: the call's link, decided at booking time (a new `https://meet.jit.si/<Owner>-<12 random characters>` room, the owner's fixed link, or empty) |

`conversationId` is empty for calendar bookings. Everything else, including expiry 30 days after the meeting, is
unchanged.
