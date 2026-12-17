# Booking calendar, owner page and your own calendar

The assistant can book meetings without any chat: visitors pick a day and a time on a calendar, type their
name, email and topic, and press **Confirm booking**. You set your hours on a private owner page, and the
calendar you already use can block times and receive the bookings. None of this calls the AI model, so it
costs no model money and keeps working when the assistant is paused or over its spending ceiling.

![The booking calendar: a month view with open days highlighted, and the selected day's times](screenshots/calendar-book.png)

## The booking link

After `./deploy.sh` the script prints two addresses:

```
Your booking calendar link (for your email signature or social profiles):  https://<id>.lambda-url.us-east-1.on.aws/book
Your owner page (hours, days off, your calendar, bookings):                  https://<id>.lambda-url.us-east-1.on.aws/owner
```

The `/book` address works as it is: share it in your email signature, on LinkedIn, in a reply to a client. To
use your own domain instead (for example `example.com/book/`), upload this page as `book/index.html` to your
site, with your function's address in it:

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Book a call</title>
</head>
<body>
  <div data-portfolio-calendar></div>
  <script src="https://<id>.lambda-url.us-east-1.on.aws/widget.js" data-chat="off" defer></script>
</body>
</html>
```

`data-chat="off"` leaves out the chat button on that page, and `data-theme="dark"` keeps the calendar dark on a
dark site whatever the visitor's own setting is. If your page has its own heading, add `data-heading="off"` to the
`<div>` so the calendar doesn't repeat it (screen readers still get it). The page must be on one of the site
addresses you deployed with, or the booking request is refused.

Then add its address to `profile.md` as `booking_page: https://example.com/book/`. The owner page shares that link
instead of the function's `/book` address, and so does the email draft you get when you cancel a booking.

## The calendar on any page

On a page that already has the assistant's `<script>` line, add an empty element where the calendar should go:

```html
<div data-portfolio-calendar></div>
```

The script fills it in, keeps its styles to itself, follows light and dark mode, and fits a phone screen. It
works in single-page apps too: the element is picked up when it appears. Inside the chat panel, **Pick a time**
opens the same calendar, and **More times** under the assistant's time buttons opens it on that day.

What visitors see:

- Days with open times are highlighted; the rest are greyed out. Times are shown in the visitor's own time zone,
  which they can change.
- A time disappears for everyone as soon as someone books it. If two people press Confirm on the same time, one
  gets it and the other sees the calendar again with a short explanation.
- The same protections as chat bookings apply: 2 bookings per visitor (internet address) per day, 1 per email
  address per day, 10 new bookings a day in total (`LIMIT_BOOKINGS_PER_DAY_TOTAL`), a hidden field that catches
  simple bots, and the function re-checks the time before it books. A booking you cancel (owner page or
  `./manage.sh cancel`) stops counting toward these limits, and so does an attempt that was refused. When a limit
  is reached, the visitor is told which one. Visitors never receive email from the system; you do (with Google
  Calendar connected, Google sends them its invitation).

## The owner page

![The owner page, Overview tab: status tiles, upcoming calls with Join and Cancel, the booking link](screenshots/owner-page.png)


Open `https://<id>.lambda-url.us-east-1.on.aws/owner` and press **Email me a sign-in link**. The link goes to
the address that receives your booking emails, works once, and expires after 15 minutes. Open it and press
**Sign in**. (That button is there because some mail systems open links automatically to scan them; without it,
the scan would use up your link.) You stay signed in on that browser for up to 12 hours; **Sign out
everywhere** ends every session.

Anyone can press the button, but only your inbox gets the link, at most 3 times an hour and 10 times a day, and
the page shows the same message either way. "Keep me signed in on this device" (on by default) makes it 30 days
instead of 12 hours. No email handy? From CloudShell:

```bash
./manage.sh owner-link example.com
```

The page has four tabs (the address bar remembers which, for example `/owner#availability`):

- **Overview**: status tiles (upcoming calls, bookings open or off, Google Calendar, assistant), your upcoming
  calls with **Join** and **Cancel**, and your booking link to copy. Cancelling frees the time and gives you a
  ready-made email to the visitor in your own mail app, with your booking link so they can pick a new time.
- **Availability**: weekly hours (each day on or off, up to six time ranges, **Copy Monday to Tue-Fri**), booking
  rules (time zone, call length, break between calls, minimum notice, how far ahead, calls per day, and whether
  visitors can book at all), days off (tap dates, or block a longer stretch), and beside them the next 7 days as
  visitors will see them, updated as you edit. **Save changes** appears at the bottom after any edit; visitors
  see the change within a minute, with no redeploy. Bookings that fall outside new hours stay booked and are
  marked.
- **Calendar**: the meeting link, Google Calendar, other calendars by iCal address, and the private link that
  puts your bookings into any calendar app.
- **Assistant**: pause or resume the chat, the estimated model spend against your ceilings, and how to show the
  calendar on your own pages.

`profile.md` still sets the starting hours. Once you save on the owner page, the page's values win, and
redeploying doesn't undo them. **Go back to the profile.md values** returns to the file.

## Your own calendar blocks times

Connect up to three calendars by pasting their private iCal (ICS) addresses under **Your calendars**. The
function reads the address when you connect it and again whenever its copy is older than 10 minutes (**Refresh
now** reads it at once). Events marked busy hide the meeting times they overlap, plus your break between
meetings. Events marked free, cancelled events and zero-length reminders don't. All-day busy events block the
whole day.

Only start and end times are kept. Titles, descriptions, people and places are thrown away while the file is
read and are never stored or logged. The address itself is a secret: it is stored only in your deployment's
table, never shown in full again, and never sent to visitors. If a calendar can't be read, the last good copy
keeps blocking times, the owner page shows the error, and you get at most one email a day about it once it has
failed for an hour.

Where to find the address (checked against each provider's help pages on 2026-12-17):

- **Google Calendar** (on a computer): Settings > Settings > your calendar under "Settings for my calendars" >
  Integrate calendar > **Secret address in iCal format**. Google says not to share it, and **Reset** gives you a
  new one. Work or school accounts may not show it if the administrator doesn't allow sharing.
  ([Google help](https://support.google.com/calendar/answer/37648))
- **Outlook** (Microsoft 365 on the web, Outlook.com, new Outlook for Windows): Settings > Calendar > Shared
  calendars > **Publish a calendar**, choose the calendar and **Can view when I'm busy**, Publish, then copy the
  **ICS** link. Unpublish stops it. Organisations can turn publishing off.
  ([Microsoft help](https://support.microsoft.com/en-us/office/share-your-calendar-in-outlook-on-the-web-7ecef8ae-139c-40d9-bae2-a23977ee58d5))
- **Apple iCloud**: the calendar's info or share button > turn on **Public Calendar** > copy the link. Anyone who
  has that link can see the calendar; Apple has no busy-only option, so keep meetings you'd rather not expose
  in a calendar you don't connect. `webcal://` links are fine.
  ([Apple help](https://support.apple.com/guide/icloud/share-a-calendar-mm6b1a9479/icloud))

What the reader understands: recurring events (daily, weekly, monthly, yearly, including "first Tuesday" and
"last Friday" patterns), moved and cancelled occurrences, extra and excluded dates, time zones written as IANA
names (Google, Apple), Windows names (Outlook) or custom blocks in the file, and Microsoft's free/busy status.
Rules it doesn't understand (for example events repeating every hour) still block their first occurrence, and
the owner page tells you how many such events it found. The details are in
[specs/002-booking-calendar/contracts/ical-support.md](../specs/002-booking-calendar/contracts/ical-support.md).

The function fetches only `https://` addresses on the standard port, refuses anything that resolves to a
private or local network address, stops after 8 seconds or 5 MB, and never returns the file's contents to
anyone.

## The meeting link

Each booking can carry a link for the call itself. Choose it in `profile.md` or on the owner page (**Meeting rules >
Meeting link**):

- `meeting_link: jitsi` (the default in the example profile): every booking gets its own room on
  [Jitsi Meet](https://meet.jit.si), the free, open-source video service, at an address like
  `https://meet.jit.si/SamRivera-k7x2m9q4w1zb`. Nothing is set up in advance and no API or key is involved: a Jitsi room
  exists as soon as someone opens its address, and the long random name keeps strangers out. Since August 2023 the
  person who starts a meeting on meet.jit.si signs in with a Google, GitHub or Facebook account (or waits for a
  moderator); the visitor needs no account ([Jitsi's announcement](https://jitsi.org/blog/authentication-on-meet-jit-si/),
  [handbook](https://jitsi.github.io/handbook/docs/user-guide/user-guide-start-a-jitsi-meeting)). So at the meeting time,
  open the link from your booking email, sign in, and the visitor joins.
- `meeting_link: https://…`: the same link in every booking, for example your Zoom personal meeting room, a Google Meet
  or Microsoft Teams link you keep for calls. Use a link you can open any time.
- No `meeting_link` (or "No link" on the owner page): bookings tell the visitor you will email a link.

The link goes into the visitor's confirmation and calendar entry, your booking email, the calendar file and the
bookings feed. It is decided when the booking is made, so changing the setting later doesn't change existing bookings.

## Google Calendar: real invitations and Google Meet links

Connect Google Calendar on the owner page (**Google Calendar** section) and every booking becomes a real meeting:

- an event in your Google Calendar at the booked time, with a **Google Meet link**;
- **Google emails the visitor an invitation** (Accept, Decline, add to their calendar), and the confirmation on your site
  shows the same Meet link;
- your Google Calendar's busy times hide matching meeting times (Google free/busy, read at most once a minute), with no
  secret iCal address needed;
- cancelling a booking on the owner page cancels the event, and Google tells the visitor.

The invitation's title is your name, the visitor's name and the length; what the visitor wrote (the topic) goes only to
you. Bookings are saved before Google is asked, so if Google is slow or refuses, the booking still stands, the meeting
link falls back to your meeting-link setting (by default a Jitsi room), and your booking email says why.

One-time setup (about 10 minutes, free), shown step by step on the owner page with direct links:

1. Create a Google Cloud project with your Google account, and turn on the **Google Calendar API**.
2. In **Google Auth platform > Branding**, name the app and give your email; in **Audience**, keep "External" and press
   **Publish app**. Google documents that apps left in "Testing" get refresh tokens that expire after 7 days
   ([Google](https://developers.google.com/identity/protocols/oauth2)).
3. In **Clients**, create a **Web application** client and add the redirect address the owner page shows
   (`https://<function-url>/owner/google/callback`; `deploy.sh` prints it too). Copy the client ID and secret.
4. Paste them on the owner page and press **Connect**. Google shows its "unverified app" screen, because the app is
   yours and wasn't sent to Google for review; choose Advanced, continue, and allow every item. Unverified apps are
   limited to 100 users ([Google](https://support.google.com/cloud/answer/7454865)); you are one.

The function asks for four permissions: your email address (to show "Connected as…"), seeing and editing events, and
seeing your free/busy times. The client secret and Google's access live only in your deployment's table; they never
reach the browser, logs or emails. **Disconnect** revokes the access at Google and deletes them. Google accepts the
function's address as a redirect because `lambda-url.<region>.on.aws` is on the
[Public Suffix List](https://publicsuffix.org/list/public_suffix_list.dat).

Not covered: Microsoft 365/Outlook calendar API (use the iCal connection and the meeting-link setting).

## Your emails from your own domain

With `NOTIFY_FROM="Website assistant <assistant@example.com>" ./deploy.sh example.com`, sign-in links and booking
emails come from your domain through Amazon SES (set up in part 2 of the series) as formatted emails with buttons,
instead of plain AWS notification emails, and there is no "Confirm subscription" email. The function may send only from
that address and only to your notification address. SES costs $0.10 per 1,000 emails. `NOTIFY_FROM=off` goes back.

## The short address on your site

Upload a page like this as `owner/index.html` on your site, so `example.com/owner` opens your owner page:

```html
<meta name="robots" content="noindex">
<meta http-equiv="refresh" content="0; url=https://<function-url>/owner">
<a href="https://<function-url>/owner">Open the owner page</a>
```

Sign-in lasts 30 days on a device when "Keep me signed in" is ticked (the default), otherwise 12 hours.
**Sign out everywhere** ends every session.

## Bookings in your calendar app

Each booking email has three ways to add the meeting at once: a **calendar file** link (Apple Calendar, Outlook,
any app), Google and Outlook links. The email also links to your owner page.

To have new bookings appear without clicking anything, add your private bookings link (owner page, **Bookings in
your calendar app**) to your calendar app once:

- Google Calendar (on a computer): next to Other calendars, **+** > **From URL**.
  ([Google help](https://support.google.com/calendar/answer/37100))
- Apple Calendar on a Mac: File > **New Calendar Subscription**. On iPhone: Calendar > Calendars > Add Calendar >
  **Add Subscription Calendar**. ([Mac](https://support.apple.com/guide/calendar/icl1022/mac),
  [iPhone](https://support.apple.com/en-us/102301))
- Outlook on the web: Add calendar > **Subscribe from web**.
  ([Microsoft help](https://support.microsoft.com/en-us/office/import-or-subscribe-to-a-calendar-in-outlook-com-or-outlook-on-the-web-cff1429c-5af6-41ec-a5b4-74f2c278e98c))

The link lists bookings from 30 days ago onwards, with each visitor's name, email, company and topic, so treat it
like a password. Your calendar app decides when to read it again: Microsoft says Outlook updates roughly every 3
to 6 hours and can take more than 24; Google and Apple don't publish a figure. The link in each booking email is
the immediate route. If the bookings link leaks, **Replace this link** on the owner page stops the old one at once.

## Cost

No model calls. A calendar view is one short Lambda run and one DynamoDB query; a booking adds a few writes and
one email to you. At 300 calendar views and 20 bookings a month that is well under one cent at AWS's published
prices (working in [cost.md](cost.md)). Reading a connected calendar adds at most one fetch per calendar per
10 minutes while visitors are looking.

## Removing it

`./manage.sh remove example.com` deletes the calendar settings, connected calendar addresses, busy periods,
sessions and bookings with the rest of the table. Remove the bookings subscription from your calendar app and the
`/book` page from your site yourself.
