# Feature Specification: Booking calendar, owner page and calendar connection

**Feature Branch**: `002-booking-calendar`

**Created**: 2026-12-17

**Status**: Draft

**Input**: User description: "Next build a calendar link on the website or in the email, where I can define my
calendar or the time I am available. Make it visually appealing as well as simple to select a time, so that once
someone selects a time to book a meeting, that time is reflected there as well. We also have to push this work
along with our current Bedrock work. Think out loud about how a person can update the calendar, and from where."

## Clarifications

### Session 2026-12-17

- Q: Where does the site owner set available hours, block days off, and see or cancel bookings? → A: A private
  owner page served by the deployment. The owner signs in with a one-time link emailed to the address that
  already receives booking notifications (valid 15 minutes, single use). The profile file keeps providing the
  starting values. A command-line sign-in link exists as a fallback.
- Q: Should the booking calendar connect to the owner's existing calendar (Google, Outlook, Apple)? → A: Both
  ways. The owner's other events block times (read from the calendar's private iCal address, start and end times
  only), and bookings appear in the owner's calendar through a private subscription link plus links in the
  booking email.
- Q: How is the work published? → A: A public GitHub repository `XFarooqi/serverless-portfolio-agent`, pushed
  after the calendar passes its tests, with tag `v1.0.0` at the commit the part 3 post describes and `v1.1.0`
  for the calendar. The owner creates the empty repository on github.com; nothing is pushed before that.
- Q: How is it tested? → A: Deploy to the owner's AWS account with a temporary IAM user, test end to end, then
  delete everything, as in feature 001. The live site is not changed.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A visitor picks a time on a calendar and books it (Priority: P1)

A potential client clicks "Book a call" on the owner's site, or a link in the owner's email signature. A
calendar opens on the current month. Days with open times stand out; the rest are greyed. The visitor taps a
day and sees that day's open times in their own time zone, taps one, types their name, email and what they want
to talk about, and presses Confirm. The confirmation shows the time in both time zones, the meeting link if the
owner set one, and buttons to add it to Google Calendar, Outlook or any calendar app. The time is gone for the
next visitor. No AI is involved, so it costs nothing and works even when the assistant is paused or over budget.

**Why this priority**: It is the "calendar link" the user asked for, and the most direct way for a client to
book. It works on its own with the availability rules feature 001 already has.

**Independent Test**: With hours set to weekdays 10:00 to 16:00 in the owner's time zone, open the shareable
calendar link in a browser set to another time zone, book a time, and check that the times shown are correct
local times, the owner's email arrives with both times, and a second browser no longer sees that time.

**Acceptance Scenarios**:

1. **Given** the owner's availability, **When** a visitor opens the calendar, **Then** only days inside the
   booking window with at least one open time can be selected, and the first such day is preselected.
2. **Given** a visitor in another time zone, **When** they select a day, **Then** the times are listed in the
   visitor's detected time zone, the zone is named, and the visitor can switch to another zone.
3. **Given** a visitor has chosen a time, **When** they haven't pressed Confirm with a valid name, email and
   topic, **Then** nothing is booked.
4. **Given** two visitors confirm the same time at the same moment (from the calendar, the chat, or both),
   **When** both requests arrive, **Then** exactly one booking is made and the other visitor sees the calendar
   refreshed with that time gone and a short explanation.
5. **Given** a booking succeeds, **When** the visitor looks at the page, **Then** they see the confirmation with
   add-to-calendar options, and the owner is emailed within one minute.
6. **Given** the assistant is paused or its spending ceiling is reached, **When** a visitor uses the calendar,
   **Then** booking still works. **Given** the owner has switched bookings off, **Then** the calendar says so and
   shows the owner's contact link.
7. **Given** the visitor reaches the per-visitor or per-email booking limit, **When** they confirm, **Then**
   nothing is booked and they are told why and how else to reach the owner.

---

### User Story 2 - The owner changes their hours from a phone (Priority: P1)

