import { join } from 'node:path';

import type { EventJournal } from '@atolis-hq/eventing';
import { acquireFileLock } from '@atolis-hq/eventing-filesystem';

import { PollService, type ProviderInstance } from '../integrations/index.js';

export const PollOutcome = {
  Polled: 'polled',
  LockContended: 'lock-contended',
} as const;

export interface PollCoordinatorOptions {
  readonly journal: EventJournal;
  readonly wakeRoot: string;
  /** Wall-clock bound for one poll run; the lock is released when it elapses. */
  readonly deadlineMs?: number;
  /** How long to wait for another process holding the poll lock before skipping the tick. */
  readonly lockWaitMs?: number;
}

export interface PollRunOptions {
  readonly bypassInterval?: boolean;
}

export interface PollRunResult {
  readonly outcome: (typeof PollOutcome)[keyof typeof PollOutcome];
  readonly appended: number;
}

export const DEFAULT_POLL_DEADLINE_MS = 5 * 60_000;

export const DEFAULT_POLL_LOCK_WAIT_MS = 5_000;

export type PollCoordinator = ReturnType<typeof createPollCoordinator>;

/**
 * Single-flight per adapter inside the process (intake and webhook polls join
 * one another); the file lock only guards against other processes. Every run
 * is bounded so a hung request cannot pin the lock for the life of the process.
 */
export function createPollCoordinator(options: PollCoordinatorOptions) {
  const deadlineMs = options.deadlineMs ?? DEFAULT_POLL_DEADLINE_MS;
  const lockWaitMs = options.lockWaitMs ?? DEFAULT_POLL_LOCK_WAIT_MS;
  const lifecycle = new AbortController();
  const requested = new Map<string, number>();
  const satisfied = new Map<string, number>();
  const inFlight = new Map<string, Promise<PollRunResult>>();
  // One service per provider instance so its stream ledger survives between polls.
  const services = new WeakMap<ProviderInstance, PollService>();
  const serviceFor = (provider: ProviderInstance): PollService => {
    let service = services.get(provider);
    if (service === undefined) {
      service = new PollService(options.journal, provider);
      services.set(provider, service);
    }
    return service;
  };

  const run = async (
    provider: ProviderInstance,
    signal: AbortSignal,
    pollOptions: PollRunOptions,
  ): Promise<{ result: PollRunResult; fresh: boolean }> => {
    signal.throwIfAborted();
    const lockPath = join(options.wakeRoot, '.wake', 'locks', `poll-${provider.adapter}.lock`);
    const lock = await acquireWithin(lockPath, lockWaitMs);
    if (!lock.acquired) {
      const error = new Error(`Poll lock is held by another process: ${lockPath}`);
      provider.recordPollFailure?.(error);
      console.warn(`Skipping ${provider.adapter} poll: ${error.message}`);
      return { result: { outcome: PollOutcome.LockContended, appended: 0 }, fresh: false };
    }
    try {
      signal.throwIfAborted();
      const result = await runWithDeadline(
        (boundedSignal) => serviceFor(provider).pollOnce(boundedSignal, pollOptions),
        signal,
        deadlineMs,
        provider.adapter,
      );
      return {
        result: { outcome: PollOutcome.Polled, appended: result.appended },
        fresh: result.fresh,
      };
    } catch (error) {
      provider.recordPollFailure?.(error);
      throw error;
    } finally {
      await lock.release();
    }
  };

  return {
    close(): void {
      lifecycle.abort();
      requested.clear();
      satisfied.clear();
    },
    /**
     * Joins the existing run using its original signal; a joining caller cannot
     * cancel it. Only immediate joins request a bounded follow-up.
     */
    poll(
      provider: ProviderInstance,
      signal: AbortSignal,
      pollOptions: PollRunOptions = {},
    ): Promise<PollRunResult> {
      const adapter = provider.adapter;
      if (pollOptions.bypassInterval && !signal.aborted && !lifecycle.signal.aborted)
        requested.set(adapter, (requested.get(adapter) ?? 0) + 1);
      const existing = inFlight.get(adapter);
      if (existing !== undefined) return existing;
      const ownedSignal = AbortSignal.any([signal, lifecycle.signal]);
      const generation = requested.get(adapter) ?? 0;
      const started = run(provider, ownedSignal, pollOptions);
      const result = started.then(
        (attempt) => {
          if (attempt.fresh) satisfied.set(adapter, generation);
          // Each episode has one follow-up budget. Later notifications retain
          // ordinary polling latency, intervals, cooldown and resident backoff.
          if (
            !attempt.fresh ||
            ownedSignal.aborted ||
            (requested.get(adapter) ?? 0) <= (satisfied.get(adapter) ?? 0)
          ) {
            inFlight.delete(adapter);
            return attempt.result;
          }
          const followGeneration = requested.get(adapter) ?? 0;
          const follow = run(provider, ownedSignal, { bypassInterval: true })
            .then((next) => {
              if (next.fresh) satisfied.set(adapter, followGeneration);
              return next.result;
            })
            .finally(() => {
              inFlight.delete(adapter);
            });
          inFlight.set(adapter, follow);
          void follow.catch((error) =>
            console.error(`Webhook polling ${adapter} follow-up failed`, error),
          );
          return attempt.result;
        },
        (error: unknown) => {
          inFlight.delete(adapter);
          throw error;
        },
      );
      inFlight.set(adapter, result);
      return result;
    },
  };
}

async function acquireWithin(path: string, waitMs: number) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const lock = await acquireFileLock(path, {
      staleAfterMs: 60_000,
      staleRequiresDeadProcess: true,
    });
    if (lock.acquired || Date.now() >= deadline) return lock;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function runWithDeadline<Value>(
  operation: (signal: AbortSignal) => Promise<Value>,
  outer: AbortSignal,
  deadlineMs: number,
  adapter: string,
): Promise<Value> {
  const controller = new AbortController();
  const abort = () => controller.abort(outer.reason);
  if (outer.aborted) abort();
  else outer.addEventListener('abort', abort, { once: true });
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`Polling ${adapter} exceeded its ${deadlineMs}ms deadline`);
      // Abort first so cooperative work stops, but reject regardless: release
      // of the lock must not depend on the hung operation honouring the signal.
      controller.abort(error);
      reject(error);
    }, deadlineMs);
  });
  try {
    return await Promise.race([operation(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
    outer.removeEventListener('abort', abort);
  }
}
