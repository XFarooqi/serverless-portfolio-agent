// The agent loop: call Bedrock ConverseStream, stream text to the visitor, run any tools the model asks
// for, and call the model again with their results, up to a fixed number of rounds. Each round reserves its
// worst-case cost before the call and settles the real cost after it.

import { worstCaseMicroUsd, costMicroUsd } from './pricing.mjs';
import { LimitReached } from './limits.mjs';

export class ModelBusy extends Error { constructor(name) { super(name); this.code = 'busy'; } }
export class ModelFailed extends Error { constructor(name, message) { super(`${name}: ${message}`); this.code = name; } }

const BUSY = new Set(['ThrottlingException', 'ServiceUnavailableException', 'ModelNotReadyException', 'ModelTimeoutException',
  'InternalServerException', 'ModelStreamErrorException', 'throttlingException', 'serviceUnavailableException',
  'internalServerException', 'modelStreamErrorException']);

export function classifyError(err) {
  const name = err?.name || err?.code || 'Error';
  if (BUSY.has(name) || err?.$metadata?.httpStatusCode === 429) return new ModelBusy(name);
  return new ModelFailed(name, err?.message || '');
}

// Amazon Nova models write their reasoning in <thinking> tags when tools are present, and sometimes wrap the
// answer in <response> tags. Drop the thinking and the wrapper tags (keeping the answer), including when a tag
// is split across streamed chunks.
const THINK_OPEN = '<thinking>';
const THINK_CLOSE = '</thinking>';
const TOKENS = [THINK_OPEN, '<response>', '</response>'];
export function createThinkingFilter() {
  let buf = '';
  let inside = false;
  let started = false;
  const partialSuffix = (s) => {
    let best = 0;
    for (const tag of inside ? [THINK_CLOSE] : TOKENS) {
      for (let n = Math.min(tag.length - 1, s.length); n > best; n--) if (tag.startsWith(s.slice(-n))) { best = n; break; }
    }
    return best;
  };
  const clean = (s) => {
    if (!started) { s = s.replace(/^\s+/, ''); if (s) started = true; }
    return s;
  };
  return {
    push(chunk) {
      buf += chunk;
      let out = '';
      for (;;) {
        if (inside) {
          const i = buf.indexOf(THINK_CLOSE);
          if (i === -1) { buf = buf.slice(buf.length - partialSuffix(buf)); return clean(out); }
          buf = buf.slice(i + THINK_CLOSE.length);
          inside = false;
        } else {
          let at = -1;
          let tag = '';
          for (const t of TOKENS) {
            const i = buf.indexOf(t);
            if (i !== -1 && (at === -1 || i < at)) { at = i; tag = t; }
          }
          if (at !== -1) {
            out += buf.slice(0, at);
            buf = buf.slice(at + tag.length);
            if (tag === THINK_OPEN) inside = true;
            continue;
          }
          const keep = partialSuffix(buf);
          out += buf.slice(0, buf.length - keep);
          buf = buf.slice(buf.length - keep);
          return clean(out);
        }
      }
    },
    flush() {
      const out = inside ? '' : buf;
      buf = '';
      return clean(out);
    },
  };
}

export const stripThinking = (s) => String(s)
  .replace(/<thinking>[\s\S]*?(<\/thinking>|$)/g, '')
  .replace(/<\/?response>/g, '')
  .trim();

// Request options per model family. Claude Haiku 5.5 rejects non-default sampling parameters; thinking is
// switched off to keep replies fast and the history simple. Nova gets a low temperature for steadier tool use.
export function modelOptions(modelId, maxTokens) {
  if (/(^|\.)anthropic\./.test(modelId)) {
    return { inferenceConfig: { maxTokens }, additionalModelRequestFields: { thinking: { type: 'disabled' } } };
  }
  return { inferenceConfig: { maxTokens, temperature: 0.2 } };
}

const isUserText = (m) => m?.role === 'user' && m.content?.some((c) => typeof c.text === 'string') && !m.content.some((c) => c.toolResult);

// Keep the last `max` messages, starting at a visitor's text message so tool calls and their results stay paired.
export function trimHistory(messages, max) {
  let start = Math.max(0, messages.length - max);
  while (start < messages.length && !isUserText(messages[start])) start++;
  return messages.slice(start);
}