The owner opens their owner page, presses "Email me a sign-in link", opens the email on their phone and presses
Sign in. They see their week: Monday to Friday 10:00 to 16:00. They split Friday into 09:00 to 12:00, copy
Monday's hours to Tuesday to Thursday, tap three dates next month to block them for a holiday, and save. A
preview shows what visitors will see for the next 7 days. Within a minute the calendar and the chat offer the
new times, with no redeploy.

**Why this priority**: The user asked where and how a person updates their availability. Editing a text file
and redeploying from a terminal is fine once, but not for "I'm ill tomorrow".

**Independent Test**: Sign in from an emailed link on a 360-pixel-wide screen, change one day's ranges and block
one date, save, then open the visitor calendar in another browser and check the change within a minute.

**Acceptance Scenarios**:

1. **Given** the owner is not signed in, **When** anyone opens the owner page, **Then** it shows only a sign-in
   button and no data.
2. **Given** anyone presses "Email me a sign-in link", **When** the request is accepted, **Then** the link goes
   only to the owner's notification address, and the page shows the same message whether or not an email was
   sent (for example because the request limit was reached).
3. **Given** a sign-in link, **When** it is opened after 15 minutes, a second time, or with a changed token,
   **Then** sign-in fails with a message to request a new link.
4. **Given** a mail scanner opens the link before the owner does, **When** the owner opens it, **Then** sign-in
   still works, because sign-in requires pressing a button on the page.
5. **Given** the owner is signed in, **When** they set several time ranges on a weekday, block dates, change
   meeting length, buffer, notice, booking window or daily maximum, and save, **Then** visitors see the result
   within one minute and redeploying later does not undo it.
6. **Given** existing bookings fall outside the new hours, **When** the owner saves, **Then** the bookings stay,
   and the page lists them as outside the hours so the owner can decide.
7. **Given** the owner has no access to their email, **When** they run the documented command with AWS access,
   **Then** they get a working sign-in link.

---

### User Story 3 - The owner's other meetings block times automatically (Priority: P2)

The owner already keeps their life in Google Calendar (or Outlook, or Apple). On the owner page they paste the
calendar's private iCal address and press Test. The page answers "Found 23 busy times in the next 14 days". From
then on, a dentist appointment or a recurring Tuesday stand-up in that calendar hides the overlapping times from
visitors, without the owner touching the owner page again.

**Why this priority**: The user asked to "define my calendar". It removes the main source of clashes, but the
booking calendar is useful without it.

**Independent Test**: Connect a test calendar file containing a one-off event, a weekly recurring event with one
cancelled occurrence, an all-day event marked busy, an all-day event marked free and an event in another time
zone; check that exactly the busy periods are hidden in the visitor calendar.

**Acceptance Scenarios**:

1. **Given** a connected calendar with a busy event overlapping an open time, **When** a visitor views that day,
   **Then** the overlapping times (including the buffer) are not offered, and nothing tells the visitor why.
2. **Given** events marked free or cancelled, **When** open times are computed, **Then** they don't block.
3. **Given** a recurring event with exceptions (one occurrence moved, one cancelled), **When** open times are
   computed, **Then** the moved occurrence blocks its new time, the cancelled one blocks nothing.
4. **Given** the owner adds an event in their calendar, **When** at most 10 minutes pass (or the owner presses
   Refresh now), **Then** the time is no longer offered.
5. **Given** the calendar can't be read (wrong link, timeout, too large), **When** open times are computed,
   **Then** the last good copy is used, the owner page shows the problem and when it last worked, and the owner
   gets at most one email a day about it while it keeps failing.
6. **Given** any calendar contents, **When** they are read, **Then** only start, end and free/busy status are
   kept; titles, descriptions, attendees and locations are never stored, logged or shown.

---

### User Story 4 - Bookings show up in the owner's calendar and on the owner page (Priority: P2)

When a visitor books, the owner's email has a one-click "add to calendar" link next to the Google and Outlook
links, and a link to the owner page. The owner has also added a private bookings link to their calendar app once,
so new bookings appear there on their own. On the owner page they see upcoming bookings and can cancel one: the
time frees up and the page opens a ready-to-send email to the visitor in the owner's own mail app.

