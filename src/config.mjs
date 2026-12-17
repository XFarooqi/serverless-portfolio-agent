// Settings that come from the environment (set by template.yaml). Everything has a safe default so the
// same code runs in Lambda, in the local dev server and in tests.

export const DEFAULT_MODEL_ID = 'global.amazon.nova-2-lite-v1:0';

const number = (env, key, fallback, min, max) => {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new Error(`${key} must be a number between ${min} and ${max}, got "${raw}"`);
  }
  return n;
};

export function normalizeOrigin(value) {
  try {
    const u = new URL(String(value).trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.origin.toLowerCase();
  } catch {
    return null;
  }
}

export function loadConfig(env = process.env) {
  const allowedOrigins = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(normalizeOrigin)
    .filter(Boolean);

  // deploy.sh puts https://<domain> first; owner emails use it in manage.sh commands.
  let siteDomain = env.SITE_DOMAIN || '';
  if (!siteDomain && allowedOrigins[0]) siteDomain = new URL(allowedOrigins[0]).hostname.replace(/^www\./, '');

  return {
    region: env.AWS_REGION || 'us-east-1',
    siteDomain: siteDomain || 'example.com',
    tableName: env.TABLE_NAME || '',
    topicArn: env.TOPIC_ARN || '',
    // Optional: owner emails from the owner's own domain through Amazon SES ("Name <address>" or an address).
    notifyFrom: String(env.NOTIFY_FROM || '').trim(),
    ownerEmail: String(env.OWNER_EMAIL || '').trim().toLowerCase(),
    modelId: env.MODEL_ID || DEFAULT_MODEL_ID,
    allowedOrigins,
    stackUuid: env.STACK_UUID || 'local-development',
    dailyBudgetUsd: number(env, 'DAILY_BUDGET_USD', 1, 0, 1000),
    monthlyBudgetUsd: number(env, 'MONTHLY_BUDGET_USD', 5, 0, 10000),
    limits: {
      messagesPerHour: number(env, 'LIMIT_MESSAGES_PER_HOUR', 20, 1, 1000),
      messagesPerDay: number(env, 'LIMIT_MESSAGES_PER_DAY', 60, 1, 10000),
      bookingsPerDay: number(env, 'LIMIT_BOOKINGS_PER_DAY', 2, 0, 50),
      ownerMessagesPerDay: number(env, 'LIMIT_OWNER_MESSAGES_PER_DAY', 3, 0, 50),
      bookingsPerEmailPerDay: number(env, 'LIMIT_BOOKINGS_PER_EMAIL_PER_DAY', 1, 0, 50),
      bookingsPerDayTotal: number(env, 'LIMIT_BOOKINGS_PER_DAY_TOTAL', 10, 0, 200),
      ownerLinksPerHour: 3,
      ownerLinksPerDay: 10,
      notificationsPerHour: number(env, 'LIMIT_NOTIFICATIONS_PER_HOUR', 30, 1, 500),
      maxMessageChars: 1000,
      maxVisitorTurns: number(env, 'LIMIT_TURNS_PER_CONVERSATION', 30, 1, 200),
    },
    maxTokens: number(env, 'MAX_TOKENS', 600, 100, 4000),
    maxRounds: number(env, 'MAX_ROUNDS', 4, 1, 8),
    historyMessages: 20,
    retention: {
      conversationDays: number(env, 'KEEP_CONVERSATIONS_DAYS', 7, 1, 365),
      bookingDaysAfter: 30,
      ownerMessageDays: 90,
    },
    pauseCacheMs: 30_000,
    settingsCacheMs: 30_000,
    calendar: { refreshMs: 10 * 60_000, leaseMs: 30_000, visitorWaitMs: 5_000, fetchTimeoutMs: 8_000, maxBytes: 5 * 1024 * 1024, maxCalendars: 3 },
    owner: { linkMinutes: 15, sessionHours: 12, longSessionDays: 30 },
  };
}
