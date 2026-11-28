import {
  RunnerUsageState,
  RunnerUsageUnavailableReason,
  type RunnerUsageReader,
  type RunnerUsageReport,
  type RunnerUsageService,
} from '../../contracts/runner-usage.js';
import { unavailable } from './gateway.js';

export const runnerUsageTtlMs = 10 * 60_000;
const rejectedTtlMs = 60_000;
const minRefreshGapMs = 30_000;

/**
 * Live, in-memory readings. Reads are lazy: a fresh cache entry makes no provider
 * call, and the gateway's per-credential back-off also bounds forced refreshes.
 */
export function createRunnerUsageService(options: {
  readonly readers: readonly RunnerUsageReader[];
  readonly now?: () => number;
  readonly ttlMs?: number;
}): RunnerUsageService {
  const now = options.now ?? (() => Date.now());
  const ttl = options.ttlMs ?? runnerUsageTtlMs;
  const cache = new Map<string, { readonly at: number; readonly report: RunnerUsageReport }>();
  const inflight = new Map<string, Promise<RunnerUsageReport>>();

  // Local-file outcomes cost no provider call, so they are never cached: a reconnect must show
  // immediately. A rejected login is cached only briefly for the same reason.
  function ttlFor(report: RunnerUsageReport): number {
    if (report.state !== RunnerUsageState.Unavailable) return ttl;
    switch (report.reason) {
      case RunnerUsageUnavailableReason.NotConnected:
      case RunnerUsageUnavailableReason.Expired:
      case RunnerUsageUnavailableReason.Unsupported:
        return 0;
      case RunnerUsageUnavailableReason.Rejected:
        return Math.min(ttl, rejectedTtlMs);
      default:
        return ttl;
    }
  }

  function load(reader: RunnerUsageReader, force: boolean): Promise<RunnerUsageReport> {
    const cached = cache.get(reader.connectionId);
    const age = cached ? now() - cached.at : Infinity;
    // A forced refresh still honours a short minimum gap so a loop cannot hammer providers.
    const ttlLeft = cached ? ttlFor(cached.report) : 0;
    if (cached && ttlLeft > 0 && age < (force ? Math.min(minRefreshGapMs, ttlLeft) : ttlLeft))
      return Promise.resolve(cached.report);
    const running = inflight.get(reader.connectionId);
    if (running) return running;
    const started = (async (): Promise<RunnerUsageReport> => {
      let reading;
      try {
        reading = await reader.read(new AbortController().signal);
      } catch {
        // A failing reader degrades only its own entry.
        reading = unavailable(RunnerUsageUnavailableReason.Unavailable);
      }
      const at = now();
      const report = {
        ...reading,
        connectionId: reader.connectionId,
        readAt: new Date(at).toISOString(),
      } as RunnerUsageReport;
      cache.set(reader.connectionId, { at, report });
      return report;
    })().finally(() => inflight.delete(reader.connectionId));
    inflight.set(reader.connectionId, started);
    return started;
  }

  const all = (force: boolean) => Promise.all(options.readers.map((reader) => load(reader, force)));
  return { list: () => all(false), refresh: () => all(true) };
}
