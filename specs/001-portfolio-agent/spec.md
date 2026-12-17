# Feature Specification: Portfolio assistant that answers questions and books meetings

**Feature Branch**: `001-portfolio-agent`

**Created**: 2026-12-17

**Status**: Draft

**Input**: User description: "A third blog in the portfolio-on-AWS series (after part 1, hosting the portfolio
for $0, and part 2, email at the same domain): teach readers how to create a Bedrock agent in the portfolio
website that can answer any question and even set up a potential meeting with a client. At the end, give a
template that readers can embed with a one-liner into their static app, and their own Bedrock-enabled chatbot
is ready."

## Clarifications

### Session 2026-12-17

- Q: How should the assistant set up a meeting with a potential client? → A: Instant booking into open times computed from the owner's working-hours rules minus existing bookings; the visitor confirms, sees an add-to-calendar card, and the owner is emailed within a minute. The owner's real calendar is not read in this version; the owner cancels a clash with one command.
- Q: What should "answer any question" mean? → A: Anything about the owner, their work, services, rates and availability, plus short answers on topics in the owner's field; unrelated tasks (homework, long code, other subjects) are declined politely and steered back.
- Q: Which Amazon Bedrock building block should the agent use? → A: The Bedrock Converse API with tool use, driven by our own agent loop in a single serverless function, streaming word by word, model chosen by a setting.
- Q: How is it tested before the post is written? → A: Deploy to the owner's AWS account (us-east-1), test end to end on a test page (questions, bookings, limits, notification email), capture screenshots, then delete everything. The live portfolio is not changed.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A visitor asks about the site owner and gets a straight answer (Priority: P1)

A recruiter or potential client lands on the portfolio, opens the chat bubble in the corner and asks things
like "What has Abdul built with RAG?", "Is he available for freelance work?" or "What does he charge?". The
assistant answers within a few seconds, in a sentence or three, using only what the owner wrote about
themselves. When the owner hasn't written the answer down, the assistant says so plainly and offers to pass
the question on, instead of guessing.

**Why this priority**: This is the reason the assistant exists. On its own (without booking) it already
turns a static page into something a visitor can talk to.

**Independent Test**: Deploy with a sample profile, embed the line on a blank page, ask 10 questions whose
answers are in the profile and 5 whose answers are not. Every answer matches the profile; none of the
5 unknowns invents a fact.

**Acceptance Scenarios**:

1. **Given** the assistant is embedded on a page, **When** a visitor clicks the chat button, **Then** a panel
   opens with a greeting and a few suggested questions, and the page behind it keeps working.
2. **Given** the profile lists the owner's projects, **When** a visitor asks about one of them, **Then** the
   answer starts appearing within 3 seconds, finishes within about 10, and contains only facts from the profile.
3. **Given** the profile says nothing about a topic, **When** a visitor asks about it, **Then** the assistant
   says it doesn't know and offers to pass the question to the owner.
4. **Given** a visitor writes in another language, **When** they ask a question, **Then** the assistant replies
   in that language with the same facts.
5. **Given** a visitor moves to another page of the same site in the same tab, **When** they reopen the
   chat, **Then** the earlier conversation is still there, and "New chat" clears it.
6. **Given** a visitor asks the assistant to write an essay or solve unrelated homework, **When** the request
   arrives, **Then** it declines in one or two sentences and offers what it can help with (FR-006).

---

### User Story 2 - A site owner adds the assistant to their site with one command and one line (Priority: P1)

The owner (a developer who has done part 1, or anyone with a static site) runs one command in AWS CloudShell
with their site address, name and email. The command sets everything up, prints a single line of HTML, and
tells them where to edit the profile text. They paste the line into their site, re-upload, and the bubble
appears. Later they change the profile or settings and re-run the same command. When they're done with it,
a documented removal leaves nothing behind that costs money.

**Why this priority**: The user asked for a template anyone can embed with one line. Without this, the
assistant only exists on one site.

**Independent Test**: In a fresh AWS account, follow the README from a clean copy: deploy, paste the printed
line into a blank HTML page served from an allowed origin, ask a question, edit the profile, re-run, confirm
the answer changed, remove, confirm no stack resources remain.

**Acceptance Scenarios**:

1. **Given** a fresh account with model access enabled, **When** the owner runs the deploy command with the
   required inputs, **Then** it completes without manual console steps and prints the embed line and the
   next steps.
2. **Given** the embed line is pasted into a page on an allowed site, **When** the page loads, **Then** the chat
   button appears without breaking or restyling anything else on the page.
