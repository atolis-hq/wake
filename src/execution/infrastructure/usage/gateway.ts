import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  RunnerUsageState,
  RunnerUsageUnavailableReason,
  type RunnerUsageReading,
} from '../../contracts/runner-usage.js';

export const usageRequestTimeoutMs = 15_000;

export const defaultBackoffMs = 15 * 60_000;
const maximumBackoffMs = 6 * 60 * 60_000;

const detailFor = {
  [RunnerUsageUnavailableReason.NotConnected]: 'No saved login was found. Connect this tool.',
  [RunnerUsageUnavailableReason.Expired]: 'The saved login has expired. Reconnect this tool.',
  [RunnerUsageUnavailableReason.Rejected]:
    'The provider rejected the saved login. Reconnect this tool.',
  [RunnerUsageUnavailableReason.RateLimited]:
    'The provider is rate-limiting usage requests. Wake will retry later.',
  [RunnerUsageUnavailableReason.Unsupported]: 'Usage is not available for this tool.',
  [RunnerUsageUnavailableReason.Unavailable]:
    'Usage could not be read. The provider response was unavailable or unrecognised.',
} as const;

export type UnavailableReading = Extract<
  RunnerUsageReading,
  { state: typeof RunnerUsageState.Unavailable }
>;

export function unavailable(
  reason: RunnerUsageUnavailableReason,
  until?: string,
): UnavailableReading {
  return {
    state: RunnerUsageState.Unavailable,
    reason,
    detail: detailFor[reason],
    ...(until ? { until } : {}),
  };
}

export type GatewayResult =
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false; readonly reading: UnavailableReading };

export interface UsageGatewayOptions {
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly timeoutMs?: number;
}

export interface UsageRequest {
  /** Used only to derive the back-off key; never sent anywhere but in `headers`. */
  readonly credential: string;
  readonly url: string;
  readonly method?: 'GET' | 'POST';
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly signal: AbortSignal;
}

/** Parses Retry-After as delta-seconds or an HTTP date. */
export function retryAfterMs(header: string | null, now: number): number {
  if (header) {
    const value = /^\d+$/.test(header.trim()) ? Number(header) * 1000 : Date.parse(header) - now;
    if (Number.isFinite(value) && value > 0) return Math.min(value, maximumBackoffMs);
  }
  return defaultBackoffMs;
}

/** Bounded HTTP for private usage endpoints with a per-credential 429 back-off. */
export function createUsageGateway(options: UsageGatewayOptions = {}) {
  const fetchImplementation = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? usageRequestTimeoutMs;
  const backoffs = new Map<string, number>();
  return {
    async request(request: UsageRequest): Promise<GatewayResult> {
      const key = createHash('sha256').update(request.credential).digest('hex');
      const blockedUntil = backoffs.get(key);
      if (blockedUntil !== undefined) {
        if (blockedUntil > now())
          return {
            ok: false,
            reading: unavailable(
              RunnerUsageUnavailableReason.RateLimited,
              new Date(blockedUntil).toISOString(),
            ),
          };
        backoffs.delete(key);
      }
      try {
        const response = await fetchImplementation(request.url, {
          method: request.method ?? 'GET',
          headers: request.headers,
          ...(request.body === undefined ? {} : { body: request.body }),
          redirect: 'error',
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]),
        });
        if (response.status === 401 || response.status === 403)
          return { ok: false, reading: unavailable(RunnerUsageUnavailableReason.Rejected) };
        if (response.status === 429) {
          const until = now() + retryAfterMs(response.headers.get('retry-after'), now());
          backoffs.set(key, until);
          return {
            ok: false,
            reading: unavailable(
              RunnerUsageUnavailableReason.RateLimited,
              new Date(until).toISOString(),
            ),
          };
        }
        if (!response.ok || /html/i.test(response.headers.get('content-type') ?? ''))
          return { ok: false, reading: unavailable(RunnerUsageUnavailableReason.Unavailable) };
        return { ok: true, body: JSON.parse(await response.text()) as unknown };
      } catch {
        // Errors can echo request details; surface only a fixed state.
        return { ok: false, reading: unavailable(RunnerUsageUnavailableReason.Unavailable) };
      }
    },
  };
}

export type UsageGateway = ReturnType<typeof createUsageGateway>;

export type JsonFile =
  | { readonly kind: 'ok'; readonly value: unknown }
  | { readonly kind: 'missing' }
  | { readonly kind: 'file-error' };

export async function readJsonFile(path: string): Promise<JsonFile> {
  try {
    return { kind: 'ok', value: JSON.parse(await readFile(path, 'utf8')) as unknown };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { kind: 'missing' }
      : { kind: 'file-error' };
  }
}

export const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

export const asString = (value: unknown) =>
  typeof value === 'string' && value !== '' ? value : undefined;

export const asNumber = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/** Epoch seconds or milliseconds, or an ISO string, to ISO; otherwise undefined. */
export function asIsoTime(value: unknown): string | undefined {
  const parsed =
    typeof value === 'number'
      ? value < 1e11
        ? value * 1000
        : value
      : typeof value === 'string'
        ? Date.parse(value)
        : Number.NaN;
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}
