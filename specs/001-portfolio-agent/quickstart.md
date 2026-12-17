# Quickstart: validation scenarios

How to prove the feature works. Contracts: [http-api](./contracts/http-api.md), [tools](./contracts/tools.md),
[embed](./contracts/embed.md), [profile format](./contracts/profile-format.md).

## 1. Local, no AWS (every change)

```bash
node --test                                   # all unit tests pass
node scripts/check-profile.mjs examples/profile.md
node scripts/dev-server.mjs --mock            # http://localhost:8787 → demo page with the widget
```

Expected: the demo page shows the chat button; "What has Sam built?" streams a scripted answer; "Book a
call" shows time buttons; booking shows a confirmation card; a second booking of the same time in another tab
is refused; the 21st message in an hour gets the `rate_limited` notice (with `--limits-low`).

## 2. Model evaluation (real Bedrock, owner's account, cents)

```bash
AWS_PROFILE=<portfolio-account-profile> node scripts/eval.mjs --model us.amazon.nova-micro-v1:0
AWS_PROFILE=<portfolio-account-profile> node scripts/eval.mjs --model amazon.nova-lite-v1:0
AWS_PROFILE=<portfolio-account-profile> node scripts/eval.mjs --model global.amazon.nova-2-lite-v1:0
```

Expected per model: a summary line with pass rate by category, median time to first text, and cost.
Gate for the default model: SC-004 (≥95% answerable correct, 0 invented answers, 0 unconfirmed actions).

## 3. Live deploy (owner's account, us-east-1)

```bash
./deploy.sh example.com you@example.com       # first run copies examples/profile.md → profile.md and stops
nano profile.md                               # edit, then:
./deploy.sh example.com you@example.com       # deploys; prints the embed line
```

Expected: stack `portfolio-agent-example-com` in `CREATE_COMPLETE`; the embed line printed; an SNS
"Subscription Confirmation" email arrives; `curl <url>/health` returns `{"ok":true,...}`.

Then serve the demo page from an allowed origin (the test origin `http://localhost:8787` is allowed with
`EXTRA_ORIGINS`), paste the embed line, and run the US1, US2, US4, US5 acceptance scenarios from the spec.
Check the owner email for the booking and the message. Check `aws dynamodb scan` shows no plain IP
addresses and expiry on every item.

Abuse checks: 25 messages in a minute from one client → `rate_limited` after 20; set `DAILY_BUDGET_USD=0.001`
and send two messages → `budget` notice and one owner email; POST with `Origin: https://evil.example` → 403.

## 4. Removal

```bash
./manage.sh remove example.com
```

Expected: stack deleted (table and data included), log group deleted, nothing left that the template
created (`aws cloudformation describe-stacks` fails with "does not exist"; `aws logs describe-log-groups`
shows no `/aws/lambda/portfolio-agent-...`).