**Why this priority**: "That time got reflected there as well": the booking has to show up where the owner
looks, not only in an email.

**Independent Test**: Book a time, open the add-to-calendar link from the owner email, subscribe to the bookings
link in a calendar app, then cancel the booking on the owner page and check that the time is offered again.

**Acceptance Scenarios**:

1. **Given** a new booking, **When** the owner opens the link in the notification email, **Then** their device
   offers to add a calendar entry with the visitor's name, email, topic and the meeting link.
2. **Given** the owner subscribed to the bookings link, **When** their calendar app next refreshes, **Then** new
   bookings appear and cancelled ones disappear.
3. **Given** the bookings link leaked, **When** the owner replaces it on the owner page, **Then** the old link
   stops working immediately.
4. **Given** upcoming bookings, **When** the owner cancels one, **Then** the time is offered to visitors again,
   and the owner gets a prepared email to the visitor; the system itself never emails the visitor.

---

### User Story 5 - The chat and the calendar work together (Priority: P3)

In the chat panel a "Pick a time" button opens the same calendar. When the assistant offers times as buttons, a
"More times" button opens the calendar too. A booking made either way blocks the time for both.

**Why this priority**: The chat already books; this only connects the two views.

**Independent Test**: Ask the assistant for a call, press "More times", book in the calendar, then ask the
assistant again and check that the booked time is not offered.

**Acceptance Scenarios**:

1. **Given** bookings are on, **When** a visitor opens the chat panel, **Then** a "Pick a time" button opens the
   calendar inside the panel and a back button returns to the conversation.
2. **Given** the assistant has shown time buttons, **When** the visitor presses "More times", **Then** the
   calendar opens on the day of the first offered time.

---

### Edge Cases

- Clocks change in the owner's or the visitor's time zone inside the booking window: no time is offered twice,
  no time is offered that doesn't exist on the wall clock, and labels show the right offset.
- A visitor in a zone far from the owner's sees one owner day split across two of their own days; each day lists
  its own times.
- The owner removes all hours, or every day in the window is blocked or busy: the calendar says there are no
  open times in the next N days and shows the contact link.
- The owner is signed in on two devices and saves different hours: the later save wins, and the page that saved
  earlier shows the newer values after its next load.
- The owner's session expires while editing: the save fails with "signed out", and the unsaved values stay on the
  page so the owner can sign in again in another tab and retry.
- A busy event that starts before the window and ends inside it, an event lasting several days, and an event
  without an end are handled (blocks from start to end; no end means the default length for that kind of event).
- A connected calendar file of many years of history: only events that can overlap the booking window count,
  and files above the size limit are refused with a clear message.
- A booking the owner also added to their main calendar (through the email link) shows up as busy in the
  connected calendar: it blocks the same time it already blocks, nothing breaks.
- A visitor keeps the calendar open for an hour: times are checked again at Confirm; a taken time returns the
  visitor to the refreshed day.
- Someone presses "Email me a sign-in link" many times: emails stop at the limit; the page response is the same.
- The owner unsubscribes from the notification emails by accident: sign-in emails stop too; the command-line
  sign-in still works, and the docs say how to resubscribe.

## Requirements *(mandatory)*

### Functional Requirements

**Visitor booking calendar**

- **FR-001**: The calendar MUST show the booking window as a month view in which days with at least one open time
  are visibly selectable and all other days are visibly unavailable; it MUST allow moving between months that
  overlap the window.
- **FR-002**: Selecting a day MUST list its open start times in the visitor's detected time zone, naming the zone,
  with a way to choose another time zone.
- **FR-003**: Choosing a time MUST ask for name, email and topic (company optional), show a summary, and book only
  when the visitor presses Confirm.
- **FR-004**: The confirmation MUST show the date and time in the visitor's and the owner's time zones, the meeting
  length, the meeting link if set, and options to add the meeting to Google Calendar, Outlook and other calendar
  apps (a calendar file).
- **FR-005**: Calendar bookings MUST follow the same rules and protections as chat bookings: the time is checked
  again at Confirm, one time can be booked only once under simultaneous requests and retries, per-visitor and
  per-email limits apply, and a field hidden from people catches simple bots. Nothing a visitor types is ever
  sent to an address the visitor supplied.
