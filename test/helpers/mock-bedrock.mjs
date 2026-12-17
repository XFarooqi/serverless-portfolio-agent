// A stand-in for Bedrock ConverseStream: replays scripted responses as the same event shapes the SDK yields.
// response: { text?: string | string[], toolUses?: [{ name, input, id? }], stopReason?, usage?, error?, midStreamError? }

export function toEvents(resp) {
  const events = [{ messageStart: { role: 'assistant' } }];
  let index = 0;
  const chunks = resp.text === undefined ? [] : Array.isArray(resp.text) ? resp.text : [resp.text];
  if (chunks.length) {
    for (const c of chunks) events.push({ contentBlockDelta: { contentBlockIndex: index, delta: { text: c } } });
    events.push({ contentBlockStop: { contentBlockIndex: index } });
    index++;
  }
  if (resp.midStreamError) events.push({ [resp.midStreamError]: { message: 'mid-stream failure' } });
  for (const [n, tu] of (resp.toolUses || []).entries()) {
    const json = typeof tu.rawInput === 'string' ? tu.rawInput : JSON.stringify(tu.input ?? {});
    events.push({ contentBlockStart: { contentBlockIndex: index, start: { toolUse: { toolUseId: tu.id || `tooluse_${n}_${Math.random().toString(36).slice(2, 8)}`, name: tu.name } } } });
    // split the JSON in two deltas, like the real stream does
    const mid = Math.floor(json.length / 2);
    events.push({ contentBlockDelta: { contentBlockIndex: index, delta: { toolUse: { input: json.slice(0, mid) } } } });
    events.push({ contentBlockDelta: { contentBlockIndex: index, delta: { toolUse: { input: json.slice(mid) } } } });
    events.push({ contentBlockStop: { contentBlockIndex: index } });
    index++;
  }
  events.push({ messageStop: { stopReason: resp.stopReason || ((resp.toolUses || []).length ? 'tool_use' : 'end_turn') } });
  events.push({ metadata: { usage: resp.usage || { inputTokens: 1000, outputTokens: 50, totalTokens: 1050 }, metrics: { latencyMs: 100 } } });
  return events;
}

export function createMockConverse(script) {
  const calls = [];
  const fn = async (request) => {
    calls.push(structuredClone(request));
    const resp = typeof script === 'function' ? await script(request, calls.length - 1) : script[calls.length - 1];
    if (!resp) throw new Error(`mock model: no scripted response for call ${calls.length}`);
    if (resp.error) throw Object.assign(new Error(resp.error), { name: resp.error });
    const events = toEvents(resp);
    return (async function* stream() { for (const e of events) yield e; })();
  };
  fn.calls = calls;
  return fn;
}
