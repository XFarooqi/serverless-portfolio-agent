# Quickstart: validating the booking calendar

## Local, no AWS

```bash
npm test
node scripts/dev-server.mjs --mock
```

- `http://localhost:8787/` shows the demo page with the chat button and an inline calendar.
- `http://localhost:8787/book` is the shareable page. Pick a day, a time, fill the form, Confirm. The owner
  email (with the calendar-file link) prints in the terminal.
- `http://localhost:8787/owner`: press "Email me a sign-in link"; the link prints in the terminal. Open it, press
  Sign in, change hours, block a date, save, and reload `/book` in another tab.
- Calendar connection locally: `node scripts/dev-server.mjs --mock --calendar-fixtures` serves
  `test/fixtures/ical/*.ics` at `https://localhost`-style test addresses through the fetch stub; connect one on the
  owner page and check the busy times disappear from `/book`.

Expected: every scenario in spec.md User Stories 1, 2, 4 and 5 works; Story 3 works against the fixtures.

## Browser checks

```bash
node scripts/live-test/browser-check.cjs http://localhost:8787
```

Checks keyboard-only booking, the 360 px layout of `/book` and `/owner`, hostile text in names and topics, and
saves screenshots to `docs/screenshots/`.

## Live run (portfolio account, temporary IAM user)

Follow `docs/live-test.md`, plus:

1. Deploy, confirm the SNS subscription, open `<URL>/book`, book a time from a browser set to another time zone.
2. Check the owner email has the calendar-file link and the owner-page link; open the calendar-file link.
3. Request a sign-in link from `<URL>/owner`; check it arrives; sign in; change Friday's hours; block a date;
   confirm the change on `/book` within a minute.
4. Connect a test calendar (a published test `.ics` file on the temporary demo site) and check its busy events
   disappear from `/book`; break the address and check the owner page shows the error.
5. Subscribe to the bookings feed from a calendar app if one is available on the test machine; otherwise fetch it
   and validate the file.
6. Fire 20 simultaneous `POST /book` for one time (scripts/live-test/drive.mjs); exactly one succeeds.
7. Run the booking cases of the evaluation set against the default model.
8. Remove everything and verify with the tag search, as in feature 001.

Record results in `docs/deployment-record.md`.
