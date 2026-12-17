# serverless-portfolio-agent

An AI assistant for your static website, running on Amazon Bedrock in your own AWS account. It answers
visitors' questions about you from a profile you write, offers open times from your working hours and books
meetings, and passes messages to you by email. It also gives you a booking calendar with a shareable link, a
private owner page for your hours and days off, and a connection to the calendar you already use. You add it to
any static site with one line of HTML.

```html
<script src="https://<your-function-url>/widget.js" defer></script>
```

![The assistant on a demo portfolio: a visitor asks about the owner's work and books a call](docs/screenshots/widget-booking.png)

Part 3 of a blog series: part 1 hosts a portfolio on S3 and CloudFront for $0 a month, part 2 adds email at
the same domain with [serverless-webmail](https://github.com/XFarooqi/serverless-webmail). This works with any static site,
whether or not you followed those.

## What it does

- Answers questions about you, your work, services, rates and availability, only from your `profile.md`.
  When the answer isn't there, it says so and offers to pass the question on, instead of guessing.
- Gives short answers on topics in your field, and politely declines unrelated jobs (homework, essays, code).
- Offers open meeting times in the visitor's time zone, computed from your working hours minus existing
  bookings. Nothing is booked until the visitor clicks **Confirm booking** on a card that shows the exact
  details. You get an email with the details and add-to-calendar links; the visitor gets Google, Outlook and
  `.ics` buttons.
- Passes messages to you, again only after the visitor clicks **Send message**.
- A booking calendar without chat: a link you can share (`/book`), an inline calendar on any page, and **Pick a
  time** in the chat. Visitors pick a day and a time in their own time zone; booked times disappear for everyone.
  No model call, so it keeps working when the assistant is paused. See [docs/calendar.md](docs/calendar.md).
- A private owner page (sign in with a one-time emailed link): hours with several ranges per day, days off,
  meeting rules, a 7-day preview, bookings with cancel, pause. Changes reach visitors within a minute, no redeploy.
- Google Calendar, connected on the owner page: each booking becomes an event with a Google Meet link and Google emails
  the visitor an invitation; your Google busy times block bookings. Optional; about 10 minutes of setup.
- Your emails from your own domain through Amazon SES (`NOTIFY_FROM`), as formatted emails with buttons; otherwise AWS
  notification emails.
- A meeting link for every booking: by default a new private [Jitsi Meet](https://meet.jit.si) room (free and open
  source; no API or account to set up, you sign in when you start the call), or your own Zoom/Meet/Teams link.
- Your own calendar both ways: paste the private iCal address of Google, Outlook or iCloud and your busy events
  hide those times (only start and end times are read); add a private bookings link to your calendar app, and
  every booking email has a one-click calendar file.
- Replies in the visitor's language, streams answers word by word, works on phones, follows light and dark
  mode, and keeps its styles away from your page.

## How it works

One Lambda function behind a public function URL (with response streaming) runs a small agent loop on the
Bedrock Converse API. The model can call three tools: find open times, propose a booking, propose a message.
A DynamoDB table keeps conversations, bookings, rate limits and spending counters; an SNS topic emails you.
The same function serves the booking calendar, the owner page and the bookings feed, and reads your connected
calendars with its own iCal reader. No servers, no containers, no npm install, no third-party packages.
Details: [docs/architecture.md](docs/architecture.md).

The model never acts on its own: proposals become actions only when the visitor clicks, and the function
checks every argument. Spending is capped in code before each model call (per visitor, per day, per month),
not only by a billing alarm.

## What it costs

Measured with the evaluation set (cost per visitor message, cache included) and AWS's published prices for
us-east-1, checked 2026-12-17. See [docs/cost.md](docs/cost.md) for the working.

| Conversations a month (4 messages each) | Model cost, realistic | If no answer hit the prompt cache |
|---|---|---|
| 30 | $0.11 | $0.19 |
| 100 | $0.36 | $0.63 |
| 300 | $1.08 | $1.88 |

Default model Amazon Nova 2 Lite (`global.` profile): $0.30 per million input tokens, $2.50 per million output
tokens, $0.075 per million cached tokens. Clicking a confirmation card makes no model call.

Lambda, DynamoDB, SNS email and CloudWatch Logs at this scale fit inside their free tiers or cost fractions
of a cent. The booking calendar and owner page make no model calls: 300 calendar views and 20 bookings a month
add well under one cent. The default ceilings are $1 a day and $5 a month for model calls; when one is reached, visitors
see your contact link instead of an answer and you get one email.

## Deploy (AWS CloudShell, about 15 minutes)

You need an AWS account on the Paid plan, a static site where you can add a line of HTML, and an email
address for notifications.

1. Open the AWS console, set the region (top right) to **US East (N. Virginia)**, and open **CloudShell**.
2. Get the code:

   ```bash
   git clone https://github.com/XFarooqi/serverless-portfolio-agent.git
   cd serverless-portfolio-agent
   ```

3. Run the deploy script with your domain and your email. The first run creates `profile.md` and stops:

   ```bash
   ./deploy.sh example.com you@example.com
   ```

4. Write your profile (`nano profile.md`; see [The profile](#the-profile)). To start from your live site:
   `python3 scripts/make-profile.py https://example.com > draft.md`, then copy what you want into
   `profile.md`.
5. Run the same command again. It deploys in about a minute and prints your embed line, your booking
   calendar link (`/book`) and your owner page (`/owner`).
6. Confirm the "AWS Notification - Subscription Confirmation" email, or booking emails won't reach you.
7. Paste the line before `</body>` on every page of your site and publish. On a part 1 site: upload the
   changed HTML to the bucket and create a CloudFront invalidation for `/*`.

Your site's addresses `https://example.com` and `https://www.example.com` are allowed automatically. For
other hosts (a `github.io` page, a preview URL, `http://localhost:8080` for testing), add
`EXTRA_ORIGINS=https://me.github.io,http://localhost:8080` in front of the command.

## The profile

`profile.md` has a settings block, then free text in Markdown. The assistant answers only from the text, so
write what visitors ask: what you do and for whom, projects with numbers, skills, availability, how you
price work, where you're based, how to start working with you, and an FAQ. Everything in it is public.
Lines inside `<!-- -->` are notes for you and never reach the model. [examples/profile.md](examples/profile.md)
shows every setting:

| Setting | Example | Default |
|---|---|---|
| `name` | `Sam Rivera` | required |
| `title`, `greeting`, `suggestions` (up to 3), `accent` | chat header, first message, buttons, color | from your name |
| `site`, `contact` | `https://example.com/#contact` | shown when the assistant can't help |
| `field` | `cloud architecture and web development` | what "your field" means |
| `bookings` | `on` / `off` | `on` |
| `timezone` | `Europe/London` | required when bookings are on |
| `days`, `hours` | `Mon, Tue, Wed, Thu, Fri`, `10:00-16:00` | weekdays 10:00-16:00 |
| `meeting_minutes`, `buffer_minutes` | `30`, `15` | 30, 15 |
| `notice_hours`, `horizon_days`, `max_per_day` | `12`, `14`, `3` | 12, 14, 3 |
| `days_off` | `2026-12-24..2027-01-01, 2027-04-02` | none (holidays, leave) |
| `meeting_link` | `jitsi` (a new room per booking) or your own `https://` link | none (you send one) |
| `booking_page` | `https://example.com/book/` | the function's `/book` address |

`deploy.sh` checks the file and refuses to deploy the unedited example. After editing, run it again.

## The embed line

```html
<script src="https://abc123.lambda-url.us-east-1.on.aws/widget.js" defer></script>
```

Optional attributes on the same tag: `data-accent="#7c3aed"`, `data-position="left"`, `data-title="Ask me"`,
`data-open="true"`, `data-chat="off"` (no chat button; calendars still appear), `data-theme="dark"` or `"light"`
(fixes the look for sites that are always dark or light; by default it follows the visitor's setting). If your site sends a Content
Security Policy, allow the function URL's host in `script-src` and `connect-src`.

To show the booking calendar on a page, add an empty element anywhere on a page that has the line above:

```html
<div data-portfolio-calendar></div>
```

![The booking calendar on a phone in dark mode, in the visitor's time zone](docs/screenshots/calendar-phone-dark.png)

## Choosing a model

The default is Amazon Nova 2 Lite through the `global.` inference profile (`global.amazon.nova-2-lite-v1:0`),
chosen with the evaluation set in `eval/`: 38 of 39 cases in the last full run (results and the other models in
[docs/cost.md](docs/cost.md)). The `us.` profile keeps processing in the United States for 10% more. Amazon Nova models work in every account with no extra step. To use another
model, set `MODEL_ID` and rerun:

```bash
MODEL_ID=global.amazon.nova-2-lite-v1:0 ./deploy.sh example.com
```

Anthropic Claude models are sold through AWS Marketplace. `deploy.sh` makes the first call that subscribes
your account, and checks your quota first: some accounts have 0 tokens per minute for newer Claude models,
or get `AccessDeniedException: ... is not available for this account`. In that case request a quota increase
in Service Quotas or stay on Nova.

## Limits, ceilings and privacy

| What | Default | Change with |
|---|---|---|
| Model spending | $1 a day, $5 a month | `DAILY_BUDGET_USD=2 MONTHLY_BUDGET_USD=10 ./deploy.sh example.com` |
| Chat transcripts kept | 7 days | `KEEP_CONVERSATIONS_DAYS=3 ./deploy.sh example.com` |
| Messages per visitor | 20 an hour, 60 a day | `LIMIT_MESSAGES_PER_HOUR`, `LIMIT_MESSAGES_PER_DAY` |
| Conversation length | 30 visitor messages, 1,000 characters each | `LIMIT_TURNS_PER_CONVERSATION` |
| Bookings | 2 per visitor a day, 1 per email address a day | `LIMIT_BOOKINGS_PER_DAY`, `LIMIT_BOOKINGS_PER_EMAIL_PER_DAY` |
| Messages to you | 3 per visitor a day; at most 30 emails an hour in total | `LIMIT_OWNER_MESSAGES_PER_DAY`, `LIMIT_NOTIFICATIONS_PER_HOUR` |

The `LIMIT_*` values are environment variables of the function: add them under `Environment: Variables:` in
`template.yaml` and rerun `deploy.sh`.

Visitors are identified only by a hash of their IP address with a salt that changes daily; the address is
never stored. Logs record token counts and outcomes, never message text, names or emails. Bookings are kept
30 days after the meeting and messages 90 days. The widget tells visitors what is stored and for how long.

## Day to day

Most of it happens on your owner page, `https://<function-url>/owner` (sign in with a link sent to your
notification email): hours, days off, connected calendars, bookings, pause. From CloudShell:

```bash
./manage.sh status   example.com                    # embed line, model, spend today and this month
./manage.sh owner-link example.com                  # a sign-in link for the owner page, without email
./manage.sh bookings example.com                    # upcoming meetings
./manage.sh cancel   example.com 2026-12-21T10:00Z  # free a time (then email the visitor yourself)
./manage.sh messages example.com                    # messages visitors left
./manage.sh pause    example.com                    # stop answering (no cost) until resume
./manage.sh resume   example.com
./manage.sh logs     example.com                    # last hour of logs
```

## Remove it

```bash
./manage.sh remove example.com
```

It asks you to type the domain, deletes the stack (function, URL, table with all stored data, topic, role)
and the log group, then waits until they're gone. Remove the `<script>` line from your site too, and the
bookings subscription from your calendar app if you added it.

## Develop and test locally

```bash
npm test                                   # unit tests, no AWS
node scripts/dev-server.mjs --mock         # http://localhost:8787 demo page with a rule-based stand-in model
                                           # also /book and /owner; sign-in links and emails print in the terminal
node scripts/dev-server.mjs --mock --calendar-fixtures   # connect https://fixtures.test/google.ics on /owner
node scripts/live-test/calendar-check.cjs http://localhost:8787 /tmp/shots   # real-browser calendar checks
npm install --no-save @aws-sdk/client-bedrock-runtime
AWS_PROFILE=you node scripts/dev-server.mjs              # the same page with a real Bedrock model
AWS_PROFILE=you node scripts/eval.mjs --model global.amazon.nova-2-lite-v1:0   # evaluation set, a few cents
```

Before publishing a change that touches the function, widget, template or scripts, run the live test in
[docs/live-test.md](docs/live-test.md): deploy from a clean clone, drive it with `scripts/live-test/`, remove
everything. The last run is recorded in [docs/deployment-record.md](docs/deployment-record.md).

The spec-driven design documents (GitHub spec-kit) are in [specs/001-portfolio-agent/](specs/001-portfolio-agent/)
(the assistant), [specs/002-booking-calendar/](specs/002-booking-calendar/) (calendar, owner page, calendar
connection) and [specs/003-google-calendar-invites/](specs/003-google-calendar-invites/) (Google Calendar, emails from your
domain): spec, plan, research with sources, data model, contracts and tasks.

## Project layout

```
template.yaml      CloudFormation: table, topic, role, log group, function, function URL
deploy.sh          one-command deploy and update
manage.sh          status, owner-link, bookings, cancel, messages, pause, resume, logs, remove
src/               the function (Node.js, no dependencies beyond the AWS SDK in the Lambda runtime)
widget/widget.js   the embeddable widget: chat and booking calendar (one file, no dependencies)
pages/             the shareable /book page and the owner page, served by the function
examples/          sample profile (a fictional person)
scripts/           profile helper, local dev server, evaluation runner, live-test tools
eval/cases.json    the evaluation set
test/              unit tests (node --test), with sample calendar files in test/fixtures/ical/
docs/              architecture, cost, calendar guide, live-test procedure, deployment record
```

## License

MIT