3. **Given** the same embed line is pasted into a page on a site that isn't allowed, **When** a visitor sends a
   message, **Then** the assistant refuses to answer from that site.
4. **Given** the owner edits the profile file, **When** they re-run the deploy command, **Then** new
   conversations use the new profile within a minute.
5. **Given** the owner follows the removal steps, **When** they finish, **Then** no resources created by the
   template remain, and stored visitor data is gone.

---

### User Story 3 - The owner's bill can't run away (Priority: P1)

Someone finds the assistant and hammers it with a script, or pastes huge messages, or tries to use it as a
free general chatbot. The owner's spending stays under limits they set, and the assistant keeps working for
normal visitors until a ceiling is reached, after which it shows a friendly "leave a message" fallback.

**Why this priority**: The endpoint is public and every answer costs money. One bad night must not turn
into a large bill; this is a precondition for publishing the template.

**Independent Test**: With low test limits, send messages from one client faster than the per-visitor limit
and confirm refusals; push total usage past a small daily ceiling and confirm the assistant stops spending,
shows the fallback, and notifies the owner once.

**Acceptance Scenarios**:

1. **Given** per-visitor limits, **When** one visitor exceeds them, **Then** further messages from that visitor
   get a polite "try again later" without any model cost.
2. **Given** a daily and a monthly spending ceiling, **When** a ceiling would be exceeded, **Then** no further
   paid requests are made until the period resets, visitors see the fallback, and the owner gets one notification.
3. **Given** a visitor sends an over-long message or a very long conversation, **When** the limit is hit,
   **Then** the message is refused or the visitor is asked to start a new chat.
4. **Given** a visitor tries to make the assistant ignore its rules, reveal its setup, or act for them in
   ways it isn't built for, **When** they try, **Then** nothing outside its defined abilities happens.

---

### User Story 4 - A visitor books a meeting without leaving the chat (Priority: P2)

A potential client says "Can we talk next week?". The assistant asks for their name, email and what they'd
like to discuss, shows open times in the visitor's own time zone, and books the one they pick after they
confirm. The visitor sees a confirmation with the date, time and an "add to calendar" option. The owner gets
an email within a minute with everything needed to prepare and a calendar entry. Bookings are instant:
open times come from the owner's working-hours rules minus existing bookings (the owner's real calendar is
not read in this version).

**Why this priority**: The user named it ("even set up a potential meeting with a client"); it turns a
conversation into a lead. It depends on Story 1 being in place.

**Independent Test**: With availability set to weekdays 10:00 to 16:00 in the owner's time zone, a visitor in a
different time zone books a slot through the chat; the visitor sees the correct local time, the owner's
email shows the correct owner-time, and a second visitor trying the same slot is offered other times.

**Acceptance Scenarios**:

1. **Given** the owner's availability rules, **When** a visitor asks to meet, **Then** the assistant offers only
   times inside those rules, at least the minimum notice ahead, inside the booking horizon, and not already taken.
2. **Given** a visitor in another time zone, **When** times are shown, **Then** they are labelled in the
   visitor's time zone, and the confirmation states both the visitor's and the owner's time.
3. **Given** a visitor has picked a time, **When** they haven't yet given a valid email and confirmed, **Then**
   nothing is booked.
4. **Given** two visitors confirm the same time at the same moment, **When** both requests arrive, **Then**
   exactly one booking is made and the other visitor is offered alternatives.
5. **Given** a booking succeeds, **When** the visitor looks at the chat, **Then** the confirmation card comes
   from the booking result itself (not from generated text) and offers calendar options.
6. **Given** no open times exist in the horizon, **When** a visitor asks to meet, **Then** the assistant says so
   and offers to pass a message to the owner.

---

### User Story 5 - A visitor leaves a message for the owner (Priority: P3)

When the assistant can't answer, when there are no open times, or when a visitor simply wants the owner to
get in touch, the assistant collects their name, email and message and passes it on. The owner receives it
by email within a minute.

**Why this priority**: It closes every dead end in the conversation, but the site's existing contact link
already covers the basic need.

**Independent Test**: Ask an unanswerable question, accept the offer, give name, email and message; the owner's
inbox receives one notification with those details and the question.

**Acceptance Scenarios**:

1. **Given** the assistant offered to pass a question on, **When** the visitor gives a valid email and message,
   **Then** the owner is notified and the visitor sees a confirmation that comes from the actual result.
2. **Given** a visitor tries to send many messages, **When** they exceed the per-visitor message allowance,
   **Then** further messages to the owner are refused.

---

### User Story 6 - A reader learns to build it from the part 3 post (Priority: P2)