export function trimForStorage(messages, maxBytes = 120_000) {
  let list = messages;
  while (list.length > 1 && JSON.stringify(list).length > maxBytes) {
    let i = 1;
    while (i < list.length && !isUserText(list[i])) i++;
    list = list.slice(i);
  }
  return list;
}

async function streamOnce(converseStream, request, emit) {
  let stream;
  try {
    stream = await converseStream(request);
  } catch (err) {
    throw classifyError(err);
  }
  const blocks = new Map();
  const filter = createThinkingFilter();
  let stopReason = null;
  let usage = {};
  let visible = '';
  const say = (t) => { if (t) { visible += t; emit({ type: 'text', delta: t }); } };

  try {
    for await (const ev of stream) {
      if (ev.contentBlockStart) {
        const s = ev.contentBlockStart.start || {};
        if (s.toolUse) blocks.set(ev.contentBlockStart.contentBlockIndex, { kind: 'tool', toolUseId: s.toolUse.toolUseId, name: s.toolUse.name, json: '' });
      } else if (ev.contentBlockDelta) {
        const i = ev.contentBlockDelta.contentBlockIndex;
        const d = ev.contentBlockDelta.delta || {};
        if (typeof d.text === 'string') {
          let b = blocks.get(i);
          if (!b) { b = { kind: 'text', text: '' }; blocks.set(i, b); }
          b.text += d.text;
          say(filter.push(d.text));
        } else if (d.toolUse) {
          const b = blocks.get(i);
          if (b?.kind === 'tool') b.json += d.toolUse.input || '';
        } else if (d.reasoningContent) {
          let b = blocks.get(i);
          if (!b) { b = { kind: 'reasoning', text: '' }; blocks.set(i, b); }
          if (d.reasoningContent.text) b.text += d.reasoningContent.text;
          if (d.reasoningContent.signature) b.signature = d.reasoningContent.signature;
          if (d.reasoningContent.redactedContent) b.redacted = d.reasoningContent.redactedContent;
        }
      } else if (ev.messageStop) {
        stopReason = ev.messageStop.stopReason;
      } else if (ev.metadata) {
        usage = ev.metadata.usage || {};
      } else {
        const key = Object.keys(ev).find((k) => /Exception$/.test(k));
        if (key) throw Object.assign(new Error(ev[key]?.message || key), { name: key });
      }
    }
  } catch (err) {
    throw classifyError(err);
  }
  say(filter.flush());

  const content = [];
  const toolUses = [];
  for (const i of [...blocks.keys()].sort((a, b) => a - b)) {
    const b = blocks.get(i);
    if (b.kind === 'reasoning') {
      content.push({ reasoningContent: b.redacted ? { redactedContent: b.redacted } : { reasoningText: { text: b.text, ...(b.signature ? { signature: b.signature } : {}) } } });
    } else if (b.kind === 'text') {
      const t = stripThinking(b.text);
      if (t) content.push({ text: t });
    } else if (b.kind === 'tool') {
      let input = {};
      let inputError = false;
      try { input = b.json ? JSON.parse(b.json) : {}; } catch { inputError = true; }
      content.push({ toolUse: { toolUseId: b.toolUseId, name: b.name, input: inputError ? {} : input } });
      toolUses.push({ toolUseId: b.toolUseId, name: b.name, input, inputError });
    }
  }
  if (!content.some((c) => c.text || c.toolUse)) {
    const t = "Sorry, I don't have a good answer to that. Could you put it another way?";
    say(t);
    content.push({ text: t });
  }
  return { message: { role: 'assistant', content }, toolUses, stopReason, usage, text: visible };
}

// Some models announce a tool call ("Let me check the open times") and then end the turn without making it.
// When that happens we nudge once; afterwards the announcement and the real call are merged into one message.
const ANNOUNCES_TOOL = /\b(let me|i'?ll|i will|i'?m going to|i am going to)\s+(check|look up|look|find|fetch|get|pull up|prepare|set up)\b|\b(options|times|card)\s+(that )?(appear|shown|below)\b/i;
export const NUDGE_TEXT = '[System note: you said you would use a tool but did not call it. If you meant to, call it now. Otherwise answer the visitor directly.]';
export const announcesTool = (text) => ANNOUNCES_TOOL.test(String(text));

const addUsage = (total, u) => {
  for (const k of ['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheWriteInputTokens']) total[k] += Number(u?.[k]) || 0;
};

