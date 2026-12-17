<!--
Sync Impact Report (1.1.0, 2026-12-17)
- Version change: 1.0.0 → 1.1.0 (materially expanded guidance; no principle removed)
- Principle II: the "no email relay" rule gains one narrow, owner-chosen exception: the calendar invitation for a
  booking the visitor confirmed, sent by the owner's own calendar provider (Google Calendar), with fixed text apart
  from the visitor's name, inside the existing booking limits. Requested by the author for feature 003.
- Technology and operational constraints: optional integrations (Google Calendar, Amazon SES) keep their
  credentials in the project's table, never in code, logs or the browser.
- Templates checked: plan/spec/tasks templates need no change.
- Deferred TODOs: none

Sync Impact Report (1.0.0)
- Version change: template → 1.0.0 (initial ratification)
- Principles added: I. Cents a month, with a hard ceiling; II. Visitors are untrusted, privileges are least;
  III. Grounded answers, real actions only; IV. One line to embed, one command to deploy;
  V. Tested end to end before anyone reads about it; VI. Teach two readers, honestly
- Sections added: Technology and operational constraints; Workflow and quality gates; Governance
- Sections removed: none
- Templates checked: plan-template.md (Constitution Check gate reads this file at runtime, no edit needed),
  spec-template.md, tasks-template.md (no principle-specific task types required beyond the gates below)
- Deferred TODOs: none
-->

# Serverless Portfolio Agent Constitution

Part 3 of the "portfolio on AWS" series. Part 1 put a static portfolio on S3 + CloudFront for $0 a month.
Part 2 added email at the same domain for cents a month. This project adds an AI assistant to that site,
built on Amazon Bedrock, that answers visitors' questions and books meetings, delivered as a template any
static site can embed with one line. The blog post that teaches it lives in
`../blogs/03-portfolio-agent-on-aws/`.

## Core Principles

### I. Cents a month, with a hard ceiling

- At portfolio traffic (up to a few hundred conversations a month) the whole stack MUST cost cents to a
  few dollars a month, and every number we publish MUST come from the AWS price list or AWS docs, with the
  date it was checked.
- Every path that spends money per request (model tokens above all) MUST sit behind limits enforced in code
  *before* the money is spent: per visitor, per conversation, per day and per month. A billing alert alone is
  not a ceiling, because AWS billing data lags by hours.
- No always-on or minimum-fee resources by default: no NAT gateway, VPC endpoints, OpenSearch, provisioned
  throughput, customer-managed KMS keys, Secrets Manager secrets, or WAF. Anything optional that costs money
  MUST say what it costs where it is switched on.

Rationale: the endpoint is public and the model is paid per token, so "denial of wallet" is the main risk of
this project. The series promises predictable bills.

### II. Visitors are untrusted, privileges are least

- The browser MUST never hold AWS credentials. All AWS access happens server-side under one narrowly scoped
  role: named table, named model or inference profile, named topic.
- Every visitor message and every tool argument the model produces is untrusted input. Tools MUST validate
  everything server-side (formats, lengths, that a slot really exists and is free) and MUST only be able to
  do the narrow thing they are named for.
- Model output MUST be rendered as text in the browser, never as HTML. Links are allowed only for
  http(s) URLs.
- The system MUST NOT become an email relay: nothing visitor-controlled is ever sent to an address the
  visitor typed. Notifications go to the site owner only. One exception, when the owner switches it on: for a
  booking the visitor confirmed, the owner's own calendar provider (Google Calendar) may send that visitor the
  calendar invitation and, if the owner cancels, the cancellation. Its text is fixed except for the visitor's
  name (validated, no links); what the visitor wrote goes only to the owner; the booking limits (per visitor,
  per email address, per day) cap how often it can happen.
- Personal data (names, emails, chat text) is collected only when needed, kept for a short, stated period
  (expiry built into storage), and never written to logs in full. IP addresses are stored only as salted
  hashes.

Rationale: a chatbot on a personal site is a public, anonymous, prompt-injectable surface. The owner's
account, reputation and visitors' data must survive a hostile visitor.

### III. Grounded answers, real actions only

- The assistant MUST answer from the owner's own profile text and MUST say it doesn't know when the answer
  isn't there, offering to pass the question to the owner. It MUST NOT invent projects, prices, dates or
  availability.
- Anything that looks like an action (a booked meeting, a message sent) MUST be shown to the visitor from
  the tool's actual result, never from model text, so the model cannot claim something that didn't happen.
- Times and dates MUST be computed by code, in both the owner's and the visitor's time zones. The model
  never does time-zone arithmetic.
