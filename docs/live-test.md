# Live test: deploy, check, remove

The procedure used for `docs/deployment-record.md`. It runs in a real AWS account, costs about a cent of
Bedrock usage, and deletes everything at the end. Run it before publishing changes that touch the function,
the widget, the template or the scripts.

## 1. Credentials

Use a profile for the account you test in. A temporary IAM user with administrator rights, deleted at the
end, keeps the account's root user out of the test:

```bash
aws iam create-user --user-name portfolio-agent-test --tags Key=purpose,Value=portfolio-agent-blog-test
aws iam attach-user-policy --user-name portfolio-agent-test --policy-arn arn:aws:iam::aws:policy/AdministratorAccess
aws iam create-access-key --user-name portfolio-agent-test   # put the key in a profile only you can read
```

## 2. A test site (optional, for an HTTPS host like part 1's)

`scripts/live-test/demo-site.yaml` is a private S3 bucket behind CloudFront with Origin Access Control and
caching off, so page edits show immediately. It takes about four minutes.

```bash
aws cloudformation deploy --stack-name pa-demo-site --template-file scripts/live-test/demo-site.yaml \
  --tags purpose=portfolio-agent-blog-test
aws cloudformation describe-stacks --stack-name pa-demo-site --query 'Stacks[0].Outputs' --output table
```

Upload `demo/index.html` and `demo/spa.html` after step 3, with `__WIDGET_SRC__` replaced by the printed
`<function-url>widget.js`. Without a test site, use `EXTRA_ORIGINS=http://localhost:8787` and the dev server.

## 3. Deploy from a clean clone

Deploying from a fresh `git clone` catches files that never made it into git (it found a missing
`examples/profile.md` once).

```bash
git clone <repo> /tmp/pa-clean && cd /tmp/pa-clean
./deploy.sh <test-site-domain> <your email>          # creates profile.md and stops
./deploy.sh <test-site-domain> <your email>          # refuses the unedited example
sed -i '' '/<!-- replace this example -->/d' profile.md
EXTRA_ORIGINS=http://localhost:8787 ./deploy.sh <test-site-domain> <your email>
```

Confirm the SNS subscription email yourself (the first 1,000 notification emails a month are free).

## 4. Checks

```bash
export AGENT_URL=<function URL without the trailing slash> SITE_ORIGIN=https://<test-site-domain>
curl -s $AGENT_URL/health
node scripts/live-test/drive.mjs origin      # 403 origin_not_allowed
node scripts/live-test/drive.mjs question
node scripts/live-test/drive.mjs booking     # booking email to the owner
node scripts/live-test/drive.mjs message     # message email to the owner
node scripts/live-test/drive.mjs latency     # first text for 10 questions
node scripts/live-test/browser-check.cjs https://<test-site-domain> /tmp/shots
```

Then, in this order (the last ones use up the hour's per-visitor allowance):

- Ceiling: `DAILY_BUDGET_USD=0.001 ./deploy.sh <domain>`, ask one question (expect the `budget` notice and one
  owner email), then `DAILY_BUDGET_USD=1 ./deploy.sh <domain>`.
- Model routes: `MODEL_ID=us.amazon.nova-2-lite-v1:0` and `MODEL_ID=amazon.nova-lite-v1:0` with
  `./deploy.sh <domain>`, one question each, then back to the default. This exercises the three IAM shapes.
- `./manage.sh status|bookings|messages|pause|resume <domain>`.
- Stored data: `aws dynamodb scan` the table; every item has `expiresAt`, nothing looks like an IP address.
- Logs: `aws logs filter-log-events` on `/aws/lambda/portfolio-agent-...`; no message text, names or emails.
- `node scripts/live-test/drive.mjs flood` (expect `rate_limited` after 20 messages in the hour).
- Check the owner inbox: booking, message and ceiling emails, and that the `manage.sh` commands in them paste
  as is.

## 5. Remove everything

```bash
./manage.sh remove <domain>                                   # type the domain to confirm
aws s3 rm s3://<demo bucket> --recursive && aws cloudformation delete-stack --stack-name pa-demo-site
aws iam delete-access-key --user-name portfolio-agent-test --access-key-id <key id>
aws iam detach-user-policy --user-name portfolio-agent-test --policy-arn arn:aws:iam::aws:policy/AdministratorAccess
aws iam delete-user --user-name portfolio-agent-test
aws resourcegroupstaggingapi get-resources --tag-filters Key=purpose,Values=portfolio-agent-blog-test   # expect none
```

## Re-checking prices

`docs/cost.md` uses the AWS public price list (no credentials needed). For example, Bedrock in us-east-1:

```bash
curl -s https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/index.json -o offers.json
u=$(jq -r '.offers.AmazonBedrock.currentRegionIndexUrl' offers.json)
curl -s "https://pricing.us-east-1.amazonaws.com$u" -o regions.json
curl -s "https://pricing.us-east-1.amazonaws.com$(jq -r '.regions["us-east-1"].currentVersionUrl' regions.json)" -o bedrock.json
jq -r --arg pat 'nova 2 lite|nova lite|nova micro' -f scripts/live-test/prices.jq bedrock.json
```

Anthropic models are in the `AmazonBedrockFoundationModels` offer.
