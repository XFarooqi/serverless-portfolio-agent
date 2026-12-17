import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderEmail, escapeHtml, textToHtml } from '../src/emails.mjs';
import { bookingEmail, signInEmail, createNotifier } from '../src/notify.mjs';
import { createMemoryStore } from '../src/store.mjs';

test('HTML emails escape everything and only link http(s) and mailto', () => {
  const html = renderEmail({
    heading: '<b>New</b>', intro: 'see https://example.com/x and <img src=x onerror=alert(1)>',
    rows: [['Name', '<script>alert(1)</script>']], quote: { label: 'Topic', text: '"><a href="javascript:alert(1)">x</a>' },
    buttons: [{ label: 'Bad', url: 'javascript:alert(1)' }, { label: 'Good', url: 'https://example.com/ok' }],
  });
  assert.ok(!/<script>|<img |<b>New|href="javascript/i.test(html));
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /<a href="https:\/\/example\.com\/x"/);
  assert.match(html, /href="https:\/\/example\.com\/ok"[^>]*>Good<\/a>/);
  assert.ok(!html.includes('>Bad<'), 'unsafe buttons are dropped');
  assert.equal(escapeHtml(`<&"'>`), '&lt;&amp;&quot;&#39;&gt;');
  assert.match(textToHtml('Title\n\nBody with https://example.org/a.'), /<h1[^>]*>Title<\/h1>/);
});

test('booking and sign-in emails have a text and an HTML part with buttons', () => {
  const b = bookingEmail({
    ownerName: 'Sam Rivera', domain: 'example.com', conversationId: '', accent: '#7c3aed', notes: ['Added to your Google Calendar.'],
    links: { icsFile: 'https://fn.example/booking.ics?t=x&k=y', ownerPage: 'https://fn.example/owner' },
    calendar: { google: 'https://calendar.google.com/calendar/render?x=1', outlook: 'https://outlook.live.com/calendar/0/deeplink/compose?x=1' },
    booking: { name: 'Lee <Park>', email: 'lee@example.org', company: '', topic: 'API <move>', durationMinutes: 30, ownerLabel: 'Thu 4 Feb, 10:00 GMT', visitorLabel: 'Thu, Feb 4, 5:00 AM EST', visitorTimeZone: 'America/New_York', meetingLink: 'https://meet.google.com/abc-defg-hij', timeId: '2027-02-04T10:00Z', source: 'calendar' },
  });
  assert.match(b.body, /^Added to your Google Calendar\.$/m);
  assert.match(b.html, />Join the meeting<\/a>/);
  assert.match(b.html, /href="https:\/\/fn\.example\/booking\.ics\?t=x&amp;k=y"/);
  assert.match(b.html, />Owner page<\/a>/);
  assert.match(b.html, /Lee &lt;Park&gt;/);
  assert.match(b.html, /background:#7c3aed/);
  const s = signInEmail({ domain: 'example.com', link: 'https://fn.example/owner#k=abc', minutes: 15 });
  assert.match(s.html, /href="https:\/\/fn\.example\/owner#k=abc"[^>]*>Sign in<\/a>/);
  assert.match(s.body, /^https:\/\/fn\.example\/owner#k=abc$/m, 'the text version keeps the bare link on its own line');
});

test('with an SES sender, emails go from the owner\'s domain only to the owner; otherwise SNS', async () => {
  const sent = [];
  const published = [];
  const limits = { notificationsPerHour: 30 };
  const ses = createNotifier({ store: createMemoryStore(), limits, sendEmail: async (x) => sent.push(x), from: 'Website assistant <assistant@example.com>', ownerEmail: 'sam@example.com', publish: async (x) => published.push(x), topicArn: 't' });
  assert.equal(ses.channel, 'ses');
  await ses.send('Hello\nthere', 'Body https://example.com', '<p>html</p>');
  assert.equal(sent.length, 1);
  assert.equal(published.length, 0);
  assert.equal(sent[0].FromEmailAddress, 'Website assistant <assistant@example.com>');
  assert.deepEqual(sent[0].Destination, { ToAddresses: ['sam@example.com'] });
  assert.equal(sent[0].Content.Simple.Subject.Data, 'Hello there');
  assert.equal(sent[0].Content.Simple.Body.Html.Data, '<p>html</p>');
  await ses.send('No html', 'Plain body');
  assert.match(sent[1].Content.Simple.Body.Html.Data, /<h1[^>]*>Plain body<\/h1>/);
  const sns = createNotifier({ store: createMemoryStore(), limits, publish: async (x) => published.push(x), topicArn: 't' });
  assert.equal(sns.channel, 'sns');
  await sns.send('S', 'B', '<p>ignored</p>');
  assert.deepEqual(published[0], { TopicArn: 't', Subject: 'S', Message: 'B' });
});