- Requests outside the configured scope are declined politely and steered back.

Rationale: a wrong answer on a portfolio costs the owner a client; a fake "you're booked" costs more.

### IV. One line to embed, one command to deploy

- Embedding MUST be a single `<script>` tag on any static site (plain HTML, React/Vite/Astro/Next static
  export, the part-1 S3 site), with optional `data-` attributes for looks.
- Deploying MUST be one command in AWS CloudShell, re-runnable safely, using only tools CloudShell already
  has. Removing it MUST be documented and complete.
- Runtime code MUST have zero third-party dependencies: the Lambda uses only Node.js built-ins and the AWS
  SDK bundled in the Lambda runtime; the widget is one dependency-free file with its styles isolated from
  the host page.
- Prefer the smallest AWS building block that meets the requirement. Every extra service MUST be justified
  in the plan's complexity table.

Rationale: readers of this series include first-time AWS users. Every extra tool, build step or service is a
place where the tutorial breaks.

### V. Tested end to end before anyone reads about it

- Every module has automated tests with the Node.js built-in test runner, including time zones (DST),
  limits and budget ceilings, input validation and the widget's rendering of hostile text.
- Agent behaviour is checked with a written evaluation set (grounded answers, unknown answers, off-topic,
  prompt injection, booking flows) run against the real model before a default model is chosen.
- Before the post is final, the template MUST be deployed from a clean copy in a real AWS account by
  following the post word for word, and then removed by following the post. Anything not tested this way
  MUST be stated as untested in the post.

Rationale: parts 1 and 2 were both followed end to end in real accounts before publishing, and both runs found
bugs the code review missed.

### VI. Teach two readers, honestly

- The post MUST be written with the `blog-writer` skill and the author's voice profile: a beginner path
  that works step by step, plus design notes for experienced readers; "we", not "you"; no build-diary lines;
  no vendor comparisons; jargon defined at first use.
- Every number, command, price and console label in the post MUST be verified against this repo, the AWS
  price list or a live run. Nothing invented.
- Existing files in `../blogs/` MUST NOT be changed, overwritten or deleted; part 3 gets its own new folder,
  and any revision goes into new files or a `-v2` folder.

Rationale: the author publishes on AWS Builder Center for professionals and beginners; credibility depends on
every step working.

## Technology and operational constraints

- Region: `us-east-1` by default (same as parts 1 and 2), overridable.
- Compute: one AWS Lambda function (Node.js managed runtime, arm64) behind a Lambda function URL with
  response streaming. Storage: one DynamoDB on-demand table with item expiry. Notifications: one SNS topic
  with the owner's email subscription. Model: Amazon Bedrock Runtime Converse/ConverseStream API with tool
  use, model chosen by a parameter.
- Infrastructure as code: one CloudFormation template plus one bash deploy script. No CDK, no SAM build, no
  npm install at deploy time.
- Owner content: one Markdown profile file the owner edits; size-capped; public information only.
- Defaults that protect cost and privacy are on out of the box; loosening them is an explicit setting.
- Optional integrations (Google Calendar, Amazon SES for the owner's emails) are switched on by the owner and keep
  their credentials in the project's table: never in code, logs, the widget or responses to visitors.

## Workflow and quality gates

- Spec-driven: constitution → specify → clarify → plan → tasks → analyze → implement (GitHub spec-kit).
  Each plan includes a Constitution Check; violations need a written justification or a redesign.
- Gates before "done": all unit tests pass; the evaluation set passes at the agreed threshold;
  `aws cloudformation validate-template` passes; a live deploy-test-remove run is recorded in
  `docs/deployment-record.md`; the post passes `ai_tells.py` (PASS, score under 5) and `clean_unicode.py`.
- Git: commits are local. Nothing is pushed, and no remote, pull request or release is created, without the
  owner's explicit permission at that time. The owner is the only author and committer
  (`Abdul Raheem <58102434+XFarooqi@users.noreply.github.com>`); no AI co-author lines.
- Nothing is published to the web from this workflow. AWS resources created for testing are deleted after
  the test, and that deletion is verified.

## Governance

- This constitution overrides other habits in this repo. When the plan, tasks or code conflict with it, the
  constitution wins or is amended first.
- Amendments: edit this file, bump the version (MAJOR for removing or redefining a principle, MINOR for a new
  principle or materially expanded guidance, PATCH for wording), update the date and the Sync Impact Report.
- Every `/speckit-plan` and `/speckit-analyze` run checks compliance with each principle above and records
  the result.

**Version**: 1.1.0 | **Ratified**: 2026-12-17 | **Last Amended**: 2026-12-17