- **FR-006**: Booking through the calendar MUST NOT use the AI model, and MUST keep working while the assistant is
  paused or over its spending ceiling. When the owner switches bookings off, the calendar MUST say so and show
  the owner's contact link.
- **FR-007**: With the existing one-line embed, the calendar MUST be available (a) inline in any element the owner
  marks on a page, (b) as a full page at a shareable address served by the deployment, which needs no hosting by
  the owner, and (c) from the chat panel ("Pick a time", and "More times" under offered time buttons).
- **FR-008**: The owner MUST be able to host the shareable page at their own address (for example
  `example.com/book/`) by uploading a small page given in the docs.
- **FR-009**: The calendar MUST be usable with keyboard alone and with screen readers, follow the visitor's light
  or dark preference, respect reduced motion, fit a 360-pixel-wide screen, use the owner's accent color, and not
  change the host page's look or behaviour.
- **FR-010**: A time MUST disappear from the calendar and the chat for every later request once its booking is
  confirmed, and owner changes MUST reach visitors within one minute.

**Owner page and sign-in**

- **FR-011**: The deployment MUST serve an owner page at a fixed address that shows nothing but sign-in until the
  owner is signed in.
- **FR-012**: Sign-in MUST use a one-time link sent only to the owner's notification address. The link MUST expire
  after 15 minutes, work once, and complete only when the owner presses a button on the page. A session MUST last
  at most 12 hours and end on sign-out.
- **FR-013**: Sign-in link requests MUST be limited (defaults: 3 per hour, 10 per day), and the response MUST be the
  same whether or not an email was sent.
- **FR-014**: The owner MUST be able to get a sign-in link with one command using their AWS access, without email.
- **FR-015**: Signed in, the owner MUST be able to set for each weekday zero or more time ranges, copy one day's
  ranges to other days, and set the time zone, meeting length, buffer, minimum notice, booking window, maximum
  meetings per day and whether bookings are on.
- **FR-016**: The owner MUST be able to block and unblock single dates and date ranges by selecting them on a month
  view.
- **FR-017**: Before saving, the page MUST preview the open times visitors would see in the next 7 days, and after
  saving it MUST list upcoming bookings that fall outside the new hours. Saving MUST never delete bookings.
- **FR-018**: Saved settings MUST apply to the calendar and the chat within one minute without redeploying. The
  profile file's values MUST remain the starting point, redeploying MUST NOT overwrite settings saved on the page,
  and the owner MUST be able to return to the file's values.
- **FR-019**: The owner page MUST list upcoming bookings (time in the owner's zone, name, email, company, topic, and
  whether booked in the calendar or the chat) and let the owner cancel one, which frees the time and opens a
  prepared email to the visitor in the owner's own mail app.
- **FR-020**: The owner page MUST show whether the assistant is paused and the estimated spend today and this month
  against the ceilings, and let the owner pause and resume it.
- **FR-021**: The owner page MUST be usable on a 360-pixel-wide screen and with keyboard alone.
- **FR-022**: Every owner action MUST require a valid session; requests without one MUST get no data.

**Connection to the owner's calendar**

- **FR-023**: The owner MUST be able to connect up to 3 calendars by pasting their private iCal addresses, test each
  (showing the number of busy times found in the booking window and how many events couldn't be read), and
  disconnect them.
- **FR-024**: Busy periods from connected calendars, widened by the buffer, MUST hide every overlapping open time.
  Events marked free or cancelled MUST NOT block; tentative events MUST block; all-day busy events MUST block the
  whole day in the owner's time zone; recurring events, moved and cancelled occurrences, and time zones in the
  file MUST be honoured.
- **FR-025**: Only start time, end time and free/busy status MUST be used. Titles, descriptions, attendees and
  locations MUST NOT be stored, logged or shown. The calendar addresses are secrets: shown masked after saving,
  never logged, never sent to visitors.
- **FR-026**: Connected calendars MUST be read again at most every 10 minutes when needed, and the owner MUST be able
  to force a refresh.
- **FR-027**: When a calendar can't be read, the last successful read MUST be used (hours alone if there has never
  been one), the owner page MUST show the error and the time of the last good read, and the owner MUST be emailed
  at most once a day while it keeps failing.
