import type { ExternalEventSource } from '../../contracts/intake.js';
import type { GitHubAdapterEventData } from '../contracts/events.js';
import { consecutivePullRequestObservations } from './consecutive-pr-observations.js';
import type { PullRequestObservationCache } from './pr-observation-cache.js';

/** One bounded batch per repository lane; producers await durable acknowledgement. */
export function createPollPublisher(
  publish: NonNullable<Parameters<ExternalEventSource['poll']>[1]>['publish'],
  cache: PullRequestObservationCache | undefined,
  signal: AbortSignal,
) {
  let acknowledged = true;
  let publications = Promise.resolve(true);
  return {
    acknowledged: () => acknowledged,
    publish:
      publish === undefined
        ? undefined
        : (drafts: readonly GitHubAdapterEventData[]) => {
            publications = publications.then(async () => {
              signal.throwIfAborted();
              const observations = await consecutivePullRequestObservations(drafts, cache);
              signal.throwIfAborted();
              // Durable deduplication makes failed issue writes retryable.
              const persisted = await publish(observations);
              if (!persisted) acknowledged = false;
              return persisted;
            });
            return publications;
          },
  };
}
