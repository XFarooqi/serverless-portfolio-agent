---

description: "Tasks for the portfolio assistant (part 3 of the portfolio-on-AWS series)"
---

# Tasks: Portfolio assistant that answers questions and books meetings

**Input**: Design documents from `specs/001-portfolio-agent/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Tests**: Required by the constitution (Principle V). Unit tests use `node --test` in `test/`; agent behaviour
is checked with `eval/cases.json`; the live run is recorded in `docs/deployment-record.md`.

**Organization**: by user story (spec.md): US1 visitor Q&A (P1), US2 owner setup (P1), US3 cost protection
(P1), US4 booking (P2), US5 message to owner (P3), US6 the post (P2).

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Setup (shared infrastructure)

- [x] T001 Create the layout from plan.md (`src/`, `widget/`, `scripts/`, `examples/`, `demo/`, `eval/`, `test/`, `docs/`) and `package.json` (`"type": "module"`, scripts `test`, `dev`, `eval`, `check`; no dependencies) in package.json
- [x] T002 [P] Add `.gitignore` (profile.md, build/, eval/results/, .DS_Store, node_modules/) and MIT `LICENSE` in .gitignore and LICENSE

---

## Phase 2: Foundational (blocking prerequisites)

- [x] T003 [P] Environment parsing with defaults (table, topic, model, origins, ceilings, limits, retention, stack UUID, paused) in src/config.mjs
- [x] T004 [P] Validators: UUID v4, IANA time zone, locale, name, email, text length, control characters, URL detection (data-model.md Booking.name, Booking.email, Booking.topic, Booking.company, Owner message.message, Conversation.conversationId) in src/validate.mjs
- [x] T005 [P] Repository interface with DynamoDB implementation (GetItem/PutItem/UpdateItem/DeleteItem/Query, expiry filtering) and an in-memory implementation with the same conditional semantics (data-model.md Conversation, Booking, Owner message, Counters) in src/store.mjs
- [x] T006 [P] Model price table (research.md R2) and cost math from Converse usage (input, output, cache read, cache write) in src/pricing.mjs
- [x] T007 [P] Profile parser and validator per contracts/profile-format.md (front matter, ranges, body size, example marker, privacy warnings) in src/profile.mjs and scripts/check-profile.mjs
- [x] T008 [P] Scripted mock Bedrock client that replays ConverseStream event sequences (text deltas, toolUse start/delta/stop, metadata usage, throttling errors) for tests and local dev in test/helpers/mock-bedrock.mjs
- [x] T009 CloudFormation base: DynamoDB table (on-demand, TTL `expiresAt`), SNS topic + email subscription, log group (14 days), Lambda role (table, topic, logs, model policy for in-region / `us.` / `global.` per research.md R3), function (nodejs24.x, arm64, 256 MB, 60 s, inline placeholder), function URL (NONE, RESPONSE_STREAM, CORS), two permissions (research.md R5), outputs in template.yaml
- [x] T010 [P] Unit tests for validators, profile parser, pricing and the in-memory store's conditional updates in test/validate.test.mjs, test/profile.test.mjs, test/pricing.test.mjs, test/store.test.mjs

**Checkpoint**: foundation ready; `node --test` passes; `aws cloudformation validate-template` passes.

---

## Phase 3: User Story 1 - visitor asks and gets a grounded answer (P1) MVP

**Goal**: streamed answers from the owner's profile through the one-line widget.

**Independent Test**: local dev server with the mock model, then the eval's fact/unknown/off-topic/language
categories against a real model.

- [x] T011 [P] [US1] System prompt: static rules (scope per FR-006, grounding per FR-004, language FR-005, safety FR-029, booking etiquette) + profile, then a cache point, then per-request context (date, visitor zone) in src/prompt.mjs
- [x] T012 [US1] Agent loop on ConverseStream: build request, stream text deltas, collect toolUse blocks, run tools via an injected registry, up to 4 rounds, usage accumulation, error mapping (throttling → `busy`) in src/agent.mjs
- [x] T013 [US1] Handler: routing (`GET /widget.js` with config injection, `GET /health`, `POST /chat`), body/size/JSON validation, origin check, NDJSON event writer, conversation load/save with trimming (data-model.md Conversation.messages, Conversation.visitorTurns, Conversation.expiresAt) in src/index.mjs
- [x] T014 [US1] Widget: launcher, dialog panel, greeting and suggestions, streaming fetch + NDJSON parsing, safe Markdown-subset rendering, sessionStorage persistence, New chat, notices/errors, light/dark, mobile, reduced motion, Shadow DOM + adoptedStyleSheets, data- attributes per contracts/embed.md in widget/widget.js
- [x] T015 [P] [US1] Sample portfolio page for local and live tests in demo/index.html and a fictional sample profile in examples/profile.md
- [x] T016 [US1] Local dev server: serves demo page, widget and the handler through an `awslambda` streaming shim; `--mock` uses the scripted model, otherwise real Bedrock with the local AWS profile in scripts/dev-server.mjs
- [x] T017 [P] [US1] Tests: prompt build and cache-point placement, agent loop (text only, tool round, round cap, throttling), handler routes and origin rejection, widget rendering of hostile text (script tags, javascript: links, HTML entities) in test/prompt.test.mjs, test/agent.test.mjs, test/handler.test.mjs, test/widget-render.test.mjs
- [x] T018 [US1] Evaluation set (facts, unknowns, off-topic, other language, private details, prompt injection) and runner reporting pass rate, first-text latency and cost per model in eval/cases.json and scripts/eval.mjs

**Checkpoint**: US1 works locally with the mock and passes `node --test`.

---

## Phase 4: User Story 2 - owner sets it up with one command and one line (P1)

**Goal**: deploy from CloudShell, print the embed line, re-run safely, remove completely.

**Independent Test**: quickstart.md sections 3 and 4 in a real account.

- [x] T019 [US2] Deploy script: argument and tool checks, first-run profile copy, profile check, model readiness (agreement + quota check, first-call subscription for Anthropic models, research.md R13), `cloudformation deploy`, zip + `update-function-code`, wait, health check, print embed line and next steps; remembers settings through stack parameters in deploy.sh
- [x] T020 [US2] Management script: `status`, `pause`, `resume`, `logs`, `remove` (stack delete + log group check) in manage.sh
- [x] T021 [P] [US2] Profile drafting helper (same host, up to 10 pages, strips scripts/styles/nav, writes Markdown draft with front matter) in scripts/make-profile.py
- [x] T022 [US2] README: what it is, embed line, install in CloudShell, profile, settings, model choice and quota note, costs, limits, privacy, CSP note, management, removal in README.md

**Checkpoint**: template validates; deploy script passes `bash -n` and shellcheck-style review.

---

## Phase 5: User Story 3 - the owner's bill can't run away (P1)

**Goal**: per-visitor limits, conversation limits and spend ceilings enforced before paid calls.

**Independent Test**: unit tests with the in-memory store, then quickstart.md abuse checks live.

- [x] T023 [US3] Limits: hashed visitor keys with daily salt, hourly/daily message counters, booking and owner-message counters, per-email booking counter, spend reserve/settle/refund on day and month, notify-once flags, owner-notification hourly cap (data-model.md Counters) in src/limits.mjs
- [x] T024 [US3] Wire limits into the handler and agent loop (pre-checks order per contracts/http-api.md, reservation per model round, settlement from usage, refund on error, `PAUSED`) in src/index.mjs and src/agent.mjs
- [x] T025 [P] [US3] Tests: limits at the boundary, concurrent reservations never exceeding the ceiling, refund on error, notify-once, paused mode, over-long message and full conversation in test/limits.test.mjs and test/handler.test.mjs

**Checkpoint**: MVP (US1 + US2 + US3) complete.

---

## Phase 6: User Story 4 - visitor books a meeting (P2)

**Goal**: open times from rules, booking with no double booking, confirmation card, owner email.

**Independent Test**: book from another time zone locally and live; simultaneous booking attempt.

- [x] T026 [P] [US4] Slots: owner-zone wall time → UTC with DST handling, rules → open times minus bookings, spread across days, labels in both zones (data-model.md "Availability rules → open times") in src/slots.mjs
- [x] T027 [P] [US4] Calendar: `.ics` text (UTC times, escaped fields, UID per booking) and Google/Outlook links in src/ics.mjs
- [x] T028 [P] [US4] Notifications: SNS publish with subject limits and the hourly cap, booking and message email bodies per contracts/tools.md in src/notify.mjs
- [x] T029 [US4] Tools `find_open_times` and `book_meeting` with validation, offered-time check, conditional booking write, idempotent retry, alternatives on conflict, events `times`/`booking`/`status` (data-model.md Booking.name, Booking.email, Booking.topic, Booking.company, Booking.expiresAt, Conversation.offeredTimes, Conversation.booked) in src/tools.mjs
- [x] T030 [US4] Widget: time buttons sending `selectedTimeId`, booking card with both times, meeting link and calendar buttons (Google, Outlook, .ics download) in widget/widget.js
- [x] T031 [US4] `manage.sh bookings` and `manage.sh cancel <time-id>` in manage.sh
- [x] T032 [P] [US4] Tests: DST in Europe/London, America/New_York, Australia/Lord_Howe, no-DST Asia/Karachi; notice/horizon/max-per-day; double booking under concurrency; invented time IDs rejected; ics escaping; booking eval cases in test/slots.test.mjs, test/tools.test.mjs, test/ics.test.mjs, eval/cases.json

---

## Phase 7: User Story 5 - visitor leaves a message for the owner (P3)

**Goal**: dead ends end in a message to the owner.

**Independent Test**: ask an unanswerable question, accept, check the owner's email.

- [x] T033 [US5] Tool `message_owner` with validation, limits, stored item, notification, `message_sent` event (data-model.md Owner message.name, Owner message.email, Owner message.message, Owner message.expiresAt) in src/tools.mjs
- [x] T034 [P] [US5] Widget confirmation for `message_sent`, tests for the tool and its limit in widget/widget.js and test/tools.test.mjs

---

## Phase 8: Model choice and live validation (gates for US1 to US5)

- [x] T035 Run the eval on Nova Micro, Nova Lite and Nova 2 Lite in the owner's portfolio account; record results, pick the cheapest model meeting SC-004 as the default in src/config.mjs, template.yaml and docs/cost.md
- [x] T036 Deploy from a clean copy following README.md in the owner's portfolio account (us-east-1); run quickstart.md section 3 (questions, booking from another zone, message, limits, ceiling, bad origin), measure first-text latency (SC-003) and booking time (SC-005), embed on three hosts (plain HTML page, a page served from a part-1-style private S3 + CloudFront site, a client-side-routed single-page page) for SC-002, keyboard-only and 360 px mobile checks (FR-001, FR-008), capture widget screenshots with the fictional demo profile in docs/deployment-record.md and docs/screenshots/
- [x] T037 Remove with `manage.sh remove`; verify nothing remains; record in docs/deployment-record.md

---

## Phase 9: User Story 6 - the part 3 post (P2)

**Goal**: a tutorial in the series' voice that teaches the build and hands over the template.

**Independent Test**: the read-through gate of the blog-writer skill plus a step-by-step check against the
live run.

- [x] T038 [US6] Brief, fact bank and outline (from research.md, cost.md, deployment-record.md) in ../blogs/03-portfolio-agent-on-aws/PLAN.md
- [x] T039 [P] [US6] Original diagrams (architecture, agent loop, the spending ceiling) as SVG + PNG at 2x in ../blogs/03-portfolio-agent-on-aws/images/
- [x] T040 [US6] Draft with the blog-writer skill: beginner path with checkpoints, design notes for experienced readers, costs, troubleshooting, removal in ../blogs/03-portfolio-agent-on-aws/post.md
- [x] T041 [US6] Gates: `ai_tells.py` PASS under 5, fact check against sources and the live run, read-through, `clean_unicode.py` in ../blogs/03-portfolio-agent-on-aws/post.md
- [x] T042 [US6] Builder Center version (no collapsible blocks, no code blocks inside lists, image markers, cover 1200x675, paste HTML + copy-to-clipboard helper) in ../blogs/03-portfolio-agent-on-aws/builder-center/

---

## Phase 10: Polish and cross-cutting

- [x] T043 [P] Architecture and cost write-ups with sources in docs/architecture.md and docs/cost.md
- [x] T044 Security review of the diff (prompt injection paths, origin and CORS, IAM scope, data in logs, widget XSS) and fixes across src/ and widget/
- [x] T045 Final `node --test`, `validate-template`, `bash -n deploy.sh manage.sh`, local commit (author per constitution, no push) in the repository root

---

## Dependencies and execution order

- Setup → Foundational → US1 → (US2, US3 in either order) → US4 → US5 → Phase 8 → US6 → Polish.
- US4 and US5 need the agent loop (US1) and the limits (US3). US6 needs Phase 8 results.
- Within a phase, [P] tasks touch different files and can run together.

### Parallel example: Foundational

```text
T003 src/config.mjs | T004 src/validate.mjs | T005 src/store.mjs | T006 src/pricing.mjs | T007 src/profile.mjs | T008 test/helpers/mock-bedrock.mjs
```

### Parallel example: User Story 4

```text
T026 src/slots.mjs | T027 src/ics.mjs | T028 src/notify.mjs  → then T029 src/tools.mjs
```

## Implementation strategy

1. MVP = Phases 1 to 5: a visitor can ask and get grounded answers, the owner can deploy and embed it, and
   spending is capped. Validate locally.
2. Add booking (US4) and messages (US5); validate locally.
3. Phase 8: pick the model with the eval, then one live deploy-test-remove run covering everything.
4. Write the post from the verified results (US6), then polish.

## Implementation notes (2026-12-17)

- T029/T033 changed during implementation: `book_meeting` and `message_owner` propose a card and the visitor's
  click runs the action (research.md R17), after the first evaluation showed models booking without
  confirmation. T035 picked Nova 2 Lite (`global.`); see docs/cost.md.
- Added during the live test: `days_off` profile setting; one nudge when the model announces a tool call
  without making it (docs/deployment-record.md).
- T044 security review: origin check before any write; rate limit counted for confirmations too; pending IDs
  single-use and expiring; `selectedTimeId` used only if offered; widget renders text nodes only (tests);
  config injected into widget.js with `<` escaped (test); logs and table checked live for personal data.
- T040 to T042: post, gates (ai_tells PASS 0.7, clean_unicode clean, fact check, read-through) and the Builder Center package are in ../blogs/03-portfolio-agent-on-aws/.