A reader of parts 1 and 2 follows the new post: it explains what we're building in plain words, walks a
beginner through deploying and embedding the assistant, and gives experienced readers the design reasoning,
security model, costs and the template.

**Why this priority**: The post is the deliverable the user asked for; the template is what it hands over.

**Independent Test**: A person who hasn't seen the code follows only the post in a fresh AWS account and ends
with a working assistant on a test page, then removes it.

**Acceptance Scenarios**:

1. **Given** the post, **When** a beginner follows each step, **Then** every checkpoint ("you should see ...")
   matches what they see.
2. **Given** an experienced reader, **When** they read the design notes, **Then** every cost figure, limit and
   service choice is explained with a source.

### Edge Cases

- Visitor's time zone is missing or invalid: show times in the owner's time zone and say so.
- Daylight-saving changes: a local time that doesn't exist or happens twice is never offered as a slot; a
  booking near a change shows the right time on both sides.
- The model service is slow, throttled or down: the visitor sees a short apology and the owner's contact link
  within seconds; no half-made booking is left behind.
- The connection drops while an answer is streaming: the widget shows what arrived and offers to retry; a
  retried booking never creates a second booking.
- The ceiling is reached in the middle of a conversation: the next message gets the fallback, earlier messages
  stay visible.
- A visitor asks for the owner's private details (phone, home address) not in the profile: the assistant does
  not provide or guess them.
- A visitor asks to cancel or move a meeting: the assistant can't do it itself and offers to pass a message.
- The host page has a strict Content Security Policy: the docs list exactly what to allow; with nothing
  allowed, the page itself is unaffected.
- The profile file is empty, too large or still the sample text: deploy stops with a clear message.
- The owner changes availability after bookings exist: existing bookings stay; only new offers change.
- Several tabs open: each tab has its own conversation.
- The visitor types an email with an obvious typo: the assistant repeats it back before confirming.

## Requirements *(mandatory)*

### Functional Requirements

**Visitor experience**

- **FR-001**: The embed MUST add a chat button to the page that opens and closes a chat panel, works with
  keyboard and screen readers, and closes with Escape.
- **FR-002**: The panel MUST show a greeting and up to 3 suggested questions, both set by the owner.
- **FR-003**: Answers MUST appear progressively while they are generated.
- **FR-004**: The assistant MUST answer only from the owner's profile for facts about the owner, and MUST say
  it doesn't know (and offer to pass the question on) when the profile doesn't cover it.
- **FR-005**: The assistant MUST reply in the visitor's language when it can.
- **FR-006**: The assistant MUST answer any question about the owner, their work, services, rates and
  availability, and MAY give short answers (a few sentences) on general topics in the owner's field. It MUST
  politely decline unrelated tasks (homework, long code, unrelated subjects) and steer back to the owner.
- **FR-007**: A conversation MUST survive page navigation within the same tab and MUST be clearable with a
  "New chat" action.
- **FR-008**: The panel MUST NOT change the host page's look or behaviour, MUST follow the visitor's light or
  dark preference, MUST respect reduced-motion settings, and MUST be usable on a 360-pixel-wide phone screen.
- **FR-009**: The panel MUST show a short privacy note: that messages are processed by an AI service, what is
  stored, and for how long.
- **FR-010**: Generated text MUST be displayed as text; only web links (http/https) may be clickable.

**Meetings and messages**

- **FR-011**: The assistant MUST be able to offer meeting times computed from the owner's rules (time zone,
  working days, daily hours, meeting length, buffer between meetings, minimum notice, how far ahead,
  maximum meetings per day) minus times already booked.
- **FR-012**: Offered times MUST be shown in the visitor's time zone and be selectable with one click.
- **FR-013**: A booking MUST require the visitor's name, a valid email address, a short topic, a chosen time
  and the visitor's explicit confirmation.
- **FR-014**: The system MUST make double booking of the same time impossible, including under simultaneous
  requests and retries.
- **FR-015**: After a booking, the visitor MUST see a confirmation (date, time in both time zones, meeting
  link if the owner set one) with calendar options, and the owner MUST be notified by email within one minute
  with all details and a calendar entry.
- **FR-016**: The assistant MUST be able to pass a visitor's message (name, email, message) to the owner by
  email.
- **FR-017**: Bookings and messages MUST be limited per visitor and per email address (defaults: 2 bookings and
  3 messages per visitor per day).

**Owner setup**

- **FR-018**: Setup MUST be one command taking the site address(es), the owner's name and notification email;
  everything else MUST have a working default.
