# serverless-portfolio-agent: notes for Claude

An AI assistant for static websites on Amazon Bedrock: answers visitors from the owner's `profile.md`, books
meetings and passes messages, embedded with one `<script>` line. Part 3 of the author's portfolio-on-AWS blog
series; the post is in `../blogs/03-portfolio-agent-on-aws/` (see `../blogs/CLAUDE.md`).

## Status (2026-12-17)

- Built and tested end to end; local git only (author Abdul Raheem). **Not pushed to GitHub yet.** The post's
  Step 1 clones `github.com/XFarooqi/serverless-portfolio-agent`, so it must be pushed (with the author's
  explicit go-ahead) before the post is published.
- Live test results: `docs/deployment-record.md`. Procedure to repeat it: `docs/live-test.md`.
- Final evaluation (default model Nova 2 Lite, `global.` profile): 39/39; costs in `docs/cost.md`.

## Commands

```bash
npm test                                  # unit tests (node --test), no AWS
node scripts/dev-server.mjs --mock        # demo page + widget on http://localhost:8787, no AWS
node scripts/check-profile.mjs --strict profile.md
npm install --no-save @aws-sdk/client-bedrock-runtime   # only for the two commands below
AWS_PROFILE=<p> node scripts/eval.mjs --model global.amazon.nova-2-lite-v1:0 [--only id,id]
AWS_PROFILE=<p> node scripts/dev-server.mjs              # real model, local page
python3 -m venv .venv-lint && .venv-lint/bin/pip install -q cfn-lint && .venv-lint/bin/cfn-lint template.yaml
```

## Rules that keep it safe (don't weaken them)

- The model only **proposes** bookings and messages (`book_meeting`, `message_owner` emit a confirm card).
  The action runs only in `confirmPending()` on a request carrying the card's ID, with no model call. Prompt-only
  confirmation failed on every Nova model in testing (`specs/.../research.md` R17).
- Spending is reserved against the daily/monthly ceilings **before** each model call and settled after
  (`limits.mjs` Budget). Keep checks that cost nothing (origin, limits, pause) ahead of any model call.
- The widget renders model text as DOM text nodes only; links only http(s). Config injected into `widget.js`
  must stay `<`-escaped. Tests cover both.
- No message text, names or emails in logs; IPs only as daily-salted hashes; every table item has `expiresAt`.
- Never send email to an address a visitor typed. Notifications go to the owner via SNS only.
- CORS lives only in the function URL config; the function also rejects unknown `Origin` itself.
- Zero runtime dependencies (Node built-ins + the AWS SDK in the Lambda runtime). No build step.

## When changing things

- Prompt, tool or model changes: run the eval (a few cents) and read failing transcripts in `eval/results/`
  before judging; several "failures" turned out to be over-strict regexes, others were real.
- The eval clock is fixed at 2027-02-03 (an ordinary week). If you change `days_off` in `examples/profile.md`,
  keep the eval week clear of it.
- Infra or script changes: `cfn-lint`, `bash -n deploy.sh manage.sh` (must work in macOS bash 3.2 and
  CloudShell bash 5), then the live test from a clean clone.
- New features: use the spec-kit skills (`/speckit-specify` ... `/speckit-implement`); constitution in
  `.specify/memory/constitution.md`, feature 001 in `specs/001-portfolio-agent/`.

## Things learned the hard way

- Public function URLs need two permissions since Oct 2025 (`InvokeFunctionUrl` + `InvokeFunction` with
  `InvokedViaFunctionUrl`); CloudFormation adds neither.
- `global.` inference profiles need three IAM statements including the region-less foundation-model ARN.
- Nova writes `<thinking>`/`<response>` tags (filtered in `agent.mjs`) and sometimes announces a tool call
  without making it (one nudge in the loop fixes it).
- Bedrock `inputTokens` excludes cached tokens. Nova cache writes are free.
- Owner emails are read in proportional fonts: `Label: value` lines, one line per paragraph, commands with the
  domain so they paste as is.
- `.gitignore` must anchor `/profile.md`, or `examples/profile.md` is ignored too.

## AWS accounts and git

- Deploy and test only with the portfolio account's own AWS profile, never the machine's default profile.
  For tests, create a temporary IAM user and
  delete it after (`docs/live-test.md`). Ask the author before any AWS action that costs money or sends email.
- In the portfolio account, Claude models on Bedrock return `AccessDeniedException ... not available for this
  account` (quota 0); Lambda account concurrency is 10.
- Commits are local, authored `Abdul Raheem <58102434+XFarooqi@users.noreply.github.com>`, no AI co-author
  lines. Never push, create a remote repo, or open PRs without the author's explicit permission at that time.
