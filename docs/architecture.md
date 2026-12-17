# Architecture

```
visitor's browser (your site)                        your AWS account (us-east-1)
┌──────────────────────────────┐   GET /widget.js   ┌──────────────────────────────────────────────┐
│ <script src=".../widget.js"> │ ─────────────────▶ │ Lambda function URL (public, streaming)      │
│  chat panel in a shadow root │   POST /chat       │   index.mjs: checks → agent loop → events    │
│  booking calendar (no model) │   GET /availability│   calendar-api.mjs: open times, bookings     │
│                              │   POST /book       │   owner.mjs: sign-in, sessions, owner actions│
└──────────────────────────────┘ ◀───────────────── │     ├─ Bedrock ConverseStream (chat only)    │
you: /owner page, calendar app ─────────────────▶   │     ├─ DynamoDB table (state, limits, settings)
   (feed, calendar files)                           │     ├─ SNS topic → email to you              │
                                                    │     └─ HTTPS to your calendar's iCal address │
                                                    └──────────────────────────────────────────────┘
```

## One message, step by step

1. The widget POSTs `{conversationId, message, timeZone, locale}` to `/chat`.
2. Checks that cost nothing run first: body size and shape, the `Origin` header against your allowed sites,
   the pause flag, the visitor's hourly and daily message counters (keyed by a daily-salted hash of the IP),
   and the conversation length.
3. The function loads the conversation from DynamoDB and builds the request: the system prompt (rules and
   your profile, identical for every request, then a cache point, then today's date and the visitor's time
   zone), the last 20 messages, and the tool definitions.
4. Before each model call it reserves the worst-case cost of that call against the daily and monthly
   ceilings with a conditional DynamoDB update. If either ceiling would be crossed, the visitor gets a short
   "use the contact page" notice and you get one email for that period.
5. ConverseStream streams the answer. Text goes straight to the browser as `text` events (with Nova's
   `<thinking>` blocks filtered out). After the call, the reservation is settled to the real cost from the
   token counts.
6. If the model asked for a tool, the function runs it and calls the model again with the result, up to
   four rounds per message:
   - `find_open_times` computes open times from your working hours minus bookings, labels them in the
     visitor's and your time zone, remembers which IDs it offered, and sends them as buttons (`times` event).
   - `book_meeting` validates everything, refuses any time ID it didn't offer in this conversation, and
     shows the visitor a confirmation card. Nothing is booked until the visitor clicks it; that click runs
     the shared booking code (below) with no model call.
   - `message_owner` validates, applies its limit, stores the message and emails you (`message_sent`).
7. The conversation is saved with a 7-day expiry, and one log line records rounds, tools, tokens, cost
   and timing, never the message text or anyone's name or email.

## The booking calendar and the owner page

The calendar, the chat and the owner page share one booking path (`createBookingDesk` in `calendar-api.mjs`):
recompute the open times with fresh bookings and busy periods, apply the per-visitor, per-email and daily total
limits, then write the booking with a conditional put, so two requests can't take the same time whichever page
they come from. Open times come from the effective settings (the owner page's saved values, else `profile.md`)
through a 30-second cache, minus bookings and busy periods from connected calendars, each widened by the break.

- `GET /availability` returns opaque time IDs for the whole booking window; the widget groups them into days
  in whatever time zone the visitor picks, so switching zones needs no request.
- `POST /book` accepts requests from your sites and from the function's own `/book` page. A hidden field and a
  minimum form time stop simple bots; the limits cap the rest.
- The owner page is served by the function (strict Content Security Policy, `script-src 'self'`). Sign-in links
  and sessions are 256-bit random tokens; only their SHA-256 hashes are stored, links are used by a conditional
  delete, and the page sends the session as a bearer header (no cookies, so no cross-site request forgery).
- Connected calendars are fetched over HTTPS by `fetch-calendar.mjs`, which refuses private and local addresses
  at connection time, and read by `ical.mjs`, which keeps only start, end and free/busy. Busy periods are cached
  in the table and refreshed when older than 10 minutes, by one request at a time.
- `/feed/<secret>.ics` and `/booking.ics?t=…&k=…` give your calendar app the bookings; both need a secret that
  only you have (the feed link on the owner page, the per-booking key in your booking email).

## Why these pieces

- **Converse API and our own loop, not Bedrock Agents or AgentCore.** The loop is about 200 lines, works
  with any Bedrock model that supports tool use, streams, and adds no charges beyond tokens. Agents for
  Amazon Bedrock (classic) is closed to new customers since 2026-07-30. AgentCore Runtime only accepts
  SigV4 or JWT callers, so anonymous visitors would still need a public front like this one.
- **Lambda function URL, not API Gateway.** It streams the response, costs nothing extra, and needs no
  routing setup. CORS is set on the URL only; the function also rejects unknown origins itself.
- **The profile in the prompt, not a knowledge base.** A portfolio is a few thousand tokens. Putting it in
  the system prompt (cached after the first call in a conversation) is cheaper and more accurate than a
  vector store plus a retrieval call.
- **SNS email, not SES.** Notifications only ever go to you, and SNS email works in every account with no
  domain verification or sandbox. Visitors get their confirmation in the chat, with calendar buttons, so the
  system never sends email to an address a visitor typed.
- **Ceilings in code, not only a billing alarm.** AWS billing data arrives hours late. The DynamoDB
  reservation stops spending before the call that would cross the line.

## What the model can and can't do

| It can | It can't |
|---|---|
| Answer from your profile | See anything outside the profile and the conversation |
| Offer open times computed by code | Invent or convert times (it only copies opaque IDs) |
| Book a time it offered, after the visitor confirms | Book a time it didn't offer, or more than one per conversation |
| Pass a message to you | Email anyone else, or send you more than 30 notifications an hour |
| | Change its rules, read other visitors' chats, or call any AWS API |

A prompt injection can make the model say something silly in that one conversation. It can't reach other
conversations, your account, or anyone's inbox, because every action goes through validated code paths and
the role behind the function can only touch its own table, its own topic and one model.

## Data kept

| What | Where | How long |
|---|---|---|
| Conversation (messages, offered times) | DynamoDB `CONV#…` | 7 days after the last message (setting) |
| Booking (name, email, topic, time) | DynamoDB `BOOKING` | 30 days after the meeting |
| Message to you (name, email, text) | DynamoDB `MESSAGE` | 90 days |
| Visitor counters | DynamoDB `RATE#<hash>` | 2 days; the IP itself is never stored |
| Spend counters | DynamoDB `SPEND` | 40 days (daily), 400 days (monthly) |
| Owner settings (hours, days off, rules) | DynamoDB `CONFIG / AVAILABILITY` | until you reset them or remove the stack |
| Connected calendar addresses | DynamoDB `CONFIG / CALENDARS` | until you disconnect them or remove the stack |
| Busy periods (start and end only) | DynamoDB `BUSY` | replaced on each read; deleted on disconnect |
| Sign-in links and sessions (hashes only) | DynamoDB `OWNER` | 15 minutes and 12 hours |
| Bookings feed secret | DynamoDB `CONFIG / FEED` | until you replace it |
| Logs (no message text, names or emails) | CloudWatch Logs | 14 days |

DynamoDB deletes expired items within a few days of expiry, and reads ignore them immediately.
`manage.sh remove` deletes the table and the log group.
