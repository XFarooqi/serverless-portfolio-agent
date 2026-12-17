# Data model (Phase 1)

One DynamoDB table, on-demand. Keys: `pk` (string), `sk` (string). TTL attribute: `expiresAt` (epoch
seconds). Every read ignores items whose `expiresAt` is in the past (TTL deletion is not immediate).

Hashes: `h(x) = first 16 bytes of SHA-256(salt + ":" + x)` in hex. `salt = <stack UUID> + ":" + <UTC date>`
for IP addresses (rotates daily, so one visitor can't be followed across days) and `<stack UUID>` for email
addresses (stable, so the per-email booking limit works).

## Conversation

| Attribute | Value |
|---|---|
| `pk` | `CONV#<conversationId>` (UUID v4 from the widget) |
| `sk` | `META` |
| `messages` | JSON string: Bedrock Converse messages (`role`, `content[]` with `text`, `toolUse`, `toolResult`) |
| `offeredTimes` | string set of time IDs the server offered in this conversation |
| `visitorTurns` | number of visitor messages so far |
| `booked` | time ID booked in this conversation, if any |
| `createdAt`, `updatedAt` | ISO strings |
| `expiresAt` | now + 7 days (refreshed on each update) |

Validation: `conversationId` must match UUID v4; `visitorTurns` <= 30; `messages` JSON under 120 KB (oldest
turn pairs dropped first, never splitting a `toolUse` from its `toolResult`).

Lifecycle: created on the first message; updated after each answer; expires 7 days after the last update.
"New chat" in the widget just starts a new ID.

## Booking

| Attribute | Value |
|---|---|
| `pk` | `BOOKING` |
| `sk` | `<timeId>` (UTC start, `YYYY-MM-DDTHH:MMZ`, sorts by time) |
| `name`, `email`, `topic`, `company` | visitor-supplied, validated (see tools contract) |
| `visitorTimeZone`, `ownerTimeZone` | IANA names |
| `durationMinutes` | from settings at booking time |
| `conversationId` | link back to the conversation |
| `createdAt` | ISO |
| `expiresAt` | meeting start + 30 days |

Uniqueness: written with `attribute_not_exists(pk)` on the key (`BOOKING`, `<timeId>`), so one booking per
start time. All bookings share one partition so that a single Query (`sk BETWEEN now AND horizon`) returns
every booking needed to compute open times; at portfolio scale the partition stays tiny. Retry of the same booking
from the same conversation returns the existing booking instead of failing.

States: `booked` (item exists) → `cancelled` (owner runs `manage.sh cancel <timeId>`, which deletes the item
and frees the time) → expired (TTL). No visitor-side cancellation in this version.

## Owner message

| Attribute | Value |
|---|---|
| `pk` | `MESSAGE` |
| `sk` | `<ISO time>#<random>` |
| `name`, `email`, `message`, `conversationId` | validated |
| `expiresAt` | now + 90 days |

## Counters

| Purpose | `pk` | `sk` | Limit (default) | `expiresAt` |
|---|---|---|---|---|
| Visitor messages per hour | `RATE#<h(ip)>` | `H#<YYYYMMDDHH>` | 20 | +2 days |
| Visitor messages per day | `RATE#<h(ip)>` | `D#<YYYYMMDD>` | 60 | +2 days |
| Visitor bookings per day | `RATE#<h(ip)>` | `B#<YYYYMMDD>` | 2 | +2 days |
| Visitor owner-messages per day | `RATE#<h(ip)>` | `M#<YYYYMMDD>` | 3 | +2 days |
| Bookings per email per day | `EMAIL#<h(email)>` | `B#<YYYYMMDD>` | 1 | +2 days |
| Spend per day (micro-dollars) | `SPEND` | `D#<YYYYMMDD>` | ceiling $1 = 1,000,000 | +40 days |
| Spend per month (micro-dollars) | `SPEND` | `M#<YYYYMM>` | ceiling $5 = 5,000,000 | +400 days |
| Ceiling notification sent | `SPEND` | `N#D#<YYYYMMDD>` / `N#M#<YYYYMM>` | once | as above |
| Owner notifications per hour | `NOTIFY` | `H#<YYYYMMDDHH>` | 30 | +2 days |

Counter update: `UpdateItem ADD #v :n` with `ConditionExpression attribute_not_exists(#v) OR #v <= :max_minus_n`.
A failed condition means "limit reached". Spend uses reserve-then-settle: reserve worst case on day and month
(if the month update fails, the day reservation is refunded), settle with `ADD (actual - reserved)` after the
model call, refund fully on errors.

All dates and hours in counters are UTC.

## Pause flag

`pk = CONFIG`, `sk = PAUSED`, no expiry. Written by `manage.sh pause`, deleted by `manage.sh resume`. The
function reads it at most every 30 seconds per instance. Kept in the table (not a stack parameter) so pausing
takes effect in seconds and never drifts from the CloudFormation template.

## Settings (not stored in the table)

From the profile file's front matter, parsed at cold start (see `contracts/profile-format.md`):
owner name, site URL, greeting, suggested questions, accent color, contact URL, availability rules (time zone,
days, hours, meeting length, buffer, minimum notice, horizon, max per day), meeting link, answer-scope
wording. From environment variables set by the stack: table name, topic ARN, model ID, allowed origins,
ceilings, limits, retention days, stack UUID, paused flag.

## Availability rules → open times

Inputs: rules, now, existing bookings in the horizon, visitor time zone.
1. For each day from today (owner's zone) to today + horizon: skip non-working days.
2. For each start from `hours.start` stepping by `length + buffer` while `start + length <= hours.end`:
   convert the owner-local wall time to UTC (skip if it doesn't exist; first occurrence if repeated).
3. Drop starts before `now + minimum notice`; drop starts with a booking or overlapping a booking (+ buffer);
   drop the whole day once `maxPerDay` bookings exist.
4. Return the first N (default 6) spread across days (at most 3 per day), each with `id` and labels in the
   visitor's zone and the owner's zone.
