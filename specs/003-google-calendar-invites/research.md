# Research: Google Calendar connection, invitations, owner emails

Checked 2026-12-17.

## R1. Which Google flow and how long the access lasts

**Decision**: OAuth 2.0 web-server flow (`access_type=offline`, `prompt=consent`) with a refresh token, called with
`fetch`. The owner creates their own Google Cloud project and a "Web application" client, and **publishes** the app.

**Facts**:
- Refresh tokens are returned only with `access_type=offline`; `prompt=consent` makes Google issue a new one when a
  grant already exists (https://developers.google.com/identity/protocols/oauth2/web-server).
- "A Google Cloud Platform project with an OAuth consent screen configured for an external user type and a publishing
  status of 'Testing' is issued a refresh token expiring in 7 days", unless only name/email/profile scopes are used
  (https://developers.google.com/identity/protocols/oauth2, Refresh token expiration). Personal accounts can't use the
  internal user type (internal apps are for a Google Workspace organization:
  https://developers.google.com/workspace/guides/configure-oauth-consent). So the owner publishes the app.
- An app that requests sensitive scopes without verification shows Google's unverified-app screen and is limited to 100
  new users over the project's lifetime (https://support.google.com/cloud/answer/7454865). One owner is far below that.

**Alternatives**: a service account (can't send invitations on behalf of a personal account without domain-wide
delegation, which personal accounts don't have); SES-sent `.ics` invitations (no Meet link, nothing in the owner's
calendar until they accept); Google's appointment schedules (replaces our calendar and the assistant's booking flow).

## R2. Redirect address

**Decision**: `https://<function-url-host>/owner/google/callback`.

**Facts**: Google rejects redirect URIs that are not on "a valid top private domain"
(https://support.google.com/cloud/answer/15549257). `lambda-url.us-east-1.on.aws` (and every other region's
`lambda-url.<region>.on.aws`) is on the Public Suffix List (https://publicsuffix.org/list/public_suffix_list.dat, line
12354 on 2026-12-17), so the function's own host is a top private domain. Fallback if an account rejects it: a forwarding
page on the owner's domain (not built unless needed).

## R3. Scopes

**Decision**: `openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.freebusy`.

**Facts**: `calendar.events` "View and edit events on all your calendars"; `calendar.freebusy` "View your availability in
your calendars" (https://developers.google.com/workspace/calendar/api/auth). `openid email` gives the account address in
the ID token, to show "Connected as…".

## R4. Creating the meeting

**Decision**: `POST /calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all` with
`conferenceData.createRequest = { requestId, conferenceSolutionKey: { type: 'hangoutsMeet' } }`, the visitor in
`attendees`, fixed `summary` and `description`. Read the link from `hangoutLink` (or the `video` entry point).
Cancel with `DELETE …/events/{id}?sendUpdates=all`.

**Facts**: conference data is ignored unless `conferenceDataVersion=1`
(https://developers.google.com/calendar/v3/reference/events/insert). `sendUpdates` controls whether guests are emailed
(same reference; values all, externalOnly, none).

## R5. Where the credentials live

**Decision**: `CONFIG/GOOGLE` in the table (encrypted at rest by DynamoDB). Never in responses, logs or emails.

**Alternatives**: Secrets Manager ($0.40 a month per secret, excluded by the constitution); SSM SecureString (another
service and permission for one item).

## R6. Owner emails through SES

**Decision**: optional `NOTIFY_FROM` (for example `Website assistant <assistant@example.com>`). With it: SES v2
`SendEmail` with HTML and text parts; IAM `ses:SendEmail` on the domain identity and the account's configuration sets,
conditions `ses:FromAddress` = the sender and `ses:Recipients` = the owner's address; no SNS email subscription.

**Facts**: `ses:FromAddress` and `ses:Recipients` restrict sender and recipients for `ses:SendEmail`
(https://docs.aws.amazon.com/ses/latest/dg/control-user-access.html,
https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonsimpleemailservicev2.html). An identity
with a default configuration set also needs permission on that configuration set (the author's domain identity has one).
Price: $0.10 per 1,000 emails (docs/cost.md source list).

## R7. Sessions and the short address

**Decision**: "Keep me signed in on this device" (default on) gives a 30-day session; otherwise 12 hours. A static
`owner/index.html` on the owner's site forwards to the function's `/owner` (meta refresh plus a visible link).