- **FR-028**: The system MUST refuse calendar addresses that aren't https, point to private or local network
  addresses, or return more than the size limit (default 5 MB), with a clear message.
- **FR-029**: The owner MUST get a private bookings subscription link listing upcoming bookings and those of the
  last 30 days, usable in Google Calendar, Apple Calendar and Outlook, and MUST be able to replace it, which stops
  the old link at once.
- **FR-030**: The owner's booking email MUST include a one-click link to a calendar file for that booking, next to
  the existing Google and Outlook links, and a link to the owner page.

**Documentation and release**

- **FR-031**: The README and docs MUST explain the calendar (embed, shareable link, own-domain page), the owner page
  and sign-in, connecting Google, Outlook and Apple calendars step by step (with what each provider's link exposes),
  privacy, and the added cost. Existing files of the part 3 post MUST NOT be changed.
- **FR-032**: After the tests pass, the repository MUST be pushed to the public GitHub repository
  `XFarooqi/serverless-portfolio-agent` with tags `v1.0.0` (the commit the part 3 post describes) and `v1.1.0`
  (this feature), with the owner as the only author.

### Key Entities

- **Availability settings**: owner time zone; for each weekday a list of time ranges; meeting length, buffer,
  minimum notice, booking window, maximum per day; bookings on or off; where the values came from (profile file or
  owner page) and when they were last saved.
- **Blocked date**: a date or date range in the owner's time zone with no meetings, optionally with a private note.
- **Connected calendar**: a secret iCal address, a label, its status (last good read, last error) and the busy
  periods from the last good read.
- **Busy period**: start and end only.
- **Sign-in link**: one-time, expires after 15 minutes.
- **Owner session**: expires after at most 12 hours or at sign-out.
- **Bookings subscription link**: a secret that can be replaced.
- **Booking** (from feature 001): gains how it was made (calendar or chat) and a private link to its calendar file.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A first-time visitor goes from opening the shareable link to a confirmed booking in under one minute,
  on a desktop browser and on a 360-pixel-wide phone screen, with four choices plus typing their details.
- **SC-002**: The owner signs in from an emailed link, changes a day's hours and blocks a date in under two minutes
  on a phone, and visitors see the change within one minute.
- **SC-003**: With a connected calendar, a newly added busy event stops being offered within 10 minutes, or
  immediately after Refresh now.
- **SC-004**: Twenty simultaneous attempts on one time, mixed between calendar and chat, produce exactly one booking.
- **SC-005**: Every busy period in the test calendar set (Google, Outlook and Apple style files, with recurring
  events, exceptions, all-day events and clock changes) is computed exactly right.
- **SC-006**: Booking through the calendar adds no AI cost, and at 300 calendar views and 20 bookings a month the
  added AWS cost is under one cent a month from AWS's published prices.
- **SC-007**: No owner data or action is reachable without a valid session: tests cover every owner request with no
  session, an expired one, a reused sign-in link and a tampered one.
- **SC-008**: A booking appears in the owner's calendar app within one click from the notification email.

## Assumptions

- One owner per deployment. Sign-in emails go to every address subscribed to the deployment's notification topic,
  which is normally just the owner's.
- The owner's calendar provider can give a private or published iCal address (Google, Outlook and Apple each offer
  one; what each exposes is documented). Two-way sync through a provider's API with OAuth is out of scope.
- Visitors can't cancel or move a booking themselves in this version; they reply to the owner's email or leave a
  message through the chat. The system still sends no email to visitors.
- The owner page is in English. The visitor calendar follows the visitor's language for dates and times.
- Accessibility target: WCAG 2.1 AA for the controls we add, as in feature 001.
- The part 3 post stays accurate: the profile file still sets availability for owners who never open the owner page.
- Payments, group events, several meeting types and round-robin between several people are out of scope.
