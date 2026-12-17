# Implementation Plan: Portfolio assistant that answers questions and books meetings

**Branch**: `001-portfolio-agent` | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/001-portfolio-agent/spec.md`

## Summary

A visitor-facing AI assistant for a static portfolio, delivered as an open-source template (part 3 of the
portfolio-on-AWS series). One `<script>` tag adds a chat bubble. Behind it, one AWS Lambda function exposed as
a function URL with response streaming runs a small agent loop on the Amazon Bedrock **Converse API with tool
use**. The model answers from the owner's own profile file and can call three narrow tools: list open meeting
times, book a meeting, pass a message to the owner. State, rate limits and spending ceilings live in one
DynamoDB on-demand table; notifications go to the owner through one SNS email subscription. One
CloudFormation template plus one `deploy.sh` set it up from AWS CloudShell. Spending is capped in code before
each paid call (per visitor, per conversation, per day, per month). The part 3 post in
`../blogs/03-portfolio-agent-on-aws/` teaches the build. Details and sources: [research.md](./research.md).

## Technical Context

**Language/Version**: JavaScript (ES modules) on Node.js; Lambda runtime `nodejs24.x` (supported until
2028-04-30); local tooling Node.js 22+ (repo tested on Node 25). Bash for `deploy.sh`/`manage.sh`,
Python 3 standard library for the profile-drafting helper.

**Primary Dependencies**: None at runtime beyond Node.js built-ins and the AWS SDK for JavaScript v3 bundled
in the Lambda runtime (`@aws-sdk/client-bedrock-runtime`, `@aws-sdk/client-dynamodb`, `@aws-sdk/client-sns`).
No npm install at deploy time. Dev: none (Node's built-in test runner).

**Storage**: One DynamoDB table, on-demand, TTL attribute `expiresAt` (single-table design, see
[data-model.md](./data-model.md)). Owner profile is a Markdown file packaged with the function.

**Testing**: `node --test` unit tests (time zones and DST, slots, limits, budget reservation, validation,
tool handlers, agent loop with a scripted mock model, widget rendering of hostile text with a minimal DOM
shim); evaluation set (`eval/cases.json`) run against real Bedrock models; live deploy-test-remove run.

**Target Platform**: AWS Lambda (arm64) in `us-east-1`; widget in evergreen browsers (Chrome, Firefox,
Safari, Edge; last 2 versions), desktop and mobile.

**Project Type**: Serverless web service + embeddable browser widget + deployment template.

**Performance Goals**: first streamed text within 3 s for 90% of questions (SC-003); a booking within
5 visitor messages / under 2 minutes; widget script under 25 KB uncompressed.

**Constraints**: zero runtime dependencies; deployable from CloudShell with preinstalled tools only; default
ceilings $1/day and $5/month on model spend; account-level Lambda concurrency may be as low as 10; Claude
Haiku 5.5 quotas may be 0 tokens/minute in some accounts (seen in the author's account), so the default model
must work without a quota request.

**Scale/Scope**: a personal site: up to a few hundred conversations a month, bursts of a few concurrent
visitors. One owner per deployment.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Check | Result |
|---|---|---|
| I. Cents a month, hard ceiling | Every per-request cost (Bedrock tokens) behind per-visitor limits plus a daily and monthly reservation ceiling in DynamoDB, checked before each model call. No always-on resources: Lambda, DynamoDB on-demand, SNS, CloudWatch Logs (14-day retention). Prices from the AWS price list, 2026-12-17 ([research.md](./research.md) R10). | PASS |
| II. Untrusted visitors, least privilege | No credentials in the browser. Lambda role limited to the table, the topic, its log group and the chosen model/inference profile. Tool arguments validated server-side; booking IDs must have been offered by the server in this conversation. Output rendered as text. Notifications only to the owner (no email to visitor-supplied addresses). IPs stored as daily-salted hashes; data expires via TTL. | PASS |
| III. Grounded answers, real actions only | System prompt restricts facts to the profile; unknowns answered as unknown with an offer to pass the question on. Booking and message confirmations rendered from tool-result events, not model text. All time math in code (`slots.mjs`); the model only copies opaque time IDs. | PASS |
| IV. One line, one command | Embed: `<script src="https://<function-url>/widget.js" defer></script>`. Deploy: `./deploy.sh example.com you@example.com`. CloudShell has aws, node, zip, python3. Zero dependencies. Services: Lambda, DynamoDB, SNS, Bedrock, IAM, CloudWatch Logs; each justified below. | PASS |
| V. Tested end to end | Unit tests per module; eval set against real models to pick the default model; live run following the README/post, then removal, recorded in `docs/deployment-record.md`. | PASS (planned gates) |
| VI. Teach two readers honestly | Post via `blog-writer` skill in a new folder `../blogs/03-portfolio-agent-on-aws/`; existing blog files untouched; facts from research.md and the live run. | PASS (planned gates) |

No violations; Complexity Tracking lists each service's justification instead.

## Project Structure

### Documentation (this feature)

```text
specs/001-portfolio-agent/
├── plan.md              # This file
├── research.md          # Phase 0: decisions, verified facts, sources
├── data-model.md        # Phase 1: entities, keys, validation, lifecycles
├── quickstart.md        # Phase 1: runnable validation scenarios
├── contracts/
│   ├── http-api.md      # function URL endpoints + NDJSON stream events
│   ├── tools.md         # the three model tools: schemas, validation, results
│   ├── embed.md         # the one-line embed and its data- attributes
│   └── profile-format.md# owner profile file: front matter settings + body
├── checklists/requirements.md
└── tasks.md             # Phase 2 (/speckit-tasks)
```

### Source Code (repository root)

```text
template.yaml              # CloudFormation: table, topic+subscription, role, log group, function, URL, permissions
deploy.sh                  # one command: checks, model readiness, stack deploy, code upload, prints embed line
manage.sh                  # bookings | cancel <time-id> | pause | resume | logs | remove
src/                       # Lambda code, ES modules, zero dependencies
├── index.mjs              # handler: routing, origin check, streaming response
├── agent.mjs              # agent loop on ConverseStream; events; usage accounting
├── prompt.mjs             # system prompt (static, cacheable) + per-request context
├── tools.mjs              # tool specs + handlers (find_open_times, book_meeting, message_owner)
├── slots.mjs              # availability rules -> open times; time-zone conversion incl. DST
├── limits.mjs             # per-visitor counters; spend reservation/settlement; notify-once flags
├── store.mjs              # DynamoDB repository + in-memory repository (tests, local dev)
├── notify.mjs             # SNS notifications with a global hourly cap; calendar links
├── ics.mjs                # iCalendar (.ics) text
├── profile.mjs            # parse/validate profile front matter + body
├── pricing.mjs            # per-model token prices (price list 2026-12-17) and cost math
├── validate.mjs           # email/name/text/tz/locale/uuid validators
└── config.mjs             # environment parsing with defaults
widget/widget.js           # embeddable widget (served by the function as /widget.js with config injected)
examples/profile.md        # sample profile (fictional person) with all settings documented
scripts/
├── make-profile.py        # draft profile.md from a live site (stdlib only)
├── check-profile.mjs      # validate profile.md locally (used by deploy.sh)
├── dev-server.mjs         # local server: demo page + widget + handler (mock or real Bedrock)
└── eval.mjs               # evaluation runner: per-model pass rate, cost, first-token latency
demo/index.html            # sample portfolio page for local and live tests
eval/cases.json            # evaluation set
test/*.test.mjs            # node:test unit tests
docs/architecture.md, docs/cost.md, docs/deployment-record.md
README.md, LICENSE (MIT)
```

**Structure Decision**: single repository like part 2's `serverless-webmail`: infrastructure at the root,
function code in `src/`, the widget as one file in `widget/`, helpers in `scripts/`. The blog post lives
outside the repo in `../blogs/03-portfolio-agent-on-aws/` with the other parts.

## Phase 0 and Phase 1 outputs

- [research.md](./research.md): R1 to R16, all unknowns resolved (model choice is settled by the
  evaluation in tasks, with Nova as the default family; see R2).
- [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md).

## Constitution Check (post-design)

Re-checked after Phase 1: still PASS. Two design points added during Phase 1 strengthen principles II and
III: the server only accepts a `time_id` it offered earlier in the same conversation, and the owner's SNS
notifications have a global hourly cap (SNS suspends an email subscription above 10 messages/second, and a
flood would bury the owner's inbox).

## Complexity Tracking

| Service | Why needed | Simpler alternative rejected because |
|---|---|---|
| Lambda function URL (not API Gateway) | Response streaming for word-by-word answers; free | HTTP APIs don't stream; REST API adds a resource tree and per-request price for no gain here |
| DynamoDB table | Atomic counters for limits and ceilings, conflict-free bookings, conversation history | In-memory counters don't survive across Lambda instances; S3 has no conditional atomic counters |
| SNS topic + email subscription | Owner notification without any email-sending setup, works for every reader | SES needs a verified identity and production access to be reliable; SNS email is free for 1,000/month |
| Bedrock Converse + own loop (not Bedrock Agents / AgentCore) | Streaming, any model, ~200 lines, no extra charges | Agents (classic) is closed to new customers since 2026-07-30; AgentCore Runtime has no anonymous inbound auth, so it would still need this proxy |
