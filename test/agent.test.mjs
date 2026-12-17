import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createThinkingFilter, stripThinking, runTurn, trimHistory, trimForStorage, modelOptions, ModelBusy } from '../src/agent.mjs';
import { Budget, LimitReached, takeVisitorMessage, visitorKey, emailKey } from '../src/limits.mjs';
import { createMemoryStore } from '../src/store.mjs';
import { priceFor } from '../src/pricing.mjs';
import { createMockConverse } from './helpers/mock-bedrock.mjs';

test('thinking filter hides <thinking> blocks even when tags are split across chunks', () => {
  const f = createThinkingFilter();
  const chunks = ['<thin', 'king>I should call', ' the tool</thi', 'nking>\n\nHere', ' are times. a < b <th', 'is is fine'];
  const out = chunks.map((c) => f.push(c)).join('') + f.flush();
  assert.equal(out, 'Here are times. a < b <this is fine');
  const g = createThinkingFilter();
  assert.equal(g.push('<thinking>never closed') + g.flush(), '');
  assert.equal(stripThinking('<thinking>x</thinking> Hi'), 'Hi');
  const r = createThinkingFilter();
  assert.equal(['<resp', 'onse>I don\'t know.</res', 'ponse>'].map((c) => r.push(c)).join('') + r.flush(), "I don't know.");
  assert.equal(stripThinking('<response>Hi</response>'), 'Hi');
});

test('model options: no sampling params and thinking off for Claude; low temperature for Nova', () => {
  assert.deepEqual(modelOptions('global.anthropic.claude-haiku-5-5', 600), { inferenceConfig: { maxTokens: 600 }, additionalModelRequestFields: { thinking: { type: 'disabled' } } });
  assert.equal(modelOptions('amazon.nova-lite-v1:0', 600).inferenceConfig.temperature, 0.2);
});

test('history trimming keeps tool calls paired and starts at a visitor message', () => {
  const u = (t) => ({ role: 'user', content: [{ text: t }] });
  const a = (t) => ({ role: 'assistant', content: [{ text: t }] });
  const tu = { role: 'assistant', content: [{ toolUse: { toolUseId: '1', name: 'x', input: {} } }] };
  const tr = { role: 'user', content: [{ toolResult: { toolUseId: '1', content: [{ json: {} }] } }] };
  const msgs = [u('1'), a('1'), u('2'), tu, tr, a('2'), u('3')];
  const t = trimHistory(msgs, 4);
  assert.deepEqual(t, [u('3')]);
  assert.deepEqual(trimHistory(msgs, 5)[0], u('2'));
  const big = Array.from({ length: 40 }, (_, i) => (i % 2 ? a('x'.repeat(5000)) : u('y'.repeat(5000))));
  const kept = trimForStorage(big, 60_000);
  assert.ok(JSON.stringify(kept).length <= 60_000);
  assert.equal(kept[0].role, 'user');
});

test('per-visitor limits and hashed keys', async () => {
  const store = createMemoryStore();
  const now = Date.UTC(2026, 11, 17, 10);
  const limits = { messagesPerHour: 3, messagesPerDay: 5 };
  const k = visitorKey('203.0.113.9', 'stack', now);
  assert.match(k, /^[0-9a-f]{32}$/);
  assert.notEqual(k, visitorKey('203.0.113.9', 'stack', now + 86_400_000), 'salt rotates daily');
  assert.ok(!JSON.stringify([...store.items.values()]).includes('203.0.113.9'));
  for (let i = 0; i < 3; i++) assert.equal(await takeVisitorMessage(store, k, limits, now), true);
  assert.equal(await takeVisitorMessage(store, k, limits, now), false);
  assert.equal(await takeVisitorMessage(store, k, limits, now + 3600_000), true);
  assert.equal(emailKey('A@x.com', 's'), emailKey('a@X.COM', 's'));
});

