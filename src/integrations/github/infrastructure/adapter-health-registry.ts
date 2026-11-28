import { createAdapterHealthTracker } from '../../application/adapter-health-tracker.js';
import type { AdapterHealthCheck } from '../../contracts/provider.js';
import {
  pollFailure,
  pollFailureError,
  type GitHubPollQuery,
  type PollQueryResult,
  type PollQueryResults,
} from './poll-health.js';

export type GitHubHealthChannel = 'poll' | 'deliver' | 'webhook' | GitHubPollQuery;

export interface GitHubAdapterHealthRegistry {
  recordSuccess(repository: string, channel: GitHubHealthChannel): void;
  recordFailure(repository: string, channel: GitHubHealthChannel, error: unknown): void;
  recordPoll(repository: string, queries: PollQueryResults): void;
  snapshotAll(): readonly AdapterHealthCheck[];
}

interface Entry {
  readonly scope: string;
  readonly channel: GitHubHealthChannel;
  readonly tracker: ReturnType<typeof createAdapterHealthTracker>;
  readonly recent: boolean[];
  lastCompleteAt?: number;
  failureDetail?: string | undefined;
}

export function createGitHubAdapterHealthRegistry(
  repositories: readonly { readonly owner: string; readonly repo: string }[],
  now: () => number = Date.now,
): GitHubAdapterHealthRegistry {
  const entries = new Map<string, Entry>();
  const entryFor = (scope: string, channel: GitHubHealthChannel): Entry => {
    const key = `${scope}\u0000${channel}`;
    let entry = entries.get(key);
    if (entry === undefined) {
      entry = {
        scope,
        channel,
        recent: [],
        tracker: createAdapterHealthTracker({
          now,
          ...(channel === 'webhook' ? { degradeAfterConsecutiveFailures: 1 } : {}),
        }),
      };
      entries.set(key, entry);
    }
    return entry;
  };
  for (const { owner, repo } of repositories) {
    const scope = `${owner}/${repo}`;
    entryFor(scope, 'poll');
    entryFor(scope, 'deliver');
    entryFor(scope, 'webhook');
  }
  return {
    recordSuccess(repository, channel) {
      entryFor(repository, channel).tracker.recordSuccess();
    },
    recordFailure(repository, channel, error) {
      const entry = entryFor(repository, channel);
      if (channel === 'poll')
        recordResult(entry, { complete: false, failures: [pollFailure(error)] }, now());
      else entry.tracker.recordFailure(error);
    },
    recordPoll(repository, queries) {
      const results = Object.values(queries);
      const at = now();
      recordResult(
        entryFor(repository, 'poll'),
        {
          complete: results.every((result) => result.complete),
          failures: results.flatMap((result) => result.failures ?? []),
        },
        at,
      );
      for (const channel of Object.keys(queries) as GitHubPollQuery[])
        recordResult(entryFor(repository, channel), queries[channel]!, at);
    },
    snapshotAll() {
      return [...entries.values()].map(snapshotEntry);
    },
  };
}

function recordResult(entry: Entry, result: PollQueryResult, at: number): void {
  entry.recent.push(result.complete);
  if (entry.recent.length > 20) entry.recent.shift();
  if (result.complete) {
    entry.lastCompleteAt = at;
    entry.failureDetail = undefined;
    entry.tracker.recordSuccess();
  } else {
    const error = pollFailureError(result.failures ?? []);
    entry.failureDetail = error.message;
    entry.tracker.recordFailure(error);
  }
}

function snapshotEntry(entry: Entry): AdapterHealthCheck {
  const snapshot = entry.tracker.snapshot();
  const { scope, channel, recent, lastCompleteAt } = entry;
  if (recent.length === 0) return { scope, channel, ...snapshot };
  const completion = `complete polls ${recent.filter(Boolean).length}/${recent.length}; last complete poll: ${lastCompleteAt === undefined ? 'never' : new Date(lastCompleteAt).toISOString()}`;
  const failure = snapshot.detail ?? entry.failureDetail;
  return {
    scope,
    channel,
    ...snapshot,
    detail: completion + (failure === undefined ? '' : `; ${failure}`),
  };
}
