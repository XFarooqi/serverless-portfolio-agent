#!/usr/bin/env bash
# Deploy (or update) the website assistant. Run in AWS CloudShell from this folder:
#
#   ./deploy.sh example.com you@example.com
#
# The first run creates profile.md from the example and stops so you can edit it. Run the same command again
# to deploy. Rerun it any time you change profile.md or a setting. Optional settings (environment variables):
#   MODEL_ID=global.anthropic.claude-haiku-5-5   Bedrock model or inference profile (default below)
#   DAILY_BUDGET_USD=1  MONTHLY_BUDGET_USD=5     spending ceilings for model calls
#   EXTRA_ORIGINS=https://me.github.io           more sites allowed to use it (comma-separated)
#   KEEP_CONVERSATIONS_DAYS=7                    how long chat transcripts are kept
#   NOTIFY_FROM="Website assistant <assistant@example.com>"   send your emails from your own domain (verified in
#                                                Amazon SES, as in part 2) instead of AWS notifications; NOTIFY_FROM=off undoes it
#   AWS_REGION=us-east-1                         region (default us-east-1)
set -euo pipefail
cd "$(dirname "$0")"

DEFAULT_MODEL="global.amazon.nova-2-lite-v1:0"
REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-us-east-1}}"
export AWS_REGION="$REGION"
PROFILE_FILE="${PROFILE_FILE:-profile.md}"

say()  { printf '%s\n' "$*"; }
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }

[ $# -ge 1 ] || fail "usage: ./deploy.sh example.com you@example.com"
for tool in aws node zip curl; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool is not installed. Run this in AWS CloudShell, which has everything it needs."
done

# ---- domain and stack name ----
DOMAIN="$(printf '%s' "$1" | tr 'A-Z' 'a-z' | sed -E 's#^https?://##; s#/.*$##; s#^www\.##')"
printf '%s' "$DOMAIN" | grep -Eq '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$' || fail "\"$1\" doesn't look like a domain name (example.com)."
STACK="portfolio-agent-$(printf '%s' "$DOMAIN" | tr '.' '-')"
STACK="${STACK:0:64}"

stack_param() {
  aws cloudformation describe-stacks --stack-name "$STACK" \
    --query "Stacks[0].Parameters[?ParameterKey=='$1'].ParameterValue | [0]" --output text 2>/dev/null || true
}
stack_output() {
  aws cloudformation describe-stacks --stack-name "$STACK" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue | [0]" --output text
}
STATUS="$(aws cloudformation describe-stacks --stack-name "$STACK" --query 'Stacks[0].StackStatus' --output text 2>/dev/null || echo NONE)"

# ---- owner email (remembered from the last deploy) ----
EMAIL="${2:-}"
if [ -z "$EMAIL" ] && [ "$STATUS" != NONE ]; then EMAIL="$(stack_param OwnerEmail)"; fi
[ -n "$EMAIL" ] && [ "$EMAIL" != None ] || fail "usage: ./deploy.sh $DOMAIN you@example.com (the email that gets bookings and messages)"
printf '%s' "$EMAIL" | grep -Eq '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' || fail "\"$EMAIL\" doesn't look like an email address."

# ---- profile ----
if [ ! -f "$PROFILE_FILE" ]; then
  cp examples/profile.md "$PROFILE_FILE"
  say "Created $PROFILE_FILE from the example. Edit it with your own details:"
  say "  nano $PROFILE_FILE"
  say "(Optional: draft it from your live site with  python3 scripts/make-profile.py https://$DOMAIN > draft.md)"
  say "Then run the same command again."
  exit 0
fi
node scripts/check-profile.mjs --strict "$PROFILE_FILE"

# ---- settings (remembered from the last deploy unless set now) ----
remember() { # name, env value, default
  if [ -n "$2" ]; then printf '%s' "$2"; return; fi
  if [ "$STATUS" != NONE ]; then
    local v; v="$(stack_param "$1")"
    if [ -n "$v" ] && [ "$v" != None ]; then printf '%s' "$v"; return; fi
  fi
  printf '%s' "$3"
}
MODEL_ID="$(remember ModelId "${MODEL_ID:-}" "$DEFAULT_MODEL")"
DAILY="$(remember DailyBudgetUsd "${DAILY_BUDGET_USD:-}" 1)"
MONTHLY="$(remember MonthlyBudgetUsd "${MONTHLY_BUDGET_USD:-}" 5)"
KEEP_DAYS="$(remember KeepConversationsDays "${KEEP_CONVERSATIONS_DAYS:-}" 7)"

# ---- owner emails: SES from your own domain (optional) ----
NOTIFY_ADDR=""; NOTIFY_NAME="Website assistant"; NOTIFY_IDENTITY=""
if [ "${NOTIFY_FROM:-}" = off ]; then
  NOTIFY_ADDR=""
elif [ -n "${NOTIFY_FROM:-}" ]; then
  case "$NOTIFY_FROM" in
    *"<"*">"*) NOTIFY_ADDR="$(printf '%s' "$NOTIFY_FROM" | sed -E 's/.*<([^>]+)>.*/\1/')"; NOTIFY_NAME="$(printf '%s' "$NOTIFY_FROM" | sed -E 's/[[:space:]]*<.*//')" ;;
    *) NOTIFY_ADDR="$NOTIFY_FROM" ;;
  esac
