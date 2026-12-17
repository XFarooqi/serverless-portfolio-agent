// A rule-based stand-in for the model, for clicking around the local demo without AWS (dev-server --mock).
// It exercises the same tools and events as the real model; it is not smart.

import { toEvents } from '../test/helpers/mock-bedrock.mjs';

const lastUserText = (messages) => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user' && m.content.some((c) => c.text)) return m.content.find((c) => c.text).text;
  }
  return '';
};

function answerFromProfile(system, question) {
  const profile = (system[0]?.text || '').split('<profile>')[1]?.split('</profile>')[0] || '';
  const words = question.toLowerCase().match(/[a-z]{4,}/g) || [];
  const lines = profile.split('\n').map((l) => l.replace(/^[-#*\s]+/, '').trim()).filter((l) => l.length > 30);
  let best = null;
  let bestScore = 0;
  for (const l of lines) {
    const score = words.filter((w) => l.toLowerCase().includes(w)).length;
    if (score > bestScore) { best = l; bestScore = score; }
  }
  return best && bestScore > 0
    ? `${best.replace(/\*\*/g, '')} (This is the local demo model; deploy to get real answers.)`
    : "I don't know that one. I can pass your question on if you like. (Local demo model.)";
}

export function mockModel() {
  return async (request) => {
    const msgs = request.messages;
    const last = msgs.at(-1);
    const toolResult = last?.content?.find((c) => c.toolResult)?.toolResult;
    if (toolResult) {
      const data = toolResult.content[0].json;
      if (data.times) {
        return { text: data.times.length ? 'Here are some open times. Pick one below.' : data.note };
      }
      if (data.status === 'NOT_BOOKED_YET') return { text: 'Please check the details on the card and click Confirm booking.' };
      if (data.status === 'NOT_SENT_YET') return { text: 'Please check the message on the card and click Send message.' };
      return { text: `That didn't work: ${data.error}` };
    }
    const q = lastUserText(msgs);
    const selected = /\[Selected time_id: ([^\]]+)\]/.exec(q)?.[1];
    if (selected) return { text: 'Great. What are your name, email address and what would you like to talk about?' };
    const email = /[\w.+-]+@[\w-]+\.[\w.]+/.exec(q)?.[0]?.replace(/\.+$/, '');
    const earlierSelected = msgs.map((m) => m.content.map((c) => c.text || '').join(' ')).join(' ').match(/\[Selected time_id: ([^\]]+)\]/g)?.pop()?.slice(19, -1);
    if (email && earlierSelected) {
      const name = q.split(',')[0].trim().slice(0, 60) || 'Demo Visitor';
      return { toolUses: [{ name: 'book_meeting', input: { time_id: earlierSelected, name, email, topic: q.split(',').slice(2).join(',').trim() || 'A chat about a project' } }] };
    }
    if (email && /\b(ask|tell|message|pass)\b/i.test(q)) {
      return { toolUses: [{ name: 'message_owner', input: { name: 'Demo Visitor', email, message: q } }] };
    }
    if (/\b(book|call|meet|meeting|talk|schedule|available times?)\b/i.test(q)) {
      return { text: ['Let me check ', 'open times.'], toolUses: [{ name: 'find_open_times', input: {} }] };
    }
    return { text: answerFromProfile(request.system, q).match(/.{1,12}/gs) };
  };
}

export { toEvents };