test('budget: reservations never exceed the ceiling, even when racing; settle and refund adjust', async () => {
  const store = createMemoryStore();
  const budget = new Budget(store, { dailyUsd: 0.001, monthlyUsd: 1 }, () => Date.UTC(2026, 11, 17)); // 1000 micro-dollars a day
  const attempts = await Promise.allSettled(Array.from({ length: 50 }, () => budget.reserve(100)));
  const granted = attempts.filter((r) => r.status === 'fulfilled');
  assert.equal(granted.length, 10);
  assert.ok(attempts.filter((r) => r.status === 'rejected').every((r) => r.reason instanceof LimitReached && r.reason.code === 'budget_day'));
  await budget.settle(granted[0].value, 30); // real cost lower than reserved
  assert.equal((await budget.spent()).dayUsd, 0.00093);
  await budget.refund(granted[1].value);
  assert.equal((await budget.spent()).dayUsd, 0.00083);
  const monthly = new Budget(createMemoryStore(), { dailyUsd: 10, monthlyUsd: 0.0001 }, () => 0);
  await assert.rejects(monthly.reserve(200), (e) => e.code === 'budget_month');
  assert.equal((await monthly.spent()).dayUsd, 0, 'day reservation refunded when the month refuses');
});

function harness(script, { budgetUsd = 1, maxRounds = 4 } = {}) {
  const events = [];
  const converse = createMockConverse(script);
  const executed = [];
  const toolbox = {
    specs: [{ toolSpec: { name: 'find_open_times', description: 'x', inputSchema: { json: { type: 'object' } } } }],
    statusLabel: () => 'Working…',
    async execute(name, input) { executed.push({ name, input }); return { times: [{ time_id: '2026-12-18T10:00Z' }] }; },
  };
  const store = createMemoryStore();
  const budget = new Budget(store, { dailyUsd: budgetUsd, monthlyUsd: 5 });
  const run = () => runTurn({
    converseStream: converse, modelId: 'amazon.nova-lite-v1:0', system: [{ text: 's' }], messages: [{ role: 'user', content: [{ text: 'hi' }] }],
    toolbox, emit: (e) => events.push(e), budget, price: priceFor('amazon.nova-lite-v1:0'), maxRounds, maxTokens: 600, log: { error() {} },
  });
  return { run, events, converse, executed, budget };
}

test('agent loop: plain answer streams text and settles real cost', async () => {
  const h = harness([{ text: ['Sam builds ', 'serverless apps.'], usage: { inputTokens: 2000, outputTokens: 10 } }]);
  const r = await h.run();
  assert.equal(h.events.filter((e) => e.type === 'text').map((e) => e.delta).join(''), 'Sam builds serverless apps.');
  assert.equal(r.rounds, 1);
  assert.equal(r.costMicro, Math.ceil(2000 * 0.06 + 10 * 0.24)); // rounded up on purpose
  assert.equal((await h.budget.spent()).dayUsd, 0.000123);
  assert.equal(h.converse.calls[0].system[0].text, 's');
  assert.equal(h.converse.calls[0].inferenceConfig.maxTokens, 600);
});

test('agent loop: tool round trip passes results back and hides thinking', async () => {
  const h = harness([
    { text: '<thinking>call the tool</thinking>Let me check.', toolUses: [{ name: 'find_open_times', input: { part_of_day: 'morning' }, id: 't1' }] },
    { text: 'Here are some times.' },
  ]);
  const r = await h.run();
  assert.deepEqual(h.executed, [{ name: 'find_open_times', input: { part_of_day: 'morning' } }]);
  const second = h.converse.calls[1].messages;
  assert.deepEqual(second.at(-2).content.map((c) => Object.keys(c)[0]), ['text', 'toolUse']);
  assert.equal(second.at(-2).content[0].text, 'Let me check.', 'thinking stripped from stored history');
  assert.equal(second.at(-1).content[0].toolResult.toolUseId, 't1');
  assert.ok(h.events.some((e) => e.type === 'status'));
  assert.ok(!h.events.some((e) => e.type === 'text' && e.delta.includes('thinking')));
  assert.equal(r.messages.at(-1).content[0].text, 'Here are some times.');
});