const INTERRUPTED_TEXT = {
  budget: "I have to stop here for now. Please try again later, or use the contact page.",
  busy: "Sorry, I couldn't finish that. Please try again in a moment.",
  rounds: 'Sorry, that took too many steps. Could you say it another way?',
};

export async function runTurn({
  converseStream, modelId, system, messages, toolbox, emit, budget, price, maxRounds = 4, maxTokens = 600, log = console,
}) {
  const work = [...messages];
  const usage = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheWriteInputTokens: 0 };
  const toolsUsed = [];
  let costMicro = 0;
  let rounds = 0;
  let spoke = false;
  let didNudge = false;
  let nudged = null; // index of the assistant message that announced a tool without calling it

  const close = (why) => {
    const text = INTERRUPTED_TEXT[why];
    emit({ type: 'text', delta: `${spoke ? '\n\n' : ''}${text}` });
    work.push({ role: 'assistant', content: [{ text }] });
    return { messages: work, usage, toolsUsed, costMicro, rounds, interrupted: why };
  };

  for (let round = 0; round < maxRounds; round++) {
    const request = {
      modelId, system, messages: work,
      ...(toolbox.specs.length ? { toolConfig: { tools: toolbox.specs } } : {}),
      ...modelOptions(modelId, maxTokens),
    };
    const inputChars = JSON.stringify(request.system).length + JSON.stringify(request.messages).length
      + JSON.stringify(request.toolConfig || {}).length;

    let reservation;
    try {
      reservation = await budget.reserve(worstCaseMicroUsd(inputChars, maxTokens, price));
    } catch (err) {
      if (err instanceof LimitReached && round > 0) return { ...close('budget'), limit: err.code };
      throw err;
    }

    // Text from a later round starts a new paragraph after text from an earlier one.
    let firstInRound = true;
    const roundEmit = (e) => {
      if (e.type === 'text' && firstInRound) {
        firstInRound = false;
        if (spoke) e = { ...e, delta: `\n\n${e.delta}` };
      }
      if (e.type === 'text') spoke = true;
      emit(e);
    };

    let result;
    try {
      result = await streamOnce(converseStream, request, roundEmit);
    } catch (err) {
      await budget.refund(reservation).catch(() => {});
      if (err instanceof ModelBusy && round > 0) return close('busy');
      throw err;
    }
    rounds++;
    const cost = costMicroUsd(result.usage, price);
    costMicro += cost;
    await budget.settle(reservation, cost);
    addUsage(usage, result.usage);
    work.push(result.message);

    if (nudged !== null && result.toolUses.length > 0) {
      // Merge [announcement, nudge, this reply] into one assistant message so the stored history reads naturally.
      const [announcement] = work.splice(nudged, 2);
      work[work.length - 1] = { role: 'assistant', content: [...announcement.content, ...result.message.content] };
      nudged = null;
    }

    if (result.stopReason !== 'tool_use' || result.toolUses.length === 0) {
      if (!didNudge && toolbox.specs.length && round < maxRounds - 1 && announcesTool(result.text)) {
        didNudge = true;
        nudged = work.length - 1;
        work.push({ role: 'user', content: [{ text: NUDGE_TEXT }] });
        continue;
      }
      if (nudged !== null) {
        // The nudge didn't lead to a tool call: drop it and keep both replies as one message.
        const [announcement] = work.splice(nudged, 2);
        work[work.length - 1] = { role: 'assistant', content: [...announcement.content, ...work[work.length - 1].content] };
        nudged = null;
      }
      return { messages: work, usage, toolsUsed, costMicro, rounds, stopReason: result.stopReason };
    }

    const results = [];
    for (const tu of result.toolUses) {
      toolsUsed.push(tu.name);
      emit({ type: 'status', label: toolbox.statusLabel(tu.name) });
      let out;
      try {
        out = tu.inputError ? { error: 'The tool arguments were not valid JSON. Try again.' } : await toolbox.execute(tu.name, tu.input);
      } catch (err) {
        log.error?.(JSON.stringify({ event: 'tool_failed', tool: tu.name, error: err?.name || String(err) }));
        out = { error: 'Something went wrong on our side. Apologise and offer to pass a message instead.' };
      }
      results.push({ toolResult: { toolUseId: tu.toolUseId, content: [{ json: out }] } });
    }
    work.push({ role: 'user', content: results });
  }
  return close('rounds');
}
