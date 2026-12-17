// Owner notifications by SNS email (plain text). Capped per hour so a flood can't bury the owner's inbox or
// get the subscription suspended (SNS suspends an email endpoint above 10 messages per second).

import { takeNotification } from './limits.mjs';

export function cleanSubject(s) {
  const one = String(s).replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  return one.length > 90 ? `${one.slice(0, 89)}…` : one;
}

export function createNotifier({ topicArn, store, limits, clock = () => Date.now(), publish, log = console }) {
  return {
    async send(subject, body) {
      if (!topicArn || !publish) return { sent: false, reason: 'no_topic' };
      if (!(await takeNotification(store, limits, clock()))) {
        log.warn?.(JSON.stringify({ event: 'notification_capped' }));
        return { sent: false, reason: 'capped' };
      }
      await publish({ TopicArn: topicArn, Subject: cleanSubject(subject), Message: String(body).slice(0, 100_000) });
      return { sent: true };
    },
  };
}

export async function snsPublisher(region, sdk) {
  const sns = sdk || await import('@aws-sdk/client-sns');
  const client = new sns.SNSClient({ region });
  return (input) => client.send(new sns.PublishCommand(input));
}

const quote = (s) => String(s || '').split('\n').map((l) => `  ${l}`).join('\n');

export function bookingEmail({ ownerName, booking, calendar, conversationId }) {
  const subject = `New meeting: ${booking.name}, ${booking.ownerLabel}`;
  const body = [
    `${booking.name} booked a ${booking.durationMinutes}-minute meeting with you through your website assistant.`,
    '',
    `When (your time):     ${booking.ownerLabel}`,
    `When (their time):    ${booking.visitorLabel} (${booking.visitorTimeZone})`,
    `Name:                 ${booking.name}`,
    `Email:                ${booking.email}`,
    `Company:              ${booking.company || '-'}`,
    booking.meetingLink ? `Meeting link:         ${booking.meetingLink}` : 'Meeting link:         none set; send one when you reply',
    '',
    'Topic, in their words (not verified):',
    quote(booking.topic),
    '',
    'Add it to your calendar:',
    `  Google:  ${calendar.google}`,
    `  Outlook: ${calendar.outlook}`,
    '',
    `Reply to ${booking.email} from your own mailbox to confirm or follow up. The visitor saw a confirmation`,
    'in the chat and was told you may get in touch by email. To free the time, run:',
    `  ./manage.sh cancel ${booking.timeId}`,
    '',
    `Conversation: ${conversationId}`,
    `Sent by the website assistant for ${ownerName}.`,
  ].join('\n');
  return { subject, body };
}

export function messageEmail({ ownerName, msg, conversationId }) {
  const subject = `Message from ${msg.name} via your website assistant`;
  const body = [
    `${msg.name} left you a message through your website assistant.`,
    '',
    `Name:   ${msg.name}`,
    `Email:  ${msg.email}`,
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

export function ceilingEmail({ ownerName, period, ceilingUsd }) {
  const what = period === 'day' ? "today's" : "this month's";
  return {
    subject: `Website assistant paused: ${what} spending ceiling reached`,
    body: [
      `The website assistant for ${ownerName} reached ${what} spending ceiling of $${ceilingUsd.toFixed(2)} for model calls.`,
      'Visitors now see a short message with your contact link instead of an answer until the period resets',
      `(${period === 'day' ? 'midnight UTC' : 'the 1st of next month, UTC'}).`,
      '',
      'If this looks like abuse, check the recent logs with ./manage.sh logs. To change the ceiling, rerun',
      'deploy.sh with DAILY_BUDGET_USD or MONTHLY_BUDGET_USD set.',
    ].join('\n'),
  };
}
