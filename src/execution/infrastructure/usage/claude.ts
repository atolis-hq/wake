import { join } from 'node:path';
import type {
  RunnerUsageReader,
  RunnerUsageReading,
  RunnerUsageWindow,
} from '../../contracts/runner-usage.js';
import { ClaudeConnectionId } from '../connections/claude.js';
import {
  Reason,
  anySet,
  available,
  expiredAt,
  loadCredential,
  resolveUsageHomes,
  titleCase,
  windowFrom,
  type UsageReaderOptions,
} from './common.js';
import { asNumber, asRecord, asString, unavailable } from './gateway.js';

const environmentKeys = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'];

export function createClaudeUsageReader(options: UsageReaderOptions): RunnerUsageReader {
  const now = options.now ?? Date.now;
  return {
    connectionId: ClaudeConnectionId,
    async read(signal) {
      if (anySet(options.environment, environmentKeys)) return unavailable(Reason.Unsupported);
      const credential = await loadCredential(
        join(resolveUsageHomes(options.environment).claude, '.credentials.json'),
        (value) => {
          const oauth = asRecord(asRecord(value)?.claudeAiOauth);
          return oauth ? { token: asString(oauth.accessToken), extra: oauth } : undefined;
        },
      );
      if (!credential.ok) return credential.reading;
      const expired = expiredAt(asNumber(credential.extra.expiresAt), now());
      if (expired) return expired;
      const result = await options.gateway.request({
        credential: credential.token,
        url: 'https://api.anthropic.com/api/oauth/usage',
        headers: {
          authorization: `Bearer ${credential.token}`,
          'anthropic-beta': 'oauth-2025-04-20',
          accept: 'application/json',
        },
        signal,
      });
      return result.ok
        ? parseClaudeUsage(result.body, asString(credential.extra.subscriptionType))
        : result.reading;
    },
  };
}

function scopedWindows(limits: unknown, windows: RunnerUsageWindow[]) {
  const scoped = new Set<string>();
  if (!Array.isArray(limits)) return scoped;
  for (const raw of limits as unknown[]) {
    const entry = asRecord(raw);
    const model = asString(asRecord(entry?.scope)?.model);
    if (entry?.kind !== 'weekly_scoped' || !model) continue;
    const parsed = windowFrom(`Weekly (${titleCase(model)})`, entry.percent, entry.resets_at);
    if (!parsed) continue;
    windows.push(parsed);
    scoped.add(model.toLowerCase());
  }
  return scoped;
}

function legacyWindows(root: Record<string, unknown>, scoped: ReadonlySet<string>) {
  const windows: RunnerUsageWindow[] = [];
  for (const model of ['opus', 'sonnet']) {
    if (scoped.has(model)) continue;
    const entry = asRecord(root[`seven_day_${model}`]);
    const parsed = windowFrom(`Weekly (${titleCase(model)})`, entry?.utilization, entry?.resets_at);
    if (parsed) windows.push(parsed);
  }
  return windows;
}

function extraUsageDetails(root: Record<string, unknown>) {
  const enabled = asRecord(root.extra_usage)?.is_enabled;
  return typeof enabled === 'boolean'
    ? [{ label: 'Extra usage', value: enabled ? 'Enabled' : 'Disabled' }]
    : [];
}

/** Reconciles the legacy keys and `limits[]`; each entry is validated on its own. */
export function parseClaudeUsage(body: unknown, plan?: string): RunnerUsageReading {
  const root = asRecord(body);
  if (!root) return unavailable(Reason.Unavailable);
  const windows: RunnerUsageWindow[] = [];
  for (const [key, label] of [
    ['five_hour', '5-hour session'],
    ['seven_day', 'Weekly'],
  ] as const) {
    const entry = asRecord(root[key]);
    const parsed = windowFrom(label, entry?.utilization, entry?.resets_at);
    if (parsed) windows.push(parsed);
  }
  const scoped = scopedWindows(root.limits, windows);
  windows.push(...legacyWindows(root, scoped));
  if (windows.length === 0) return unavailable(Reason.Unavailable);
  return available({
    plan,
    windows,
    details: extraUsageDetails(root),
  });
}
