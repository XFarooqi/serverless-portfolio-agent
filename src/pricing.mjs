// Bedrock on-demand prices in USD per 1 million tokens, us-east-1, from the AWS public price list
// (pricing.us-east-1.amazonaws.com, AmazonBedrock and AmazonBedrockFoundationModels offers), checked
// 2026-12-17. Used only to keep the spending ceilings honest; AWS's bill is the source of truth.

export const PRICES_CHECKED = '2026-12-17';

const NOVA_MICRO = { input: 0.035, output: 0.14, cacheRead: 0.00875, cacheWrite: 0 };
const NOVA_LITE = { input: 0.06, output: 0.24, cacheRead: 0.015, cacheWrite: 0 };

export const PRICES = {
  'amazon.nova-micro-v1:0': NOVA_MICRO,
  'us.amazon.nova-micro-v1:0': NOVA_MICRO,
  'amazon.nova-lite-v1:0': NOVA_LITE,
  'us.amazon.nova-lite-v1:0': NOVA_LITE,
  'us.amazon.nova-2-lite-v1:0': { input: 0.33, output: 2.75, cacheRead: 0.0825, cacheWrite: 0 },
  'global.amazon.nova-2-lite-v1:0': { input: 0.30, output: 2.50, cacheRead: 0.075, cacheWrite: 0 },
  'us.anthropic.claude-haiku-5-5': { input: 0.11, output: 0.55, cacheRead: 0.011, cacheWrite: 0.1375 },
  'global.anthropic.claude-haiku-5-5': { input: 0.10, output: 0.50, cacheRead: 0.01, cacheWrite: 0.125 },
};

// For a model we don't know, assume an expensive one so the ceilings stay on the safe side.
export const UNKNOWN_MODEL_PRICE = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };

export function priceFor(modelId, env = {}) {
  if (env.PRICE_INPUT_PER_MTOK && env.PRICE_OUTPUT_PER_MTOK) {
    const input = Number(env.PRICE_INPUT_PER_MTOK);
    const output = Number(env.PRICE_OUTPUT_PER_MTOK);
    if (Number.isFinite(input) && Number.isFinite(output) && input >= 0 && output >= 0) {
      return { input, output, cacheRead: input, cacheWrite: input * 1.25, known: true };
    }
  }
  const p = PRICES[modelId];
  return p ? { ...p, known: true } : { ...UNKNOWN_MODEL_PRICE, known: false };
}

// tokens x (USD per million tokens) = micro-dollars. Rounded up so we never under-count.
export function costMicroUsd(usage = {}, price) {
  const t = (k) => Math.max(0, Number(usage[k]) || 0);
  const micro = t('inputTokens') * price.input
    + t('outputTokens') * price.output
    + t('cacheReadInputTokens') * price.cacheRead
    + t('cacheWriteInputTokens') * price.cacheWrite;
  return Math.ceil(micro);
}

// Worst case for one model call: every input token at full price plus the maximum output.
export function estimateTokens(text) {
  return Math.ceil(String(text).length / 3);
}

export function worstCaseMicroUsd(inputChars, maxTokens, price) {
  const inputTokens = Math.ceil(inputChars / 3);
  return Math.ceil(inputTokens * Math.max(price.input, price.cacheWrite) + maxTokens * price.output);
}
