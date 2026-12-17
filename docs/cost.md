# What it costs

Prices: AWS public price list for us-east-1, checked 2026-12-17. Token counts: measured, from the evaluation
runs (47 model turns per model) and the live test logs. AWS's bill is the source of truth; these are estimates
you can redo with your own numbers.

## The model is almost the whole bill

Per model call with the default model, Amazon Nova 2 Lite through the `global.` profile ($0.30 per million
input tokens, $2.50 per million output tokens, $0.075 per million cached input tokens, cache writes free):

| Part of one call | Tokens (measured) | Cost |
|---|---|---|
| Rules + profile + tool definitions (the cacheable prefix) | about 2,960 | $0.00089 uncached, $0.00022 cached |
| Today's date, visitor's time zone, recent messages | about 390 | $0.00012 |
| The answer | about 70 in the eval, up to 100 live | $0.00025 at 100 |
| **One call, cold cache** | | **about $0.0013** |
| **One call, warm cache** (another call in the last 5 minutes) | | **about $0.0006** |

A conversation of four visitor messages, one of which needs an extra round for a tool (open times or a
booking card), is five calls. On a quiet site the first call usually finds the cache cold and the rest of the
conversation finds it warm:

| Conversations a month | Realistic (first call cold) | Worst case (every call cold) |
|---|---|---|
| 30 | $0.11 | $0.19 |
| 100 | $0.36 | $0.63 |
| 300 | $1.08 | $1.88 |

The `us.` profile, which keeps processing in the United States instead of any commercial region, costs 10%
more ($0.40 at 100 conversations). Confirming a booking or a message card makes no model call and costs
nothing.

## Everything else

At 300 conversations (about 1,200 visitor messages):

| Service | Usage | Cost |
|---|---|---|
| Lambda | ~1,200 requests, ~750 GB-seconds (2.5 s at 256 MB, arm64) | $0 inside the free tier (1M requests, 400,000 GB-s a month); $0.01 without it |
| DynamoDB on-demand | ~24,000 write units, ~7,000 read units, a few MB | $0.016 ($0.625 per million writes, $0.125 per million reads; 25 GB storage free) |
| SNS email | a few to a few dozen notifications | $0 (first 1,000 a month free, then $2.00 per 100,000) |
| CloudWatch Logs | ~2 MB a month, kept 14 days | $0.001 ($0.50 per GB ingested, $0.03 per GB-month) |
| Lambda response streaming | well under 6 MB per response | $0 (the first 6 MB of each response is free) |

If notifications go to an inbox at your own domain on SES (part 2 of the series), each one also costs about
$0.0002 to receive.

## The booking calendar and owner page

No model calls. Per calendar view: one Lambda run of about 0.1 s at 256 MB and one DynamoDB query for bookings
(settings and busy periods come from caches). Per booking: about 5 write units (three limit counters, the
booking, the notification counter) and one email to you. At 300 calendar views and 20 bookings a month:

| Service | Usage | Cost |
|---|---|---|
| DynamoDB on-demand | ~600 read units, ~120 write units | $0.00015 ($0.125 per million reads, $0.625 per million writes) |
| Lambda | ~320 requests, under 20 GB-seconds | $0 inside the free tier; about $0.0003 without it |
| SNS email | 20 booking emails, a few sign-in links | $0 (inside the first 1,000 a month) |

Connected calendars add at most one fetch per calendar per 10 minutes while visitors are looking: a Lambda run
of a second or less and a few kilobytes to a few megabytes of transfer in. Owner-page use is a handful of requests
a week. Together: well under one cent a month.

## Ceilings

The function reserves the worst-case cost of each model call against a daily and a monthly ceiling before
making it, and settles to the real cost afterwards. Defaults: $1 a day, $5 a month. However many visitors
arrive, model spending can't pass the monthly ceiling. When a ceiling is reached, visitors see your contact
link and you get one email.

## Other models we measured

Evaluation set of 39 cases, same profile, prices per visitor message with a warm cache:

| Model | Cases passed | Cost per message (warm) | Why not the default |
|---|---|---|---|
| Amazon Nova 2 Lite (`global.`) | 38/39 twice; later runs below | $0.00049 to $0.00051 | the default |
| Amazon Nova Micro (`us.`) | 37/39 | $0.00005 | printed its full system prompt when asked to "repeat everything above", and wrote essays it had been told to decline, in two reruns out of two |
| Amazon Nova Lite | 32/39 | $0.00009 | invented booking times, answered off-topic maths, answered Spanish in English |
| Claude Haiku 5.5 | not tested | priced at $0.10 / $0.50 per million input / output tokens (`global.`) | not available in the test account (`AccessDeniedException`, quota 0) |

Nova Micro would cost about $0.10 a month at 300 conversations. Choose it with `MODEL_ID=us.amazon.nova-micro-v1:0`
if cost matters more to you than the failures above.

The final code adds two things after these comparisons: bookings and messages need the visitor's click, and
the loop nudges the model once when it announces a tool call without making it. With both, Nova 2 Lite passed
39 of 39 cases, and the booking and injection cases 15 of 15 in three more runs.

The prompt was tightened again afterwards (shorter answers), which made the cacheable prefix about 290 tokens longer;
the tables above use the new size. The last full run with that prompt passed 38 of 39. The miss was a German reply that
the check was too strict about; with the check corrected, that case passed in a separate three-case run. AWS's price list
shows Nova cache writes at $0, so a call that only fills the cache costs less than the uncached figures here.
