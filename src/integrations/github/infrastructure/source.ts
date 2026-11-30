import type { CheckpointStore, EventJournal } from '@atolis-hq/eventing';
import type { AdapterId } from '../../contracts/identifiers.js';
import type { ExternalEventSource } from '../../contracts/intake.js';
import { gitHubIssueQueryFilters } from '../application/intake-policy.js';
import type { GitHubConfig } from '../contracts/config.js';
import { GitHubEventType, type GitHubAdapterEventData } from '../contracts/events.js';
import {
  createGitHubAdapterHealthRegistry,
  type GitHubAdapterHealthRegistry,
} from './adapter-health-registry.js';
import {
  issueCommentEventsFor,
  reviewCommentEventsFor,
  reviewEventsFor,
} from './comment-source.js';
import { consecutivePullRequestObservations } from './consecutive-pr-observations.js';
import { issueObservation } from './issue-source.js';
import { pollCompletion } from './poll-completion.js';
import { createPollPublisher } from './poll-publisher.js';
import {
  completedProviderWatermark,
  hasProviderTimestamp,
  loadWatermark,
  overlapSince,
  reportPartialPollFailure,
  timestampsValid,
  watermarkCheckpoint,
} from './poll-watermark.js';
import { createPullRequestObservationCache } from './pr-observation-cache.js';
import { pullRequestEventsFor } from './pr-source.js';
import {
  createGitHubRequestCoordinator,
  type GitHubRequestCoordinator,
} from './request-coordinator.js';
import { limitGitHubSourceClient } from './source-client-limit.js';
import type { GitHubSourceClient, RepositoryPollContext } from './source-contracts.js';

export function createGitHubSource(
  config: GitHubConfig,
  client: GitHubSourceClient,
  adapter?: AdapterId,
  requests: GitHubRequestCoordinator = createGitHubRequestCoordinator({
    maxConcurrent: config.polling.maxConcurrent,
  }),
  state?: {
    readonly checkpoints?: CheckpointStore;
    readonly journal?: EventJournal;
    readonly now?: () => number;
    readonly health?: GitHubAdapterHealthRegistry;
  },
): Omit<ExternalEventSource, 'poll'> & {
  poll(
    ...args: Parameters<ExternalEventSource['poll']>
  ): Promise<readonly GitHubAdapterEventData[]>;
} {
  const health = state?.health ?? createGitHubAdapterHealthRegistry(config.repositories);
  // PR observations use the journal to deduplicate consecutive evidence durably.
  // This cache avoids returning unchanged issue observations within one process.
  const lastEventIds = new Map<string, string>();
  const observationCache = createPullRequestObservationCache(state?.journal, adapter);
  const pendingWatermarks = new Map<string, number>();
  let pendingSignal: AbortSignal | undefined;
  const now = state?.now ?? Date.now;
  // In-memory only: an extra real poll after a process restart is harmless,
  // the same tradeoff already made for lastEventIds above.
  let lastPolledAt: number | undefined;
  let readCompleted = false;
  return {
    pollReadCompleted: () => readCompleted,
    async poll(signal, options) {
      readCompleted = false;
      // Uncommitted cursors belong only to the attempt that produced them.
      pendingWatermarks.clear();
      pendingSignal = undefined;
      const currentTime = now();
      if (
        options?.bypassInterval !== true &&
        lastPolledAt !== undefined &&
        currentTime - lastPolledAt < config.polling.intervalMs
      ) {
        return [];
      }
      lastPolledAt = currentTime;
      const publisher = createPollPublisher(options?.publish, observationCache, signal);
      const perRepository = await Promise.all(
        config.repositories.map(async ({ owner, repo }) =>
          pollRepository({
            client: limitGitHubSourceClient(client, requests),
            config,
            adapter,
            signal,
            owner,
            repo,
            watermark: await loadWatermark(state?.checkpoints, adapter, owner, repo),
            health,
            publish: publisher.publish,
          }),
        ),
      );
      const drafts = await consecutivePullRequestObservations(
        publisher.publish === undefined ? perRepository.flatMap((result) => result.drafts) : [],
        observationCache,
      );
      // Journal reads can outlive the deadline too; never publish leaked cursors.
      signal.throwIfAborted();
      readCompleted = perRepository.every((result) => result.complete);
      pendingSignal = signal;
      for (const result of perRepository)
        if (publisher.acknowledged() && result.watermark !== undefined)
          pendingWatermarks.set(result.repository, result.watermark);
      return drafts.filter((draft) =>
        keepObservation(draft, lastEventIds, state?.journal !== undefined),
      );
    },
    async markPollPersisted() {
      if (state?.checkpoints === undefined || pendingSignal?.aborted === true) return;
      // Detach before awaiting saves: a deadline may let the next attempt start.
      const committed = [...pendingWatermarks];
      pendingWatermarks.clear();
      for (const [repository, watermark] of committed)
        await state.checkpoints.save(watermarkCheckpoint(adapter, repository), watermark);
    },
  };
}

