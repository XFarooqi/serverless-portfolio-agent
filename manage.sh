#!/usr/bin/env bash
# Day-to-day commands for the website assistant. Run in CloudShell from this folder.
#
#   ./manage.sh status   example.com        model, URL, spend today and this month, paused or not
#   ./manage.sh bookings example.com        upcoming meetings
#   ./manage.sh owner-link example.com      a sign-in link for the owner page, without email (works once, 15 minutes)
#   ./manage.sh cancel   example.com 2026-12-21T10:00Z   free a booked time (then email the visitor yourself)
#   ./manage.sh messages example.com        messages visitors left in the last 90 days
#   ./manage.sh pause    example.com        visitors see "taking a break" and nothing is spent
#   ./manage.sh resume   example.com
#   ./manage.sh logs     example.com        the last hour of logs (no message text is logged)
#   ./manage.sh remove   example.com        delete everything this project created, including stored chats
set -euo pipefail
cd "$(dirname "$0")"
export AWS_REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-us-east-1}}"

fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }
[ $# -ge 2 ] || fail "usage: ./manage.sh <status|bookings|owner-link|cancel|messages|pause|resume|logs|remove> example.com"
CMD="$1"
DOMAIN="$(printf '%s' "$2" | tr 'A-Z' 'a-z' | sed -E 's#^https?://##; s#/.*$##; s#^www\.##')"
STACK="portfolio-agent-$(printf '%s' "$DOMAIN" | tr '.' '-')"
STACK="${STACK:0:64}"

out() { aws cloudformation describe-stacks --stack-name "$STACK" --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue | [0]" --output text 2>/dev/null; }
TABLE="$(out TableName || true)"
[ -n "$TABLE" ] && [ "$TABLE" != None ] || fail "no deployment found for $DOMAIN in $AWS_REGION (stack $STACK)."
NOW_ID="$(date -u +%Y-%m-%dT%H:%MZ)"

case "$CMD" in
  status)
    URL="$(out FunctionUrl)"
    MODEL="$(aws lambda get-function-configuration --function-name "$(out FunctionName)" --query 'Environment.Variables.MODEL_ID' --output text)"
    DAY="$(aws dynamodb get-item --table-name "$TABLE" --key "{\"pk\":{\"S\":\"SPEND\"},\"sk\":{\"S\":\"D#$(date -u +%Y%m%d)\"}}" --query 'Item.v.N' --output text)"
    MONTH="$(aws dynamodb get-item --table-name "$TABLE" --key "{\"pk\":{\"S\":\"SPEND\"},\"sk\":{\"S\":\"M#$(date -u +%Y%m)\"}}" --query 'Item.v.N' --output text)"
    PAUSED="$(aws dynamodb get-item --table-name "$TABLE" --key '{"pk":{"S":"CONFIG"},"sk":{"S":"PAUSED"}}' --query 'Item.pk.S' --output text)"
    usd() { if [ "$1" = None ] || [ -z "$1" ]; then echo '$0.0000'; else awk -v m="$1" 'BEGIN { printf "$%.4f", m / 1000000 }'; fi; }
    echo "Embed:   <script src=\"${URL}widget.js\" defer></script>"
    echo "Model:   $MODEL"
    echo "Spent:   $(usd "$DAY") today, $(usd "$MONTH") this month (UTC; estimated from token counts, AWS's bill is authoritative)"
    echo "Paused:  $([ "$PAUSED" = CONFIG ] && echo yes || echo no)"
    ;;
  bookings)
    aws dynamodb query --table-name "$TABLE" --key-condition-expression 'pk = :p AND sk >= :now' \
      --expression-attribute-values "{\":p\":{\"S\":\"BOOKING\"},\":now\":{\"S\":\"$NOW_ID\"}}" \
      --query 'Items[].[sk.S, name.S, email.S, topic.S]' --output table
    ;;
  owner-link)
    URL="$(out FunctionUrl)"
    # 32 random bytes as base64url (43 characters); only its SHA-256 goes into the table, like emailed links.
    TOKEN="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')"
    HASH="$(printf '%s' "$TOKEN" | openssl dgst -sha256 | awk '{print $NF}')"
    EXPIRES=$(( $(date +%s) + 900 ))
    aws dynamodb put-item --table-name "$TABLE" --item "{\"pk\":{\"S\":\"OWNER\"},\"sk\":{\"S\":\"LINK#$HASH\"},\"via\":{\"S\":\"cli\"},\"createdAt\":{\"S\":\"$NOW_ID\"},\"expiresAt\":{\"N\":\"$EXPIRES\"}}"
    echo "Open this within 15 minutes and press Sign in. It works once:"
    echo "${URL}owner#k=$TOKEN"
    ;;
  cancel)
    [ $# -ge 3 ] || fail "usage: ./manage.sh cancel $DOMAIN 2026-12-21T10:00Z (see ./manage.sh bookings $DOMAIN)"
    printf '%s' "$3" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}Z$' || fail "time IDs look like 2026-12-21T10:00Z"
    KEY="{\"pk\":{\"S\":\"BOOKING\"},\"sk\":{\"S\":\"$3\"}}"
    INFO=$(aws dynamodb get-item --table-name "$TABLE" --consistent-read --key "$KEY" \
      --query "[Item.name.S, Item.email.S, Item.googleEventId.S || '-', join(' ', Item.counters.L[].S || \`[]\`)]" --output text)
    [ "$(printf '%s' "$INFO" | cut -f1)" != "None" ] || fail "no booking at $3 (see ./manage.sh bookings $DOMAIN)"
    aws dynamodb delete-item --table-name "$TABLE" --key "$KEY"
    printf '%s\n' "$INFO" | cut -f1,2
    # The booking no longer counts toward the visitor's, the email's or the day's booking limit.
    for c in $(printf '%s' "$INFO" | cut -f4); do
      aws dynamodb update-item --table-name "$TABLE" --key "{\"pk\":{\"S\":\"${c%%|*}\"},\"sk\":{\"S\":\"${c#*|}\"}}" \
        --update-expression 'ADD #v :m' --condition-expression 'attribute_exists(#v) AND #v > :z' \
        --expression-attribute-names '{"#v":"v"}' --expression-attribute-values '{":m":{"N":"-1"},":z":{"N":"0"}}' 2>/dev/null || true
    done
    echo "Freed $3. The calendar can offer it again. Email the visitor yourself to let them know."
    if [ "$(printf '%s' "$INFO" | cut -f3)" != "-" ]; then
      echo "This booking is also an event in your Google Calendar. Delete it there and choose to notify the guest, so Google tells the visitor. (Cancelling on the owner page does both.)"
    fi
    ;;
  messages)
    aws dynamodb query --table-name "$TABLE" --key-condition-expression 'pk = :p' \
      --expression-attribute-values '{":p":{"S":"MESSAGE"}}' --no-scan-index-forward \
      --query 'Items[].[sk.S, name.S, email.S, message.S]' --output table
    ;;
  pause)
    aws dynamodb put-item --table-name "$TABLE" --item "{\"pk\":{\"S\":\"CONFIG\"},\"sk\":{\"S\":\"PAUSED\"},\"at\":{\"S\":\"$NOW_ID\"}}"
    echo "Paused. Takes effect within 30 seconds."
    ;;
  resume)
    aws dynamodb delete-item --table-name "$TABLE" --key '{"pk":{"S":"CONFIG"},"sk":{"S":"PAUSED"}}'
    echo "Resumed. Takes effect within 30 seconds."
    ;;
  logs)
    aws logs tail "/aws/lambda/$STACK" --since 1h --format short
    ;;
  remove)
    printf 'This deletes the assistant for %s, including stored chats, bookings and messages.\nType the domain to confirm: ' "$DOMAIN"
    read -r answer
    [ "$answer" = "$DOMAIN" ] || fail "not confirmed; nothing deleted."
    aws cloudformation delete-stack --stack-name "$STACK"
    echo "Deleting (about a minute)..."
    aws cloudformation wait stack-delete-complete --stack-name "$STACK"
    if aws logs describe-log-groups --log-group-name-prefix "/aws/lambda/$STACK" --query 'logGroups[0].logGroupName' --output text | grep -q "$STACK"; then
      aws logs delete-log-group --log-group-name "/aws/lambda/$STACK"
    fi
    echo "Removed. Delete the <script> line from your site too."
    ;;
  *) fail "unknown command $CMD" ;;
esac
