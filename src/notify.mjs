// Owner notifications. With an SES sender (NOTIFY_FROM) they go from the owner's own domain as HTML + text, only to
// the owner's address; otherwise by SNS email (plain text). Capped per hour either way, so a flood can't bury the
// owner's inbox.

import { takeNotification } from './limits.mjs';
import { renderEmail, textToHtml } from './emails.mjs';

export function cleanSubject(s) {
  const one = String(s).replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  return one.length > 90 ? `${one.slice(0, 89)}…` : one;
}

export function createNotifier({ topicArn, store, limits, clock = () => Date.now(), publish, sendEmail, from = '', ownerEmail = '', accent, log = console }) {
  const useSes = Boolean(sendEmail && from && ownerEmail);
  return {
    channel: useSes ? 'ses' : 'sns',
    async send(subject, body, html) {
      if (!useSes && (!topicArn || !publish)) return { sent: false, reason: 'no_topic' };
      if (!(await takeNotification(store, limits, clock()))) {
        log.warn?.(JSON.stringify({ event: 'notification_capped' }));
        return { sent: false, reason: 'capped' };
      }
      const text = String(body).slice(0, 100_000);
      if (useSes) {
        await sendEmail({
          FromEmailAddress: from,
          Destination: { ToAddresses: [ownerEmail] },
          Content: { Simple: { Subject: { Data: cleanSubject(subject), Charset: 'UTF-8' }, Body: { Text: { Data: text, Charset: 'UTF-8' }, Html: { Data: html || textToHtml(text, { accent }), Charset: 'UTF-8' } } } },
        });
        return { sent: true };
      }
      await publish({ TopicArn: topicArn, Subject: cleanSubject(subject), Message: text });
      return { sent: true };
    },
  };
}

export async function sesSender(region, sdk) {
  const ses = sdk || await import('@aws-sdk/client-sesv2');
  const client = new ses.SESv2Client({ region });
  return (input) => client.send(new ses.SendEmailCommand(input));
}

export async function snsPublisher(region, sdk) {
  const sns = sdk || await import('@aws-sdk/client-sns');
  const client = new sns.SNSClient({ region });
  return (input) => client.send(new sns.PublishCommand(input));
}

const quote = (s) => String(s || '').split('\n').map((l) => `  ${l}`).join('\n');

