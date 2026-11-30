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
          }),
        ),
      );
      const drafts = await consecutivePullRequestObservations(
        perRepository.flatMap((result) => result.drafts),
        observationCache,
      );
      // Journal reads can outlive the deadline too; never publish leaked cursors.
      signal.throwIfAborted();
      readCompleted = perRepository.every((result) => result.complete);
      pendingSignal = signal;
      for (const result of perRepository)
        if (result.watermark !== undefined)
          pendingWatermarks.set(result.repository, result.watermark);
      return drafts.filter((draft) =>
        keepObservation(draft, lastEventIds, state?.journal !== undefined),
      );
    },
    async markPollPersisted() {
      if (state?.checkpoints === undefined || pendingSignal?.aborted === true) return;
      const checkpoints = state.checkpoints;
      // Detach before awaiting saves: a deadline may let the next attempt start.
      const committed = [...pendingWatermarks];
      pendingWatermarks.clear();
      for (const [repository, watermark] of committed)
        await checkpoints.save(watermarkCheckpoint(adapter, repository), watermark);
    },
  };
}

function limitGitHubSourceClient(
  client: GitHubSourceClient,
  requests: GitHubRequestCoordinator,
): GitHubSourceClient {
  return {
    ...client,
    listIssues: (owner, repo, maxResults, since, filters) =>
      requests.run(() => client.listIssues(owner, repo, maxResults, since, filters)),
    listPullRequests: (owner, repo, maxResults) =>
      requests.run(() => client.listPullRequests(owner, repo, maxResults)),
    listCheckRunsForRef: (owner, repo, ref, maxResults) =>
      requests.run(() => client.listCheckRunsForRef(owner, repo, ref, maxResults)),
    getCombinedStatusForRef: (owner, repo, ref, maxResults) =>
      requests.run(() => client.getCombinedStatusForRef(owner, repo, ref, maxResults)),
    listPullRequestFiles: (owner, repo, pullNumber, maxResults) =>
      requests.run(() => client.listPullRequestFiles(owner, repo, pullNumber, maxResults)),
    listIssueComments: (owner, repo, issueNumber, pageSize, since, maxResults) =>
      requests.run(() =>
        client.listIssueComments(owner, repo, issueNumber, pageSize, since, maxResults),
      ),
    listReviews: (owner, repo, pullNumber, pageSize, maxResults) =>
      requests.run(() => client.listReviews(owner, repo, pullNumber, pageSize, maxResults)),
    ...(client.listReviewComments === undefined
      ? {}
      : {
          listReviewComments: (
            owner: string,
            repo: string,
            pullNumber: number,
            pageSize: number,
            maxResults?: number,
          ) =>
            requests.run(() =>
              client.listReviewComments!(owner, repo, pullNumber, pageSize, maxResults),
            ),
        }),
    ...(client.collaboratorPermission === undefined
      ? {}
      : {
          collaboratorPermission: (owner: string, repo: string, login: string) =>
            requests.run(() => client.collaboratorPermission!(owner, repo, login)),
        }),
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
}) {
  const { client, config, adapter, signal, owner, repo, health } = input;
  const context = createRepositoryPollContext(client, config, adapter, owner, repo);
  const since = overlapSince(input.watermark, config.polling.lookbackMs);
  const [issuesResult, pullRequestsResult] = await fetchRepositoryItems({
    client,
    config,
    owner,
    repo,
    since,
  });
  reportRepositoryReadResults(context, issuesResult, pullRequestsResult);
  const returnedIssues = isFulfilled(issuesResult) ? issuesResult.value : [];
  const issues = returnedIssues.filter(hasProviderTimestamp);
  const returnedPullRequestPayloads = isFulfilled(pullRequestsResult)
    ? pullRequestsResult.value
    : [];
  const topLevelTimestampsValid = timestampsValid(returnedIssues, returnedPullRequestPayloads);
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
  return {
    complete: Object.values(completion).every((query) => query.complete),
    repository: context.repository,
    watermark: completedProviderWatermark({
      previous: input.watermark,
      maximumResults: config.polling.maxPerRepo,
      issues: returnedIssues,
      pullRequests: returnedPullRequestPayloads,
      topLevelSucceeded: isFulfilled(issuesResult) && isFulfilled(pullRequestsResult),
      topLevelTimestampsValid,
      nestedBatches: [pullRequests, reviews, reviewComments, issueComments],
    }),
    drafts: [
      ...issues
        .filter((issue) => issue.pull_request === undefined)
        .map((issue) =>
          issueObservation({
            repository: context.repository,
            issue,
            ...(adapter === undefined ? {} : { adapter }),
          }),
        ),
      ...pullRequests.drafts,
      ...reviews.drafts,
      ...reviewComments.drafts,
      ...issueComments.drafts,
    ],
  };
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
}) {
  const { client, config, owner, repo, since } = input;
  return Promise.allSettled([
    client.listIssues(
      owner,
      repo,
      config.polling.maxPerRepo,
      since,
      gitHubIssueQueryFilters(config.intake),
    ),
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
