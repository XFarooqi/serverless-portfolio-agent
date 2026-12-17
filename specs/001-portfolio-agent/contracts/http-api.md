# Contract: HTTP API (Lambda function URL)

Base: `https://<url-id>.lambda-url.<region>.on.aws`. CORS is configured on the function URL only:
`AllowOrigins` = the owner's origins (+ optional test origins), `AllowMethods` = `GET, POST`,
`AllowHeaders` = `content-type`, `MaxAge` = 86400. The function never sets CORS headers itself.

## GET /widget.js

- 200, `content-type: text/javascript; charset=utf-8`, `cache-control: public, max-age=300`.
- Body: `widget/widget.js` with a JSON config injected at the marker `/*__CONFIG__*/null`:
  `{ ownerName, greeting, suggestions[<=3], accent, contactUrl, privacyNote, retentionDays, title }`.
  No secrets, no email addresses.

## GET /health

- 200 `{"ok":true,"paused":false,"model":"<model id>"}`. No model call, no table access.

## POST /chat

Request headers: `content-type: application/json`, `origin` (browser-set).
Request body (max 8 KB):

```json
{
  "conversationId": "3f1c3d1e-8b0a-4c43-9a51-2d3b9f0f6a77",
  "message": "Can we talk next week?",
  "timeZone": "Europe/Berlin",
  "locale": "de-DE",
  "selectedTimeId": "2026-12-21T10:00Z",
  "confirm": "a1b2c3d4"
}
```

- `message`: 1..1000 characters after trimming (required).
- `timeZone`: IANA name accepted by `Intl.DateTimeFormat`; invalid → owner's zone, and the reply says so.
- `locale`: BCP 47 tag up to 35 chars; invalid → `en-US`.
- `selectedTimeId`: optional; must be one the server offered in this conversation, else ignored.
- `confirm`: optional; the ID from a `confirm` card the visitor clicked. When present, the server runs that
  pending booking or message (if the ID matches the conversation's pending proposal and is under 30 minutes
  old) and answers with fixed text. No model call is made.

Pre-checks, in order, each without a model call:
1. Method/path/body size/JSON shape → 400 JSON error.
2. `origin` not in allowed list → 403 JSON error.
3. Paused → stream with a `notice` (`code: "paused"`) and `done`.
4. Visitor rate limits → stream `notice` (`code: "rate_limited"`).
5. Conversation length → stream `notice` (`code: "conversation_full"`).
6. Spend reservation fails → stream `notice` (`code: "budget"`), notify owner once per period.

Response: `200`, `content-type: application/x-ndjson; charset=utf-8`, `cache-control: no-store`. One JSON
object per line:

| `type` | Fields | Meaning |
|---|---|---|
| `start` | `conversationId` | stream opened |
| `text` | `delta` | next piece of the assistant's answer |
| `status` | `label` | short progress note while a tool runs ("Checking open times…") |
| `times` | `times: [{id, label, ownerLabel}]`, `timeZoneLabel` | open times to show as buttons |
| `confirm` | `confirm: {id, kind: "booking"\|"message", title, lines[], button}` | the model proposed an action; the widget shows the details and a button that sends `confirm: id` |
| `booking` | `booking: {timeId, startUtc, endUtc, visitorLabel, ownerLabel, title, meetingLink?, calendar: {google, outlook, ics}}` | booking made after the visitor clicked Confirm |
| `message_sent` | `ok: true` | owner message delivered |
| `notice` | `code`, `text`, `contactUrl?` | non-error stop: `paused`, `rate_limited`, `conversation_full`, `budget` |
| `error` | `code`, `text`, `contactUrl?` | `busy` (throttled/unavailable), `internal` |
| `done` | `usage?` (only with `?debug=1` on local dev) | end of stream |

Guarantees: `start` first and `done` last on every 200 stream; `booking` and `message_sent` are emitted only
after the visitor clicked a `confirm` card and the write succeeded; the model can never book or send by itself.

## Errors outside the stream

`400 {"error":"bad_request"}`, `403 {"error":"origin_not_allowed"}`, `404 {"error":"not_found"}`,
`413 {"error":"too_large"}`. Lambda-level throttling surfaces as HTTP 429 from the function URL; the widget
treats it like `busy`.
