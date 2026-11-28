import { join } from 'node:path';
import type { RunnerUsageReader, RunnerUsageReading } from '../../contracts/runner-usage.js';
import { CursorConnectionId } from '../connections/cursor.js';
import {
  Reason,
  anySet,
  available,
  expiredAt,
  jwtExpiryMs,
  loadCredential,
  type UsageReaderOptions,
} from './common.js';
import { asIsoTime, asNumber, asRecord, asString, unavailable } from './gateway.js';

export function createCursorUsageReader(options: UsageReaderOptions): RunnerUsageReader {
  const now = options.now ?? Date.now;
  return {
    connectionId: CursorConnectionId,
    async read(signal) {
      if (anySet(options.environment, ['CURSOR_API_KEY'])) return unavailable(Reason.Unsupported);
      // Desktop sqlite stores are not read; only the CLI's auth.json is.
      const credential = await loadCredential(join(options.homes.cursor, 'auth.json'), (value) => ({
        token: asString(asRecord(value)?.accessToken),
        extra: undefined,
      }));
      // The auth.json layout is unverified, so a missing token must not claim "not connected".
      if (!credential.ok)
        return credential.reading.reason === Reason.NotConnected
          ? unavailable(Reason.Unsupported)
          : credential.reading;
      const expired = expiredAt(jwtExpiryMs(credential.token), now());
      if (expired) return expired;
      const result = await options.gateway.request({
        credential: credential.token,
        method: 'POST',
        url: 'https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage',
        headers: {
          authorization: `Bearer ${credential.token}`,
          'content-type': 'application/json',
          'connect-protocol-version': '1',
        },
        body: '{}',
        signal,
      });
      return result.ok ? parseCursorUsage(result.body) : result.reading;
    },
  };
}

function dollars(value: unknown) {
  const number = typeof value === 'string' && value !== '' ? Number(value) : asNumber(value);
  return number !== undefined && Number.isFinite(number) ? number / 100 : undefined;
}

function cycleEnd(value: unknown) {
  return asIsoTime(typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value);
}

function optionalCursorFields(
  used: number | undefined,
  remaining: number | undefined,
  limit: number | undefined,
  resetsAt: string | undefined,
) {
  return {
    ...(used === undefined ? {} : { used }),
    ...(remaining === undefined ? {} : { remaining }),
    ...(limit === undefined ? {} : { limit }),
    ...(resetsAt === undefined ? {} : { resetsAt }),
  };
}

export function parseCursorUsage(body: unknown): RunnerUsageReading {
  const plan = asRecord(asRecord(body)?.planUsage);
  const used = dollars(plan?.totalSpend);
  const remaining = dollars(plan?.remaining);
  const limit = dollars(plan?.limit);
  if (used === undefined && remaining === undefined && limit === undefined)
    return unavailable(Reason.Unavailable);
  const resetsAt = cycleEnd(asRecord(body)?.billingCycleEnd);
  return available({
    balances: [
      {
        label: 'Plan usage',
        unit: 'USD',
        ...optionalCursorFields(used, remaining, limit, resetsAt),
      },
    ],
  });
}
