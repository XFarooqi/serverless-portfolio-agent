# Contract: model tools

Revision 2026-12-17 (after the first evaluation): `book_meeting` and `message_owner` only **propose**. They
validate, store a pending proposal on the conversation and emit a `confirm` card. The booking or message
happens only when the visitor clicks the card's button, which sends `confirm: <id>` (see http-api.md). All
three Nova models had booked without confirmation when the rule lived only in the prompt.

Three tools, defined with Converse `toolSpec` (`name`, `description`, `inputSchema.json`). Every argument is
untrusted. Handlers validate first and return `toolResult` content `[{json: {...}}]` with `status: "error"`
on failure, so the model can recover and tell the visitor. Handlers also emit stream events for the widget.

## find_open_times

Description given to the model: "List open meeting times with the site owner. Use when the visitor wants to
meet, talk, have a call or asks about availability for a meeting. Times are already in the visitor's time
zone. Offer only times from this result; never invent or convert times."

Input schema:

```json
{ "type": "object", "properties": {
    "from_date": { "type": "string", "description": "Optional first day to search, YYYY-MM-DD in the visitor's calendar" },
    "part_of_day": { "type": "string", "enum": ["any", "morning", "afternoon"] } },
  "additionalProperties": false }
```

Validation: `from_date` must parse and be within the horizon, else ignored; `part_of_day` defaults to `any`.

Result (`json`): `{ "times": [{ "time_id": "2026-12-21T10:00Z", "visitor_time": "Mon 21 Dec, 11:00",
"owner_time": "Mon 21 Dec, 15:00 (PKT)" }], "visitor_time_zone": "Europe/Berlin (CET)", "meeting_minutes": 30,
"note": "..." }` or `{ "times": [], "note": "No open times in the next 14 days." }`.
Side effects: adds the IDs to the conversation's `offeredTimes`; emits `times`.

## book_meeting

Description: "Book a meeting at one of the times returned by find_open_times. Only call after the visitor
has chosen a time, given their name, a valid email address and a short topic, AND confirmed the booking after
you repeated the time and email back to them."

Input schema:

```json
{ "type": "object", "properties": {
    "time_id": { "type": "string" }, "name": { "type": "string" },
    "email": { "type": "string" }, "topic": { "type": "string" },
    "company": { "type": "string" } },
  "required": ["time_id", "name", "email", "topic"], "additionalProperties": false }
```

Validation (each failure → `status: "error"` with a plain reason):
- `time_id` matches `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$`, was offered in this conversation, and is still open
  under the current rules (recomputed).
- `name` 1..80 chars, no control characters, no URLs; `email` up to 254 chars, one `@`, a dot in the domain,
  no spaces or angle brackets; `topic` 1..300 chars; `company` 0..100 chars.
- Limits: visitor bookings per day, bookings per email per day, one booking per conversation (a repeat for
  the same time returns the existing booking).

Write: conditional put on `SLOT#<time_id>`. Conflict → `status: "error"`, `reason: "taken"`, and fresh
alternatives in the result.

Result: `{ "status": "booked", "visitor_time": "...", "owner_time": "...", "meeting_link": "..." }`.
Side effects: owner notification (SNS); emits `booking` with calendar links and `.ics` text.

## message_owner

Description: "Pass a message from the visitor to the site owner, for example a question you couldn't answer
or a request to get in touch. Needs the visitor's name, email and message. Confirm the email with them first."

Input schema:

```json
{ "type": "object", "properties": {
    "name": { "type": "string" }, "email": { "type": "string" }, "message": { "type": "string" } },
  "required": ["name", "email", "message"], "additionalProperties": false }
```

Validation: as above; `message` 1..1500 chars. Limit: owner messages per visitor per day.
Result: `{ "status": "sent" }`. Side effects: stored item, owner notification, emits `message_sent`.

## Owner notification format (SNS email, plain text)

Subject (≤ 90 chars, no line breaks): `New meeting: <name>, <owner time>` or `Message from <name>`.
Body: who, email, company, topic/message, both times, meeting link, Google Calendar and Outlook URLs, the
conversation ID, a reminder to reply from the owner's own mailbox, and the exact command to free the time
(`./manage.sh cancel <domain> <time-id>`). Fields are `Label: value` lines and each paragraph is one line,
because mail apps show plain text in a proportional font (space-aligned columns broke in the live test).
Visitor text is labelled "in their words (not verified)" and indented. The ceiling email includes
`./manage.sh logs <domain>` and an example `deploy.sh` command with new ceilings.