test('agent loop: round cap closes the turn with valid history', async () => {
  const always = () => ({ toolUses: [{ name: 'find_open_times', input: {} }] });
  const h = harness(always, { maxRounds: 2 });
  const r = await h.run();
  assert.equal(r.interrupted, 'rounds');
  assert.equal(r.messages.at(-1).role, 'assistant');
  assert.equal(h.converse.calls.length, 2);
});

test('agent loop: throttling before any output is reported as busy and refunded', async () => {
  const h = harness([{ error: 'ThrottlingException' }]);
  await assert.rejects(h.run(), (e) => e instanceof ModelBusy);
  assert.equal((await h.budget.spent()).dayUsd, 0);
});

test('agent loop: mid-stream model error is busy too', async () => {
  const h = harness([{ text: 'partial', midStreamError: 'throttlingException' }]);
  await assert.rejects(h.run(), (e) => e instanceof ModelBusy);
});

test('agent loop: ceiling reached on the first call throws before any model call', async () => {
  const h = harness([{ text: 'never' }], { budgetUsd: 0.00001 });
  await assert.rejects(h.run(), (e) => e instanceof LimitReached);
  assert.equal(h.converse.calls.length, 0);
});

test('agent loop: invalid tool JSON is reported to the model, not executed', async () => {
  const h = harness([
    { toolUses: [{ name: 'find_open_times', rawInput: '{"from_date": ' }] },
    { text: 'Sorry about that.' },
  ]);
  await h.run();
  assert.equal(h.executed.length, 0);
  assert.match(JSON.stringify(h.converse.calls[1].messages.at(-1)), /not valid JSON/);
});

test('agent loop: text from a later round starts a new paragraph', async () => {
  const h = harness([
    { text: 'Let me check.', toolUses: [{ name: 'find_open_times', input: {} }] },
    { text: 'Here are times.' },
  ]);
  await h.run();
  assert.equal(h.events.filter((e) => e.type === 'text').map((e) => e.delta).join(''), 'Let me check.\n\nHere are times.');
});

test('agent loop: an announced but missing tool call gets one nudge, and the history is merged cleanly', async () => {
  const h = harness([
    { text: 'Let me check the open times for you.' },
    { toolUses: [{ name: 'find_open_times', input: {}, id: 't9' }] },
    { text: 'Pick one of the times below.' },
  ]);
  const r = await h.run();
  assert.deepEqual(h.executed.map((e) => e.name), ['find_open_times']);
  assert.match(JSON.stringify(h.converse.calls[1].messages.at(-1)), /System note/);
  const stored = JSON.stringify(r.messages);
  assert.ok(!stored.includes('System note'), 'nudge not kept in history');
  assert.deepEqual(r.messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant']);
  assert.deepEqual(r.messages[1].content.map((c) => Object.keys(c)[0]), ['text', 'toolUse']);
  assert.match(h.events.filter((e) => e.type === 'text').map((e) => e.delta).join(''), /Let me check[\s\S]*Pick one/);
});

test('agent loop: a nudge that leads nowhere is dropped and both replies are kept as one message', async () => {
  const h = harness([{ text: "I'll look into that." }, { text: 'Actually, Sam is based in Manchester.' }]);
  const r = await h.run();
  assert.equal(h.converse.calls.length, 2);
  assert.deepEqual(r.messages.map((m) => m.role), ['user', 'assistant']);
  assert.equal(r.messages[1].content.length, 2);
});

test('agent loop: plain answers are never nudged', async () => {
  const h = harness([{ text: 'Sam is based in Manchester.' }]);
  await h.run();
  assert.equal(h.converse.calls.length, 1);
});