async function pollRepository(input: {
  readonly client: GitHubSourceClient;
  readonly config: GitHubConfig;
  readonly adapter: AdapterId | undefined;
  readonly signal: Parameters<ExternalEventSource['poll']>[0];
  readonly owner: string;
  readonly repo: string;
  readonly watermark: number;
  readonly health: GitHubAdapterHealthRegistry;
  readonly publish: ((drafts: readonly GitHubAdapterEventData[]) => Promise<boolean>) | undefined;
}) {
  const { client, config, adapter, signal, owner, repo, health } = input;
  const context = createRepositoryPollContext(client, config, adapter, owner, repo);
  const since = overlapSince(input.watermark, config.polling.lookbackMs);
  let issuesAcknowledged = true;
  const [issuesResult, pullRequestsResult] = await fetchRepositoryItems({
    client,
    config,
    owner,
    repo,
    since,
    publishIssues:
      input.publish === undefined
        ? undefined
        : async (issues) => {
            issuesAcknowledged = await input.publish!(issueDrafts(issues, context));
          },
  });
  reportRepositoryReadResults(context, issuesResult, pullRequestsResult);
  const returnedIssues = isFulfilled(issuesResult) ? issuesResult.value : [];
  const issues = returnedIssues.filter(hasProviderTimestamp);
  const returnedPullRequestPayloads = isFulfilled(pullRequestsResult)
    ? pullRequestsResult.value
    : [];
  // Mergeability and checks can change without updating the PR timestamp.
  const pullRequestPayloads = returnedPullRequestPayloads.filter(hasProviderTimestamp);
  const [pullRequests, reviews, reviewComments, issueComments] = await Promise.all([
    pullRequestEventsFor(
      {
        client: { ...client, listPullRequests: async () => pullRequestPayloads },
        repository: context.repository,
        maxResults: config.polling.maxPerRepo,
        ...(adapter === undefined ? {} : { adapter }),
      },
      signal,
    ),
    reviewEventsFor(context, pullRequestPayloads),
    reviewCommentEventsFor(context, pullRequestPayloads),
    issueCommentEventsFor(context, [...issues, ...pullRequestPayloads], since),
  ]);
  signal.throwIfAborted();
  const completion = pollCompletion(issuesResult, pullRequestsResult, config.polling.maxPerRepo, {
    pullRequests,
    reviews,
    reviewComments,
    issueComments,
  });
  health.recordPoll(context.repository, completion);
  const result = {
    complete: Object.values(completion).every((query) => query.complete),
    repository: context.repository,
    watermark: completedProviderWatermark({
      previous: input.watermark,
      maximumResults: config.polling.maxPerRepo,
      issues: returnedIssues,
      pullRequests: returnedPullRequestPayloads,
      topLevelSucceeded: isFulfilled(issuesResult) && isFulfilled(pullRequestsResult),
      topLevelTimestampsValid: timestampsValid(returnedIssues, returnedPullRequestPayloads),
      nestedBatches: [pullRequests, reviews, reviewComments, issueComments],
    }),
    drafts: [
      ...issueDrafts(input.publish === undefined ? issues : [], context),
      ...pullRequests.drafts,
      ...reviews.drafts,
      ...reviewComments.drafts,
      ...issueComments.drafts,
    ],
  };
  // Dependent comments must not overtake an issue batch that failed persistence.
  if (input.publish !== undefined && issuesAcknowledged) await input.publish(result.drafts);
  return result;
}

function createRepositoryPollContext(
  client: GitHubSourceClient,
  config: GitHubConfig,
  adapter: AdapterId | undefined,
  owner: string,
  repo: string,
): RepositoryPollContext {
  return { client, config, adapter, owner, repo, repository: `${owner}/${repo}` };
}

function fetchRepositoryItems(input: {
  readonly client: GitHubSourceClient;
  readonly config: GitHubConfig;
  readonly owner: string;
  readonly repo: string;
  readonly since: string | undefined;
  readonly publishIssues:
    ((issues: Awaited<ReturnType<GitHubSourceClient['listIssues']>>) => Promise<void>) | undefined;
}) {
  const { client, config, owner, repo, since } = input;
  return Promise.allSettled([
    client
      .listIssues(
        owner,
        repo,
        config.polling.maxPerRepo,
        since,
        gitHubIssueQueryFilters(config.intake),
      )
      .then(async (issues) => {
        await input.publishIssues?.(issues);
        return issues;
      }),
    client.listPullRequests(owner, repo, config.polling.maxPerRepo),
  ]);
}

function reportRepositoryReadResults(
  context: RepositoryPollContext,
  issuesResult: PromiseSettledResult<Awaited<ReturnType<GitHubSourceClient['listIssues']>>>,
  pullRequestsResult: PromiseSettledResult<
    Awaited<ReturnType<GitHubSourceClient['listPullRequests']>>
  >,
): void {
  reportRepositoryReadResult(context.repository, 'issues', issuesResult);
  reportRepositoryReadResult(context.repository, 'pull requests', pullRequestsResult);
}

function reportRepositoryReadResult(
  repository: string,
  read: string,
  result: PromiseSettledResult<unknown>,
): void {
  if (isFulfilled(result)) {
    return;
  }
  reportPartialPollFailure(repository, read, result.reason);
}

function isFulfilled<Value>(
  result: PromiseSettledResult<Value>,
): result is PromiseFulfilledResult<Value> {
  return 'value' in result;
}

function keepObservation(
  draft: GitHubAdapterEventData,
  lastEventIds: Map<string, string>,
  hasJournal: boolean,
): boolean {
  if (draft.eventType !== GitHubEventType.WorkObserved) return true;
  if (draft.payload.kind === 'pull-request' && hasJournal) return true;
  const prior = lastEventIds.get(draft.payload.externalKey);
  lastEventIds.set(draft.payload.externalKey, draft.eventId);
  return prior !== draft.eventId;
}

function issueDrafts(
  issues: Awaited<ReturnType<GitHubSourceClient['listIssues']>>,
  context: RepositoryPollContext,
) {
  return issues
    .filter(hasProviderTimestamp)
    .filter((issue) => issue.pull_request === undefined)
    .map((issue) =>
      issueObservation({
        repository: context.repository,
        issue,
        ...(context.adapter === undefined ? {} : { adapter: context.adapter }),
      }),
    );
}
