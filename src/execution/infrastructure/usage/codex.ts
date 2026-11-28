import { join } from 'node:path';
import type {
  RunnerUsageBalance,
  RunnerUsageReader,
  RunnerUsageReading,
  RunnerUsageWindow,
} from '../../contracts/runner-usage.js';
import { CodexConnectionId } from '../connections/codex.js';
import {
  Reason,
  anySet,
  available,
  expiredAt,
  jwtExpiryMs,
  loadCredential,
  resolveUsageHomes,
  titleCase,
  windowFrom,
  type UsageReaderOptions,
} from './common.js';
import { asNumber, asRecord, asString, unavailable } from './gateway.js';

const userAgent = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36';

export function createCodexUsageReader(options: UsageReaderOptions): RunnerUsageReader {
  const now = options.now ?? Date.now;
  return {
    connectionId: CodexConnectionId,
    async read(signal) {
      if (anySet(options.environment, ['OPENAI_API_KEY', 'CODEX_API_KEY']))
        return unavailable(Reason.Unsupported);
      const credential = await loadCredential(
        join(resolveUsageHomes(options.environment).codex, 'auth.json'),
        (value) => {
          const tokens = asRecord(asRecord(value)?.tokens);
          return tokens ? { token: asString(tokens.access_token), extra: tokens } : undefined;
        },
      );
      if (!credential.ok) return credential.reading;
      const expired = expiredAt(jwtExpiryMs(credential.token), now());
      if (expired) return expired;
      const account = asString(credential.extra.account_id);
      const result = await options.gateway.request({
        credential: credential.token,
        url: 'https://chatgpt.com/backend-api/wham/usage',
        headers: {
          authorization: `Bearer ${credential.token}`,
          accept: 'application/json',
          'user-agent': userAgent,
          ...(account ? { 'chatgpt-account-id': account } : {}),
        },
        signal,
      });
      return result.ok ? parseCodexUsage(result.body) : result.reading;
    },
  };
}

function durationLabel(seconds: number) {
  const hours = seconds / 3600;
  return hours >= 48 && hours % 24 === 0 ? `${hours / 24}-day` : `${Math.round(hours)}-hour`;
}

function codexWindows(prefix: string, value: unknown): RunnerUsageWindow[] {
  const limit = asRecord(value);
  const out: RunnerUsageWindow[] = [];
  for (const [key, ordinal] of [
    ['primary_window', 'Primary'],
    ['secondary_window', 'Secondary'],
  ] as const) {
    const entry = asRecord(limit?.[key]);
    // The window length is reported, not assumed.
    const seconds = asNumber(entry?.limit_window_seconds);
    const label = prefix + (seconds && seconds > 0 ? durationLabel(seconds) : ordinal);
    const parsed = windowFrom(label, entry?.used_percent, entry?.reset_at, seconds);
    if (parsed) out.push(parsed);
  }
  return out;
}

function creditBalances(value: unknown): RunnerUsageBalance[] {
  const raw = asRecord(value)?.balance;
  const balance = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : asNumber(raw);
  return balance !== undefined && Number.isFinite(balance)
    ? [{ label: 'Credits', unit: 'credits', remaining: balance }]
    : [];
}

function additionalWindows(value: unknown): RunnerUsageWindow[] {
  if (!Array.isArray(value)) return [];
  return (value as unknown[]).flatMap((raw) => {
    const entry = asRecord(raw);
    const name = asString(entry?.limit_name) ?? asString(entry?.metered_feature);
    return name ? codexWindows(`${titleCase(name)} `, entry?.rate_limit) : [];
  });
}

export function parseCodexUsage(body: unknown): RunnerUsageReading {
  const root = asRecord(body);
  if (!root) return unavailable(Reason.Unavailable);
  const windows = [
    ...codexWindows('', root.rate_limit),
    ...additionalWindows(root.additional_rate_limits),
    ...codexWindows('Code review ', root.code_review_rate_limit),
  ];
  const balances = creditBalances(root.credits);
  if (windows.length === 0 && balances.length === 0) return unavailable(Reason.Unavailable);
  return available({ plan: asString(root.plan_type), windows, balances });
}