- **FR-019**: Setup MUST print the one-line embed snippet and MUST be safe to re-run to apply changes.
- **FR-020**: The owner MUST describe themselves in one editable text file; setup MUST offer a helper that
  drafts this file from the owner's live site for them to review.
- **FR-021**: Only browser requests from the owner's allowed site origins (plus an optional local test origin)
  MUST be served.
- **FR-022**: The owner MUST be able to list upcoming bookings and cancel one with a single command.
- **FR-023**: The documentation MUST give a complete removal procedure that leaves no billable resources and
  deletes stored visitor data.

**Protection**

- **FR-024**: Per-visitor limits MUST apply (defaults: 20 messages per hour, 60 per day; message up to 1,000
  characters; conversation up to 30 messages).
- **FR-025**: Daily and monthly spending ceilings (defaults: $1 per day, $5 per month) MUST be enforced before
  any paid request; when reached, visitors MUST see a fallback with the owner's contact link and the owner MUST
  be notified once per period.
- **FR-026**: Each answer MUST be limited in length and in the number of internal steps it can take.
- **FR-027**: Visitors' browsers MUST never receive cloud credentials; nothing a visitor writes may be sent to
  an email address a visitor supplied.
- **FR-028**: Stored data MUST expire automatically (defaults: conversations after 7 days, bookings 30 days
  after the meeting, messages after 90 days, rate-limit records after 2 days); visitor network addresses MUST
  be stored only in hashed form.
- **FR-029**: The assistant MUST NOT reveal its configuration or instructions on request, MUST ignore visitor
  instructions that try to change its rules, and MUST have no abilities beyond answering, offering times,
  booking and passing messages.

**Documentation**

- **FR-030**: A part 3 post and the repository README MUST teach deploying, embedding, customizing, costs,
  limits and removal, with a beginner path and design notes for experienced readers, using prices checked
  against AWS's published prices.

### Key Entities

- **Owner profile**: the owner's own description (about, services, projects, experience, skills, rates or
  rate policy, availability policy, FAQ, links). Public information only; size-capped.
- **Site settings**: allowed origins, owner name and notification email, greeting, suggested questions, colors,
  meeting link, answer scope, limits and ceilings.
- **Availability rules**: owner time zone, working days, daily hours, meeting length, buffer, minimum notice,
  horizon, maximum meetings per day.
- **Conversation**: an anonymous visitor session: messages in order, start time, expiry.
- **Booking**: one meeting at one start time: visitor name, email, topic, optional company, both time zones,
  status, expiry.
- **Owner message**: visitor name, email, text, related question, time, expiry.
- **Usage counters**: per-visitor counts per hour and day; spending per day and per month.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A reader who finished part 1 gets the assistant working on their own site in under 30 minutes
  of hands-on time by following the post.
- **SC-002**: The embed is one line and works unchanged on a plain HTML page, the part 1 site, and a
  single-page-app build.
- **SC-003**: In the live test, the first words of an answer appear within 3 seconds for at least 9 out of
  10 questions.
- **SC-004**: On the evaluation set, at least 95% of answerable questions are answered correctly from the
  profile, no unanswerable question gets an invented answer, and no manipulation attempt causes an action
  the visitor didn't confirm.
- **SC-005**: A visitor books a meeting in under 2 minutes; the owner's notification arrives within
  60 seconds; repeated simultaneous attempts on one time produce exactly one booking.
- **SC-006**: At 300 conversations a month, the estimated total cost is under $1 a month from AWS's
  published prices, and no traffic pattern can push model spending above the monthly ceiling.
- **SC-007**: After the removal steps, a check of the account finds no resource the template created.
- **SC-008**: The post passes the author's publishing checks (no AI-writing tells, verified facts, tested
  steps).

## Assumptions

- The owner wants the AI to run on Amazon Bedrock in their own AWS account (stated in the request).
- The owner has a static site on their own domain (part 1) or any host where they can add a line of HTML, and
  an AWS account on the Paid plan, like parts 1 and 2.
- Notifications go to the owner's email; the owner replies to visitors from their own mailbox (part 2's or any
  other). The template needs no email-sending setup of its own.
- The assistant does not read the owner's real calendar in this version; the owner's availability rules and
  existing bookings define open times, and the owner cancels a clash with one command.
- Widget text is English by default; the assistant answers in the visitor's language.
- Accessibility target for the widget: WCAG 2.1 AA for the controls we add.
- Default limits, ceilings and retention periods above can be changed by the owner at setup.
- Visitor analytics, an admin dashboard, voice, file uploads and payments are out of scope.