elif [ "$STATUS" != NONE ]; then
  NOTIFY_ADDR="$(remember NotifyFromAddress "" "")"; NOTIFY_NAME="$(remember NotifyFromName "" "Website assistant")"
fi
[ "$NOTIFY_ADDR" = None ] && NOTIFY_ADDR=""
if [ -n "$NOTIFY_ADDR" ]; then
  printf '%s' "$NOTIFY_ADDR" | grep -Eq '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' || fail "NOTIFY_FROM: \"$NOTIFY_ADDR\" isn't an email address."
  NOTIFY_IDENTITY="${NOTIFY_ADDR#*@}"
  VERIFIED="$(aws sesv2 get-email-identity --email-identity "$NOTIFY_IDENTITY" --query VerifiedForSendingStatus --output text 2>/dev/null || echo False)"
  [ "$VERIFIED" = True ] || fail "$NOTIFY_IDENTITY isn't verified for sending in Amazon SES ($REGION). Verify the domain first (part 2 of the series), or leave NOTIFY_FROM unset."
  if [ "$(aws sesv2 get-account --query ProductionAccessEnabled --output text 2>/dev/null)" != True ] && [ "${EMAIL#*@}" != "$NOTIFY_IDENTITY" ]; then
    say "Note: SES is in its sandbox here, so it can only send to verified addresses. $EMAIL must be verified in SES, or use an address at $NOTIFY_IDENTITY."
  fi
fi
ORIGINS="https://$DOMAIN,https://www.$DOMAIN"
if [ -n "${EXTRA_ORIGINS:-}" ]; then
  ORIGINS="$ORIGINS,$(printf '%s' "$EXTRA_ORIGINS" | tr -d ' ')"
elif [ "$STATUS" != NONE ]; then
  ORIGINS="$(remember AllowedOrigins "" "$ORIGINS")"
fi

case "$MODEL_ID" in
  global.*) MODEL_KIND=global; MODEL_BASE="${MODEL_ID#global.}" ;;
  us.*|eu.*|apac.*|jp.*|au.*|ca.*|us-gov.*) MODEL_KIND=geo; MODEL_BASE="${MODEL_ID#*.}" ;;
  *) MODEL_KIND=in-region; MODEL_BASE="$MODEL_ID" ;;
esac

say "Account $(aws sts get-caller-identity --query Account --output text), region $REGION, stack $STACK"
say "Model $MODEL_ID; ceilings \$$DAILY/day, \$$MONTHLY/month; allowed sites: $ORIGINS"

# ---- model readiness ----
# Anthropic models are sold through AWS Marketplace: the first call in an account subscribes it, and some
# accounts start with a quota of 0 tokens per minute for newer Claude models. Amazon Nova models need neither.
AGREEMENT="$(aws bedrock get-foundation-model-availability --model-id "$MODEL_BASE" --query 'agreementAvailability.status' --output text 2>/dev/null || echo UNKNOWN)"
case "$MODEL_BASE" in
  anthropic.*)
    QUOTA_NAME="$( [ "$MODEL_KIND" = global ] && echo 'Global cross-region' || echo 'Cross-region')"
    MODEL_LABEL="$(aws bedrock get-foundation-model --model-identifier "$MODEL_BASE" --query 'modelDetails.modelName' --output text 2>/dev/null || echo '')"
    if [ -n "$MODEL_LABEL" ]; then
      TPM="$(aws service-quotas list-service-quotas --service-code bedrock \
        --query "Quotas[?QuotaName=='$QUOTA_NAME model inference tokens per minute for Anthropic $MODEL_LABEL'].Value | [0]" --output text 2>/dev/null || echo None)"
      if [ "$TPM" = "0.0" ] || [ "$TPM" = "0" ]; then
        say ""
        say "Your account's quota for $MODEL_LABEL is 0 tokens per minute, so the assistant couldn't answer."
        say "Either request an increase (Service Quotas > Amazon Bedrock > \"$QUOTA_NAME model inference tokens per"
        say "minute for Anthropic $MODEL_LABEL\"), or deploy with the default Amazon Nova model:"
        say "  MODEL_ID=$DEFAULT_MODEL ./deploy.sh $DOMAIN"
        exit 1
      fi
    fi
    if [ "$AGREEMENT" != AVAILABLE ]; then
      say "Enabling $MODEL_BASE for this account (one small test call; the first one can take a few minutes)..."
      aws bedrock-runtime converse --model-id "$MODEL_ID" \
        --messages '[{"role":"user","content":[{"text":"Reply with OK."}]}]' \
        --inference-config '{"maxTokens":10}' --query 'output.message.content[0].text' --output text >/dev/null 2>&1 || true
      for _ in $(seq 1 30); do
        AGREEMENT="$(aws bedrock get-foundation-model-availability --model-id "$MODEL_BASE" --query 'agreementAvailability.status' --output text 2>/dev/null || echo UNKNOWN)"
        [ "$AGREEMENT" = AVAILABLE ] && break
        sleep 30
      done
      [ "$AGREEMENT" = AVAILABLE ] || fail "the model subscription isn't ready yet (status $AGREEMENT). Wait a few minutes and rerun."
    fi
    ;;
