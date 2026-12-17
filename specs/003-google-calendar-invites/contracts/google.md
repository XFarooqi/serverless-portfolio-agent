# Contract: Google Calendar connection

## Owner API (signed-in, same rules as contracts in 002)

| Route | Body | Response |
|---|---|---|
| `/owner/api/google/start` | `{"clientId","clientSecret"}` | `{"authUrl"}` or `400 {"error"}`; stores `OWNER/GSTATE#sha256(state)` for 15 min |
| `/owner/api/google/settings` | `{"busy": bool, "invites": bool}` | `{"google": status}` |
| `/owner/api/google/disconnect` | `{}` | `{"google": status}` (revokes at Google, deletes credentials) |

`state` (in `/owner/api/state`) gains `google`: `{ connected, email, clientIdMasked, busy, invites, error, errorSince,
redirectUri }`. `clientSecret` and tokens are never returned.

## Callback

`GET /owner/google/callback?code=…&state=…` (or `error=…`). Takes the state item (single use, unexpired); exchanges the
code at `https://oauth2.googleapis.com/token` with the stored client details and the same redirect URI; reads the email
from the ID token; stores `CONFIG/GOOGLE`; answers `302 Location: /owner#google=connected` or
`/owner#google=error&reason=<code>` (codes: `denied`, `state`, `exchange`, `no_refresh_token`). The page shows a plain
message for each.

## Booking hook

After the booking's conditional put succeeds and `invites` is on:
`POST https://www.googleapis.com/calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all`

```json
{
  "summary": "Abdul Raheem and Lee Park: 30-minute call",
  "description": "Booked through abdulraheem.cv.",
  "start": { "dateTime": "2027-02-04T10:00:00.000Z" },
  "end": { "dateTime": "2027-02-04T10:30:00.000Z" },
  "attendees": [{ "email": "lee@example.org", "displayName": "Lee Park" }],
  "conferenceData": { "createRequest": { "requestId": "<calKey>", "conferenceSolutionKey": { "type": "hangoutsMeet" } } },
  "guestsCanInviteOthers": false,
  "guestsCanSeeOtherGuests": false
}
```

The meeting link is `hangoutLink` (else the first `video` entry point). The booking item gets `googleEventId` and
`meetingLink`. Any failure (timeout 6 s, HTTP error, missing link) keeps the booking, uses the Jitsi fallback when the
owner's meeting setting allows, and adds a line to the owner email.

## Free/busy

`POST https://www.googleapis.com/calendar/v3/freeBusy` `{ timeMin, timeMax, items: [{ id: "primary" }] }`; busy ranges
become busy periods; cached 60 s in memory; last good answer on failure.

## Tokens

Access tokens from `grant_type=refresh_token` are cached in memory until 60 s before expiry. `invalid_grant` marks the
connection `reconnect needed` and emails the owner at most once a day.