// Plain-text emails are shown in a proportional font by most mail apps, so no column alignment with spaces,
// and one line per paragraph (the mail app wraps it). Commands include the domain so they can be pasted as is.
export function bookingEmail({ ownerName, booking, calendar, conversationId, domain, links = {}, notes = [], accent }) {
  const subject = `New meeting: ${booking.name}, ${booking.ownerLabel}`;
  const via = booking.source === 'calendar' ? 'the booking calendar on your website' : 'your website assistant';
  const body = [
    `${booking.name} booked a ${booking.durationMinutes}-minute meeting with you through ${via}.`,
    '',
    `When (your time): ${booking.ownerLabel}`,
    `When (their time): ${booking.visitorLabel} (${booking.visitorTimeZone})`,
    `Name: ${booking.name}`,
    `Email: ${booking.email}`,
    `Company: ${booking.company || '-'}`,
    booking.meetingLink ? `Meeting link: ${booking.meetingLink}` : 'Meeting link: none set; send one when you reply',
    ...(/^https:\/\/meet\.jit\.si\//.test(booking.meetingLink || '') ? ['(A Jitsi Meet room made for this booking. At the meeting time, open it and sign in with Google, GitHub or Facebook to start it; the visitor needs no account.)'] : []),
    '',
    'Topic, in their words (not verified):',
    quote(booking.topic),
    '',
    ...notes,
    ...(notes.length ? [''] : []),
    'Add it to your calendar:',
    ...(links.icsFile ? [`Calendar file (Apple, Outlook, any app): ${links.icsFile}`] : []),
    `Google: ${calendar.google}`,
    `Outlook: ${calendar.outlook}`,
    '',
    `Reply to ${booking.email} from your own mailbox to confirm or follow up. The visitor saw a confirmation ${booking.source === 'calendar' ? 'on the page' : 'in the chat'} and was told you may get in touch by email.`,
    '',
    ...(links.ownerPage ? [`To free the time, cancel it on your owner page, then email the visitor: ${links.ownerPage}`] : []),
    `${links.ownerPage ? 'Or run' : 'To free the time, run'} this in CloudShell from the serverless-portfolio-agent folder, then email the visitor:`,
    `./manage.sh cancel ${domain} ${booking.timeId}`,
    '',
    ...(conversationId ? [`Conversation: ${conversationId}`] : []),
    `Sent by the website assistant for ${ownerName}.`,
  ].join('\n');
  const jitsi = /^https:\/\/meet\.jit\.si\//.test(booking.meetingLink || '');
  const html = renderEmail({
    accent,
    brand: `Website assistant · ${domain}`,
    heading: `New meeting: ${booking.name}`,
    intro: `${booking.name} booked a ${booking.durationMinutes}-minute meeting with you through ${via}.`,
    rows: [
      ['Your time', booking.ownerLabel],
      ['Their time', `${booking.visitorLabel} (${booking.visitorTimeZone})`],
      ['Name', booking.name],
      ['Email', booking.email],
      ['Company', booking.company || '-'],
      ['Meeting link', booking.meetingLink || 'none set; send one when you reply'],
    ],
    quote: { label: 'Topic, in their words (not verified)', text: booking.topic },
    buttons: [
      booking.meetingLink ? { label: 'Join the meeting', url: booking.meetingLink } : null,
      links.icsFile ? { label: 'Add to calendar', url: links.icsFile } : null,
      { label: 'Google Calendar', url: calendar.google },
      { label: 'Outlook', url: calendar.outlook },
      { label: `Email ${booking.name}`, url: `mailto:${booking.email}` },
      links.ownerPage ? { label: 'Owner page', url: links.ownerPage } : null,
    ].filter(Boolean),
    notes: [
      ...notes,
      jitsi ? 'A Jitsi Meet room made for this booking. At the meeting time, open it and sign in with Google, GitHub or Facebook to start it; the visitor needs no account.' : '',
      `Reply to ${booking.email} from your own mailbox to confirm or follow up.`,
    ],
    footer: `Sent by the website assistant for ${ownerName}. To free the time without the owner page: ./manage.sh cancel ${domain} ${booking.timeId}`,
  });
  return { subject, body, html };
}

export function messageEmail({ ownerName, msg, conversationId }) {
  const subject = `Message from ${msg.name} via your website assistant`;
  const body = [
    `${msg.name} left you a message through your website assistant.`,
    '',
    `Name: ${msg.name}`,
    `Email: ${msg.email}`,
    '',
    'Message, in their words (not verified):',
    quote(msg.message),
    '',
    `Reply to ${msg.email} from your own mailbox.`,
    '',
    `Conversation: ${conversationId}`,
    `Sent by the website assistant for ${ownerName}.`,
  ].join('\n');
  return { subject, body };
}

export function ceilingEmail({ ownerName, period, ceilingUsd, domain }) {
  const what = period === 'day' ? "today's" : "this month's";
  const resets = period === 'day' ? 'at midnight UTC' : 'on the 1st of next month (UTC)';
  return {
    subject: `Website assistant paused: ${what} spending ceiling reached`,
    body: [
      `The website assistant for ${ownerName} reached ${what} spending ceiling of $${ceilingUsd.toFixed(2)} for model calls. Visitors see a short message with your contact link instead of an answer until it resets ${resets}.`,
      '',
      'If this looks like abuse, check the last hour of logs:',
      `./manage.sh logs ${domain}`,
      '',
      'To raise the ceilings, rerun the deploy script with new values, for example:',
      `DAILY_BUDGET_USD=2 MONTHLY_BUDGET_USD=10 ./deploy.sh ${domain}`,
    ].join('\n'),
  };
}

export function signInEmail({ domain, link, minutes, accent }) {
  return {
    subject: `Sign-in link for your website assistant (${domain})`,
    body: [
      `Someone asked to sign in to the owner page of the assistant on ${domain}. If it was you, open this link within ${minutes} minutes and press Sign in. It works once:`,
      link,
      '',
      "If it wasn't you, ignore this email. Nobody can sign in without the link.",
    ].join('\n'),
    html: renderEmail({
      accent,
      brand: `Website assistant · ${domain}`,
      heading: 'Sign in to your owner page',
      intro: `Someone asked to sign in to the owner page for ${domain}. If it was you, press the button within ${minutes} minutes. It works once.`,
      buttons: [{ label: 'Sign in', url: link }],
      notes: ["If it wasn't you, ignore this email. Nobody can sign in without this link."],
      footer: `Sent by the website assistant for ${domain}.`,
    }),
  };
}

export function calendarFailureEmail({ domain, label, error, since, ownerPage }) {
  return {
    subject: `Website assistant can't read your calendar "${label}"`,
    body: [
      `The assistant on ${domain} couldn't read your connected calendar "${label}" since ${since}. It keeps using the busy times from the last successful read, so new events in that calendar don't block meeting times yet.`,
      '',
      `Last error: ${error}`,
      '',
      `Check or replace the calendar's address on your owner page: ${ownerPage}`,
      'You get at most one of these emails a day while the problem lasts.',
    ].join('\n'),
  };
}