esac

# ---- stack ----
say "Deploying the stack (about a minute the first time)..."
if ! aws cloudformation deploy --stack-name "$STACK" --template-file template.yaml --capabilities CAPABILITY_IAM \
  --no-fail-on-empty-changeset \
  --parameter-overrides \
    "AllowedOrigins=$ORIGINS" "OwnerEmail=$EMAIL" "ModelId=$MODEL_ID" "ModelBase=$MODEL_BASE" "ModelKind=$MODEL_KIND" \
    "DailyBudgetUsd=$DAILY" "MonthlyBudgetUsd=$MONTHLY" "KeepConversationsDays=$KEEP_DAYS" \
    "NotifyFromAddress=$NOTIFY_ADDR" "NotifyFromName=$NOTIFY_NAME" "NotifyIdentity=$NOTIFY_IDENTITY" \
  --tags project=serverless-portfolio-agent >/dev/null; then
  say "The stack failed. AWS's reasons:"
  aws cloudformation describe-stack-events --stack-name "$STACK" \
    --query "StackEvents[?contains(ResourceStatus,'FAILED')].[LogicalResourceId,ResourceStatusReason] | [0:5]" --output text || true
  NOW="$(aws cloudformation describe-stacks --stack-name "$STACK" --query 'Stacks[0].StackStatus' --output text 2>/dev/null || echo NONE)"
  if [ "$NOW" = ROLLBACK_COMPLETE ]; then
    say "This was the first attempt, so nothing usable was created. Remove it and rerun after fixing the reason:"
    say "  aws cloudformation delete-stack --stack-name $STACK"
  fi
  exit 1
fi

# ---- code ----
FN="$(stack_output FunctionName)"
URL="$(stack_output FunctionUrl)"
rm -rf build && mkdir -p build/pkg
cp src/*.mjs build/pkg/
cp widget/widget.js build/pkg/widget.js
mkdir -p build/pkg/pages && cp pages/book.html pages/owner.html pages/owner.js build/pkg/pages/
cp "$PROFILE_FILE" build/pkg/profile.md
(cd build/pkg && zip -q -X -r ../function.zip .)
say "Uploading the code..."
aws lambda update-function-code --function-name "$FN" --zip-file fileb://build/function.zip >/dev/null
aws lambda wait function-updated-v2 --function-name "$FN"

# ---- check ----
HEALTH="$(curl -s --max-time 20 "${URL}health" || true)"
printf '%s' "$HEALTH" | grep -q '"ok":true' || fail "the health check didn't pass: $HEALTH  (see ./manage.sh logs $DOMAIN)"

SUB="$(aws sns list-subscriptions-by-topic --topic-arn "$(stack_output TopicArn)" --query 'Subscriptions[0].SubscriptionArn' --output text)"
say ""
say "Done. Paste this line into your site's HTML, just before </body>, on every page:"
say ""
say "  <script src=\"${URL}widget.js\" defer></script>"
say ""
say "Your booking calendar link (for your email signature or social profiles):  ${URL}book"
say "Your owner page (hours, days off, your calendar, bookings):                  ${URL}owner"
say "  Sign in there with a link sent to $EMAIL, or run: ./manage.sh owner-link $DOMAIN"
say ""
say "  To connect Google Calendar there, Google asks for this redirect address: ${URL}owner/google/callback"
say ""
if [ -n "$NOTIFY_ADDR" ]; then
  say "Your emails (sign-in links, bookings) come from $NOTIFY_NAME <$NOTIFY_ADDR> through Amazon SES."
fi
if [ -z "$NOTIFY_ADDR" ] && [ "$SUB" = PendingConfirmation ]; then
  say "Check $EMAIL for \"AWS Notification - Subscription Confirmation\" and click the link,"
  say "or booking and message emails won't reach you."
fi
say "Manage it with: ./manage.sh status $DOMAIN   (also: bookings, owner-link, cancel, pause, resume, logs, remove)"
