# Feature Specification: Google Calendar connection, real invitations and an easier owner page

**Feature Branch**: `003-google-calendar-invites`

**Created**: 2026-12-17

**Status**: Draft

**Input**: User description: "There should be a gated page, maybe from the email or somewhere else, where I can configure
the timing and configuration of my meeting availability and Google Calendar related configuration, so that if someone
requests a meeting they get a proper meeting invite link, and so do I, instead of the dummy example meet link. Make the
owner flow user friendly rather than going to difficult URLs; the sign-in page doesn't look professional."

## Clarifications

### Session 2026-12-17

- Q: How should owner emails (sign-in links, new bookings) be sent? → A: From the owner's own domain through Amazon SES
  when the owner has it (part 2 of the series), as branded emails with buttons and no confirmation email; the AWS
  notification service stays as the fallback.
- Q: How does the owner reach the private page? → A: A short address on their own site (`example.com/owner`) that
  forwards to it.
- Q: How long does a sign-in last? → A: Up to 30 days on a device when "Keep me signed in" is ticked (default),
  otherwise 12 hours; "Sign out everywhere" ends all.
- Q: What counts as a proper meeting invite? → A: When the owner connects Google Calendar, every booking becomes an
  event in the owner's Google Calendar with a Google Meet link, and Google sends the visitor an invitation. Without the
  connection, the Jitsi room from feature 002 stays.
- Q: May the system cause email to a visitor-typed address? → A: Yes, for this one purpose, if the owner switches it
  on (constitution 1.1.0, Principle II exception): the invitation and cancellation are sent by Google, with fixed text
  apart from the visitor's name.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A booking becomes a real meeting for both sides (Priority: P1)

The owner has connected Google Calendar. A visitor books Thursday 15:00. Within seconds the event is in the owner's
Google Calendar with a Google Meet link, the visitor's inbox has a Google Calendar invitation from the owner with the
same link and Accept/Decline buttons, and the confirmation on the page shows the Meet link. The owner's booking email
has the link and says the invitation went out.

**Why this priority**: It is what the owner asked for: no placeholder link, and both people get the meeting.

**Independent Test**: With a connected test calendar, book a time; check the event (with a Meet link and the visitor
as a guest) exists, the visitor's address received Google's invitation, and the page and owner email show the link.

**Acceptance Scenarios**:

1. **Given** Google Calendar is connected with invitations on, **When** a booking is confirmed, **Then** an event is
   created in the owner's primary Google calendar with the visitor as a guest and a Google Meet link, and Google sends
   the visitor an invitation.
2. **Given** the event was created, **When** the visitor sees the confirmation, **Then** it shows the Google Meet link.
3. **Given** Google is unreachable or refuses, **When** a booking is confirmed, **Then** the booking still stands, the
   meeting link falls back to a Jitsi room, and the owner email says the calendar event could not be created and why.
4. **Given** the owner cancels the booking on the owner page, **When** an event exists, **Then** the event is cancelled
   and Google sends the visitor a cancellation.
5. **Given** the visitor wrote a topic, **When** the invitation is sent, **Then** the topic is not in it (only the
   owner sees the topic), and the invitation's title contains only the owner's name, the visitor's name and the length.

---

### User Story 2 - The owner connects Google Calendar from the private page (Priority: P1)

On the owner page, a "Google Calendar" section explains what connecting does and walks through a one-time setup:
create a free Google Cloud project, turn on the Calendar API, set up the consent screen and publish it, create a
"Web application" client with the redirect address the page shows (with a copy button), paste the client ID and secret,
press Connect, approve on Google's screen, and land back on the owner page showing "Connected as you@gmail.com".

**Why this priority**: Without it nothing in Story 1 can happen.

**Independent Test**: Follow the page's steps with a personal Google account; the page ends in the connected state and
a test booking creates an event.

**Acceptance Scenarios**:

1. **Given** the owner is signed in, **When** they open the Google section, **Then** they see the steps, the exact
   redirect address to paste into Google, and fields for the client ID and secret.
2. **Given** valid client details, **When** the owner presses Connect and approves, **Then** the page shows the
   connected account, and switches for "block busy times" and "send invitations", both on.
3. **Given** the owner denies access or the details are wrong, **When** Google returns, **Then** the page says what went
   wrong in plain words and nothing is saved.
4. **Given** a connection, **When** the owner presses Disconnect, **Then** Google access is revoked and the stored
   tokens are deleted.
5. **Given** Google stops accepting the stored access (revoked, expired), **When** the next booking or refresh happens,
   **Then** bookings keep working without Google, the page shows "reconnect needed", and the owner gets one email a day
   about it.

---

### User Story 3 - Busy times come straight from Google Calendar (Priority: P2)

With the connection, the owner's Google Calendar busy times block open times directly, without the secret iCal
address, within about a minute of a change.

**Acceptance Scenarios**:

1. **Given** a connected calendar with a busy event, **When** a visitor views that day, **Then** overlapping times
   (with the break) are not offered.
2. **Given** Google's free/busy answer fails, **When** times are computed, **Then** the last good answer is used and the
   failure is shown on the owner page.

---

### User Story 4 - An owner page that is easy to reach and looks like the owner's (Priority: P2)

The owner types `example.com/owner`, sees a sign-in screen with their name, site and colors, ticks "Keep me signed in"
(on by default), and receives an email from their own domain with a Sign in button. Booking emails from the same
address show the meeting, the visitor and buttons for the meeting link, the calendar file and the owner page.

**Acceptance Scenarios**:

1. **Given** the short address is on the owner's site, **When** opened, **Then** it forwards to the owner page.
2. **Given** SES is configured, **When** a sign-in link or booking email is sent, **Then** it comes from the configured
   address at the owner's domain, has an HTML version with buttons and a plain-text version, and no confirmation email
   was ever needed.
3. **Given** "Keep me signed in" was ticked, **When** the owner returns within 30 days on that device, **Then** they are
   still signed in.
4. **Given** any visitor-written text in an owner email, **When** rendered as HTML, **Then** it is escaped (no markup or
   links from visitors become active).

---

### Edge Cases

- The owner connects Google with an account that can't create Meet links: the event is created without a Meet link and
  the Jitsi room is used and noted.
- A booking is cancelled on the owner page while Google is unreachable: the booking is freed; the page says the Google
  event must be deleted by hand.
- The visitor's email address is rejected by Google: the event exists without the guest; the owner email says so.
- Two bookings at once with Google slow: each creates its own event; the booking itself is still decided by the
  conditional write, before Google is called.
- The owner reconnects with a different Google account: later bookings go to the new account; old events stay.
- SES is configured but the sending address's domain isn't verified: deploy refuses with a clear message.

## Requirements *(mandatory)*

### Functional Requirements

**Google Calendar**

- **FR-001**: The owner page MUST offer a Google Calendar section with numbered setup steps, the exact redirect address
  with a copy button, inputs for client ID and secret, and Connect.
- **FR-002**: Connecting MUST use Google's OAuth web-server flow with offline access and a state value that is random,
  single use, expires in 15 minutes and can only be created by a signed-in owner.
- **FR-003**: Scopes MUST be limited to creating/editing events, reading free/busy, and the account email.
- **FR-004**: With invitations on, each confirmed booking MUST create an event in the owner's primary calendar at the
  booked time, with the visitor as guest, a Google Meet link, and Google sending the invitation; the title MUST be fixed
  text with the owner's and the visitor's names and the length; the description MUST NOT contain visitor-written text.
- **FR-005**: The booking MUST be committed before Google is called; a Google failure MUST NOT undo it. The meeting
  link then falls back to a Jitsi room (if that is the owner's fallback) and the owner is told why.
- **FR-006**: Cancelling a booking with an event MUST cancel the event with updates sent to the guest.
- **FR-007**: With "block busy times" on, Google's free/busy for the primary calendar MUST block open times, refreshed at
  most once a minute, with the last good answer used on failure.
- **FR-008**: Client secret and refresh token MUST be stored only in the table, never returned to the browser, logged or
  emailed; the page shows the client ID masked and the connected account.
- **FR-009**: Disconnect MUST revoke the token at Google and delete the stored credentials.
- **FR-010**: When Google refuses the stored token, bookings MUST continue without Google, the page MUST show "reconnect
  needed", and the owner MUST get at most one email a day about it.

**Owner access and emails**

- **FR-011**: The sign-in screen MUST show the owner's name, site and accent color, and a "Keep me signed in on this
  device" option (default on) that makes the session last 30 days instead of 12 hours.
- **FR-012**: With an SES sender configured, owner emails MUST be sent from it with HTML (buttons) and plain-text parts,
  only to the owner's address (enforced by IAM), and the SNS email subscription MUST NOT be created.
- **FR-013**: All visitor-provided values in HTML emails MUST be escaped; only http(s) and mailto links are allowed.
- **FR-014**: The docs MUST give a short-address page (`/owner`) for the owner's site; deploy MUST print the owner page.

**Documentation**

- **FR-015**: `docs/calendar.md` and the README MUST explain the Google setup step by step with sources, what Google can
  and can't see, the 7-day trap of unpublished apps, and how to disconnect.

### Key Entities

- **Google connection**: client ID, client secret, refresh token, connected account email, switches (block busy, send
  invitations), status (last error, since).
- **OAuth state**: one-time value with the pending client details, 15-minute expiry.
- **Booking** (from 002): gains the Google event ID.
- **Session** (from 002): gains a 30-day variant.

## Success Criteria *(mandatory)*

- **SC-001**: With Google connected, a confirmed booking shows a Google Meet link to the visitor within 5 seconds, and the
  visitor's inbox receives Google's invitation.
- **SC-002**: The owner completes the Google setup in under 15 minutes by following only the owner page's steps.
- **SC-003**: No booking is lost or double-booked because of Google: tests cover Google timeouts, errors and revoked
  tokens.
- **SC-004**: No client secret, token or visitor-written text appears in any log, browser response or invitation.
- **SC-005**: The owner reaches the signed-in owner page from `example.com/owner` with at most one email per 30 days.

## Assumptions

- The owner uses a personal Google account or Workspace; personal accounts use an "External" app that the owner
  publishes ("In production") so refresh tokens don't expire after 7 days; Google shows an "unverified app" warning once,
  which the owner accepts for their own app (single user, under Google's 100-user cap for unverified apps).
- The function's address (`<id>.lambda-url.<region>.on.aws`) is accepted by Google as a redirect URI because
  `lambda-url.<region>.on.aws` is on the Public Suffix List; if Google rejects it in a given account, the owner's own
  domain can host a forwarding page (documented as a fallback).
- Amazon SES is optional; when used, the sender's domain is verified in SES in the same region.
- Outlook/Microsoft 365 calendar API integration is out of scope; Outlook users keep the iCal connection and Jitsi.
