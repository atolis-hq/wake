import { FileCheckpointStore } from '@atolis-hq/eventing-filesystem';
import { InMemoryEventJournal } from '@atolis-hq/eventing/memory';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  ProviderPermission,
  ReviewerAuthorizationSource,
} from '../../../../src/activities/index.js';
import { PollService } from '../../../../src/integrations/application/poll-service.js';
import type { ProviderInstance } from '../../../../src/integrations/contracts/provider.js';
import { gitHubConfigSchema } from '../../../../src/integrations/github/contracts/config.js';
import { GitHubEventType } from '../../../../src/integrations/github/contracts/events.js';
import type { GitHubIssueQueryFilters } from '../../../../src/integrations/github/contracts/issue-query.js';
import type {
  GitHubIssueCommentPayload,
  GitHubIssuePayload,
  GitHubReviewPayload,
} from '../../../../src/integrations/github/contracts/payloads.js';
import { GitHubAdapter } from '../../../../src/integrations/github/contracts/vocabulary.js';
import { createGitHubAdapterHealthRegistry } from '../../../../src/integrations/github/infrastructure/adapter-health-registry.js';
import { GitHubPollQuery } from '../../../../src/integrations/github/infrastructure/poll-health.js';
import {
  providerWatermark,
  watermarkCheckpoint,
} from '../../../../src/integrations/github/infrastructure/poll-watermark.js';
import { createGitHubSource } from '../../../../src/integrations/github/infrastructure/source.js';

it('defaults the provider-wide request concurrency limit to four', () => {
  const config = gitHubConfigSchema.parse({
    enabled: true,
    token: 'token',
    repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
  });

  expect(config.polling.maxConcurrent).toBe(4);
});

it('passes only lossless intake facets to the issue query', async () => {
  let filters: GitHubIssueQueryFilters | undefined;
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
      intake: [
        { where: { requiredAssignees: ['wake-bot'], labels: ['wake'] } },
        { where: { requiredAssignees: ['wake-bot'], labels: ['other'] } },
      ],
    }),
    fakeClient({
      issues: [],
      issueComments: {},
      onListIssues: (_since, queryFilters) => {
        filters = queryFilters;
      },
    }),
  );

  await source.poll(new AbortController().signal);

  expect(filters).toEqual({ assignee: 'wake-bot' });
});

it('bounds every nested GitHub read to the repository poll limit while retaining latest evidence', async () => {
  const nestedLimits: Array<number | undefined> = [];
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
      polling: { maxPerRepo: 2, commentPageSize: 2 },
    }),
    {
      ...fakeClient({
        issues: [{ ...issue(6, 'A PR'), pull_request: {} }],
        issueComments: { 6: [comment(10, 'latest issue feedback')] },
        reviews: { 6: [review(11, 'APPROVED', 'latest review feedback')] },
        reviewComments: { 6: [comment(12, 'latest inline feedback')] },
      }),
      async listIssueComments(_owner, _repo, issueNumber, _pageSize, _since, maxResults) {
        nestedLimits.push(maxResults);
        return [comment(issueNumber * 100, 'latest issue feedback')];
      },
      async listReviews(_owner, _repo, pullNumber, _pageSize, maxResults) {
        nestedLimits.push(maxResults);
        return [review(pullNumber * 100, 'APPROVED', 'latest review feedback')];
      },
      async listReviewComments(_owner, _repo, pullNumber, _pageSize, maxResults) {
        nestedLimits.push(maxResults);
        return [comment(pullNumber * 100, 'latest inline feedback')];
      },
      async listCheckRunsForRef(_owner, _repo, _ref, maxResults) {
        nestedLimits.push(maxResults);
        return [];
      },
      async getCombinedStatusForRef(_owner, _repo, _ref, maxResults) {
        nestedLimits.push(maxResults);
        return [];
      },
      async listPullRequestFiles(_owner, _repo, _pullNumber, maxResults) {
        nestedLimits.push(maxResults);
        return [];
      },
    },
  );

  const drafts = await source.poll(new AbortController().signal);

  expect(nestedLimits).toEqual([2, 2, 2, 2, 2, 2, 2]);
  expect(drafts).toContainEqual(
    expect.objectContaining({
      eventType: GitHubEventType.CommentObserved,
      payload: expect.objectContaining({ body: 'latest review feedback' }),
    }),
  );
});

it('sends source polling and enrichment calls through the provider request coordinator', async () => {
  let requests = 0;
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
    }),
    fakeClient({
      issues: [{ ...issue(6, 'A PR'), pull_request: {} }],
      issueComments: {},
    }),
    undefined,
    {
      run: async (operation) => {
        requests += 1;
        return operation();
      },
    },
  );

  await source.poll(new AbortController().signal);

  expect(requests).toBeGreaterThanOrEqual(7);
});

it('polls comments for pull requests, not only pure issues', async () => {
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
    }),
    fakeClient({
      issues: [issue(5, 'A plain issue'), { ...issue(6, 'A PR'), pull_request: {} }],
      issueComments: {
        5: [comment(1, 'issue comment')],
        6: [comment(2, 'pr comment')],
      },
      reviewComments: {
        6: [
          {
            ...comment(3, 'inline review comment'),
            path: 'src/example.ts',
            line: 42,
            side: 'RIGHT',
          },
        ],
      },
    }),
  );

  const drafts = await source.poll(new AbortController().signal);
  const commentBodies = drafts
    .filter((draft) => draft.eventType === GitHubEventType.CommentObserved)
    .map((draft) => (draft.payload as { readonly body: string }).body);

  expect(commentBodies).toContain('issue comment');
  expect(commentBodies).toContain('pr comment');
  expect(commentBodies).toContain('inline review comment');
  const inlineReview = drafts.find(
    (draft) =>
      draft.eventType === GitHubEventType.CommentObserved &&
      (draft.payload as { readonly body: string }).body === 'inline review comment',
  ) as { readonly payload: unknown } | undefined;
  expect(inlineReview?.payload).toMatchObject({
    location: { path: 'src/example.ts', line: 42, side: 'RIGHT' },
  });
  expect(
    drafts.find(
      (draft) =>
        draft.eventType === GitHubEventType.CommentObserved &&
        (draft.payload as { readonly body: string }).body === 'issue comment',
    )?.payload,
  ).not.toHaveProperty('location');
});

it('emits a submitted COMMENTED review body as formal feedback', async () => {
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
    }),
    fakeClient({
      issues: [{ ...issue(6, 'A PR'), pull_request: {} }],
      issueComments: {},
      reviews: {
        6: [review(4, 'COMMENTED', 'general review feedback')],
      },
    }),
  );

  const drafts = await source.poll(new AbortController().signal);

  expect(drafts).toContainEqual(
    expect.objectContaining({
      eventType: GitHubEventType.CommentObserved,
      payload: expect.objectContaining({
        reviewKind: 'formal',
        body: 'general review feedback',
      }),
    }),
  );
});

it('keeps an approved review body separate from its acceptance command', async () => {
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
    }),
    fakeClient({
      issues: [{ ...issue(6, 'A PR'), pull_request: {} }],
      issueComments: {},
      reviews: {
        6: [review(4, 'APPROVED', 'general approval feedback')],
      },
    }),
  );

  const bodies = (await source.poll(new AbortController().signal))
    .filter((draft) => draft.eventType === GitHubEventType.CommentObserved)
    .map((draft) => (draft.payload as { readonly body: string }).body);

  expect(bodies).toEqual(['general approval feedback', '/accepted']);
});

it.each([
  '/approved',
  '/accepted looks good',
  '/changes please revise',
  '/retry please retry',
  '/restart in a new session',
  '/extend one more review',
  '/codereview focused on error handling',
])('attaches collaborator permission evidence to slash command %s', async (body) => {
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
    }),
    fakeClient({
      issues: [issue(5, 'A plain issue')],
      issueComments: { 5: [comment(1, body)] },
      collaboratorPermission: ProviderPermission.Write,
    }),
  );

  const drafts = await source.poll(new AbortController().signal);

  expect(drafts).toContainEqual(
    expect.objectContaining({
      eventType: GitHubEventType.CommentObserved,
      payload: expect.objectContaining({
        body,
        authorization: {
          source: ReviewerAuthorizationSource.ProviderPermission,
          permission: ProviderPermission.Write,
        },
      }),
    }),
  );
});

it('keeps issue observations when pull-request review enrichment fails', async () => {
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
    }),
    fakeClient({
      issues: [issue(5, 'A plain issue'), { ...issue(6, 'A PR'), pull_request: {} }],
      issueComments: {},
      reviewError: new Error('review endpoint unavailable'),
    }),
  );

  const drafts = await source.poll(new AbortController().signal);

  expect(drafts).toContainEqual(
    expect.objectContaining({
      eventType: GitHubEventType.WorkObserved,
      payload: expect.objectContaining({ externalKey: 'atolis-hq/wake-test#5' }),
    }),
  );
});

it('keeps issue comment intake available when the pull-request query fails and preserves its watermark', async () => {
  const saved: Array<readonly [string, number]> = [];
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
      polling: { lookbackMs: 30_000 },
    }),
    fakeClient({
      issues: [issue(630, 'operator resolution')],
      issueComments: { 630: [comment(5309237436, 'CLI + API only')] },
      pullRequestError: new Error('GitHub 500'),
    }),
    undefined,
    undefined,
    {
      checkpoints: {
        async load() {
          return Date.parse('2026-08-16T19:22:00.000Z');
        },
        async save(consumer, position) {
          saved.push([consumer, position]);
        },
        async reset() {},
      },
      now: () => Date.parse('2026-08-16T19:23:00.000Z'),
    },
  );

  const drafts = await source.poll(new AbortController().signal);
  await source.markPollPersisted?.();

  expect(drafts).toContainEqual(
    expect.objectContaining({
      eventType: GitHubEventType.CommentObserved,
      payload: expect.objectContaining({ body: 'CLI + API only' }),
    }),
  );
  expect(saved).toEqual([]);
});

it('uses an overlapping durable watermark only after a complete poll has persisted', async () => {
  const saved: Array<readonly [string, number]> = [];
  const queriedSince: Array<string | undefined> = [];
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
      polling: { lookbackMs: 30_000 },
    }),
    fakeClient({
      issues: [issue(5, 'A plain issue')],
      issueComments: {},
      onListIssues: (since) => queriedSince.push(since),
    }),
    undefined,
    undefined,
    {
      checkpoints: {
        async load() {
          return 0;
        },
        async save(consumer, position) {
          saved.push([consumer, position]);
        },
        async reset() {},
      },
      now: () => Date.parse('2026-08-16T19:23:00.000Z'),
    },
  );

  await source.poll(new AbortController().signal);
  expect(queriedSince).toEqual([undefined]);
  expect(saved).toEqual([]);
  await source.markPollPersisted?.();

  expect(saved).toEqual([
    ['source:github:github:atolis-hq%2Fwake-test', Date.parse('2026-08-08T00:00:00Z')],
  ]);
});

it('advances a complete repository watermark to the latest top-level provider timestamp', async () => {
  const saved: Array<readonly [string, number]> = [];
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
    }),
    {
      ...fakeClient({
        issues: [{ ...issue(5, 'issue'), updated_at: '2026-08-16T19:23:00.000Z' }],
        issueComments: {},
      }),
      async listPullRequests() {
        return [{ ...issue(6, 'pull request'), updated_at: '2026-08-16T19:24:00.000Z' }];
      },
    },
    undefined,
    undefined,
    {
      checkpoints: {
        async load() {
          return Date.parse('2026-08-16T19:22:00.000Z');
        },
        async save(consumer, position) {
          saved.push([consumer, position]);
        },
        async reset() {},
      },
      now: () => Date.parse('2026-08-16T20:00:00.000Z'),
    },
  );

  await source.poll(new AbortController().signal);
  await source.markPollPersisted?.();

  expect(saved).toEqual([
    ['source:github:github:atolis-hq%2Fwake-test', Date.parse('2026-08-16T19:24:00.000Z')],
  ]);
});

it('uses a provider-time watermark and the five-minute minimum overlap', async () => {
  const saved: Array<readonly [string, number]> = [];
  const queriedSince: Array<string | undefined> = [];
  const queryStartedAt = Date.parse('2026-08-17T04:25:00.000Z');
  const completedAt = Date.parse('2026-08-17T04:27:00.000Z');
  const commentCreatedAt = '2026-08-17T04:26:00.000Z';
  let poll = 0;
  let sourceQueryCompleted = false;
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
      polling: { lookbackMs: 30_000 },
    }),
    {
      ...fakeClient({ issues: [issue(630, 'operator resolution')], issueComments: {} }),
      async listIssues(_owner, _repo, _maxResults, since) {
        queriedSince.push(since);
        return [{ ...issue(630, 'operator resolution'), updated_at: '2026-08-17T04:25:00.000Z' }];
      },
      async listIssueComments(_owner, _repo, _issueNumber, _pageSize, since) {
        sourceQueryCompleted = true;
        return poll === 0 || (since !== undefined && since > commentCreatedAt)
          ? []
          : [
              {
                ...comment(5311787433, '/retry'),
                created_at: commentCreatedAt,
                updated_at: commentCreatedAt,
              },
            ];
      },
    },
    undefined,
    undefined,
    {
      checkpoints: {
        async load() {
          return poll === 0 ? Date.parse('2026-08-17T04:24:00.000Z') : saved[0]![1];
        },
        async save(consumer, position) {
          saved.push([consumer, position]);
        },
        async reset() {},
      },
      // Offset by `poll` so the second poll's entry read lands past intervalMs.
      now: () => (sourceQueryCompleted ? completedAt : queryStartedAt + poll * 60_000),
    },
  );

  await source.poll(new AbortController().signal);
  await source.markPollPersisted?.();
  poll += 1;
  sourceQueryCompleted = false;
  const secondPoll = await source.poll(new AbortController().signal);

  expect(saved).toEqual([
    ['source:github:github:atolis-hq%2Fwake-test', Date.parse('2026-08-17T04:25:00.000Z')],
  ]);
  expect(queriedSince).toEqual(['2026-08-17T04:19:00.000Z', '2026-08-17T04:20:00.000Z']);
  expect(secondPoll).toContainEqual(
    expect.objectContaining({
      eventType: GitHubEventType.CommentObserved,
      payload: expect.objectContaining({ body: '/retry' }),
    }),
  );
});

it('persists repository watermarks through the filesystem checkpoint store', async () => {
  const checkpoints = new FileCheckpointStore(await mkdtemp(join(tmpdir(), 'wake-checkpoints-')));
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
    }),
    fakeClient({ issues: [issue(5, 'A plain issue')], issueComments: {} }),
    undefined,
    undefined,
    { checkpoints, now: () => Date.parse('2026-08-16T19:23:00.000Z') },
  );

  await source.poll(new AbortController().signal);
  await source.markPollPersisted?.();

  const checkpoint = watermarkCheckpoint(undefined, 'atolis-hq/wake-test');
  expect(checkpoint).not.toContain('/');
  expect(await checkpoints.load(checkpoint)).toBe(Date.parse('2026-08-08T00:00:00Z'));
});

it('retains the existing watermark for empty, older, and capped top-level results', async () => {
  const saved: Array<readonly [string, number]> = [];
  let response: readonly GitHubIssuePayload[] = [];
  const previous = Date.parse('2026-08-16T19:22:00.000Z');
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
      polling: { maxPerRepo: 2, intervalMs: 1 },
    }),
    {
      ...fakeClient({ issues: [], issueComments: {} }),
      async listIssues() {
        return response;
      },
    },
    undefined,
    undefined,
    {
      checkpoints: {
        async load() {
          return previous;
        },
        async save(consumer, position) {
          saved.push([consumer, position]);
        },
        async reset() {},
      },
      now: (() => {
        let current = 0;
        return () => ++current;
      })(),
    },
  );

  for (const values of [
    [],
    [{ ...issue(1, 'invalid'), updated_at: 'not-a-date' }],
    [{ ...issue(1, 'older'), updated_at: '2026-08-16T19:21:00.000Z' }],
    [issue(1, 'capped'), issue(2, 'capped')],
  ] as const) {
    response = values;
    await source.poll(new AbortController().signal);
    await source.markPollPersisted?.();
  }

  expect(saved).toEqual([]);
});

it('preserves the watermark when a mixed top-level result has an invalid timestamp', async () => {
  const saved: Array<readonly [string, number]> = [];
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
    }),
    fakeClient({
      issues: [
        { ...issue(1, 'valid'), updated_at: '2026-08-16T19:23:00.000Z' },
        { ...issue(2, 'invalid'), updated_at: 'not-a-date' },
      ],
      issueComments: {},
    }),
    undefined,
    undefined,
    {
      checkpoints: {
        async load() {
          return Date.parse('2026-08-16T19:22:00.000Z');
        },
        async save(consumer, position) {
          saved.push([consumer, position]);
        },
        async reset() {},
      },
    },
  );

  const drafts = await source.poll(new AbortController().signal);
  await source.markPollPersisted?.();

  expect(drafts).toContainEqual(
    expect.objectContaining({
      eventType: GitHubEventType.WorkObserved,
      payload: expect.objectContaining({ externalKey: 'atolis-hq/wake-test#1' }),
    }),
  );
  expect(saved).toEqual([]);
});

it('preserves the watermark when a nested comment read reaches its result cap', async () => {
  const health = createGitHubAdapterHealthRegistry([{ owner: 'atolis-hq', repo: 'wake-test' }]);
  const saved: Array<readonly [string, number]> = [];
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
      polling: { maxPerRepo: 2 },
    }),
    {
      ...fakeClient({
        issues: [{ ...issue(5, 'issue'), updated_at: '2026-08-16T19:23:00.000Z' }],
        issueComments: { 5: [comment(1, 'first'), comment(2, 'second')] },
      }),
      async listPullRequests() {
        return [];
      },
    },
    undefined,
    undefined,
    {
      health,
      checkpoints: {
        async load() {
          return Date.parse('2026-08-16T19:22:00.000Z');
        },
        async save(consumer, position) {
          saved.push([consumer, position]);
        },
        async reset() {},
      },
    },
  );

  await source.poll(new AbortController().signal);
  await source.markPollPersisted?.();

  expect(saved).toEqual([]);
  expect(health.snapshotAll().find((check) => check.channel === 'poll')).toMatchObject({
    successCount: 0,
    failureCount: 1,
  });
  expect(
    health.snapshotAll().find((check) => check.channel === GitHubPollQuery.IssueComments)?.detail,
  ).toContain('0/1');
  expect(
    health.snapshotAll().find((check) => check.channel === GitHubPollQuery.Issues)?.detail,
  ).toContain('1/1');
});

it('preserves the watermark when pull-request check evidence reaches its result cap', async () => {
  const saved: Array<readonly [string, number]> = [];
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
      polling: { maxPerRepo: 2 },
    }),
    {
      ...fakeClient({
        issues: [
          {
            ...issue(6, 'pull request'),
            pull_request: {},
            updated_at: '2026-08-16T19:23:00.000Z',
          },
        ],
        issueComments: {},
      }),
      async listCheckRunsForRef() {
        return [{}, {}];
      },
    },
    undefined,
    undefined,
    {
      checkpoints: {
        async load() {
          return Date.parse('2026-08-16T19:22:00.000Z');
        },
        async save(consumer, position) {
          saved.push([consumer, position]);
        },
        async reset() {},
      },
    },
  );

  await source.poll(new AbortController().signal);
  await source.markPollPersisted?.();

  expect(saved).toEqual([]);
});

it('ignores invalid provider timestamps when selecting a watermark', () => {
  const previous = Date.parse('2026-08-16T19:22:00.000Z');

  expect(providerWatermark(previous, ['not-a-date', '2026-08-16T19:21:00.000Z'])).toBeUndefined();
  expect(providerWatermark(previous, ['not-a-date', '2026-08-16T19:23:00.000Z'])).toBe(
    Date.parse('2026-08-16T19:23:00.000Z'),
  );
});

it('records per-repository read health from poll outcomes', async () => {
  const registry = createGitHubAdapterHealthRegistry([
    { owner: 'bad', repo: 'repo' },
    { owner: 'good', repo: 'repo' },
  ]);
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [
        { owner: 'bad', repo: 'repo' },
        { owner: 'good', repo: 'repo' },
      ],
    }),
    {
      ...fakeClient({ issues: [], issueComments: {} }),
      async listIssues(owner: string) {
        if (owner === 'bad') throw Object.assign(new Error('unavailable'), { status: 503 });
        return [];
      },
    },
    undefined,
    undefined,
    { health: registry },
  );

  await source.poll(new AbortController().signal);

  const checks = registry.snapshotAll();
  const badRead = checks.find((c) => c.scope === 'bad/repo' && c.channel === 'poll')!;
  const goodRead = checks.find((c) => c.scope === 'good/repo' && c.channel === 'poll')!;
  expect(badRead.failureCount).toBe(1);
  expect(goodRead.successCount).toBeGreaterThan(0);
  expect(goodRead.failureCount).toBe(0);
});

it('defaults the GitHub poll interval to thirty seconds', () => {
  const config = gitHubConfigSchema.parse({
    enabled: true,
    token: 'token',
    repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
  });

  expect(config.polling.intervalMs).toBe(30_000);
});

it('skips the GitHub API call and returns no drafts when polled again before the interval elapses', async () => {
  let listIssueCalls = 0;
  let currentTime = Date.parse('2026-08-16T19:23:00.000Z');
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
      polling: { intervalMs: 30_000 },
    }),
    fakeClient({
      issues: [issue(5, 'A plain issue')],
      issueComments: {},
      onListIssues: () => {
        listIssueCalls += 1;
      },
    }),
    undefined,
    undefined,
    { now: () => currentTime },
  );

  const firstDrafts = await source.poll(new AbortController().signal);
  expect(source.pollReadCompleted?.()).toBe(true);
  currentTime += 10_000;
  const secondDrafts = await source.poll(new AbortController().signal);

  expect(listIssueCalls).toBe(1);
  expect(firstDrafts.length).toBeGreaterThan(0);
  expect(secondDrafts).toEqual([]);
  expect(source.pollReadCompleted?.()).toBe(false);
});

it('bypasses only the adapter polling interval for an immediate poll request', async () => {
  let listIssueCalls = 0;
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
      polling: { intervalMs: 30_000 },
    }),
    fakeClient({
      issues: [issue(5, 'A plain issue')],
      issueComments: {},
      onListIssues: () => {
        listIssueCalls += 1;
      },
    }),
  );
  await source.poll(new AbortController().signal);
  await source.poll(new AbortController().signal, { bypassInterval: true });
  expect(listIssueCalls).toBe(2);
});

it('polls GitHub again once the configured interval has elapsed', async () => {
  let listIssueCalls = 0;
  let currentTime = Date.parse('2026-08-16T19:23:00.000Z');
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
      polling: { intervalMs: 30_000 },
    }),
    fakeClient({
      issues: [issue(5, 'A plain issue')],
      issueComments: {},
      onListIssues: () => {
        listIssueCalls += 1;
      },
    }),
    undefined,
    undefined,
    { now: () => currentTime },
  );

  await source.poll(new AbortController().signal);
  currentTime += 30_000;
  const secondDrafts = await source.poll(new AbortController().signal);

  expect(listIssueCalls).toBe(2);
  expect(secondDrafts.length).toBeGreaterThan(0);
});

function fakeClient(input: {
  readonly issues: readonly ReturnType<typeof issue>[];
  readonly issueComments: Readonly<Record<number, readonly ReturnType<typeof comment>[]>>;
  readonly reviewComments?: Readonly<Record<number, readonly ReturnType<typeof comment>[]>>;
  readonly reviews?: Readonly<Record<number, readonly GitHubReviewPayload[]>>;
  readonly reviewError?: Error;
  readonly pullRequestError?: Error;
  readonly onListIssues?: (since: string | undefined, filters: GitHubIssueQueryFilters) => void;
  readonly collaboratorPermission?: typeof ProviderPermission.Write;
}) {
  const collaboratorPermission = input.collaboratorPermission;
  return {
    async listIssues(
      _owner: string,
      _repo: string,
      _maxResults: number,
      since?: string,
      filters: GitHubIssueQueryFilters = {},
    ) {
      input.onListIssues?.(since, filters);
      return input.issues;
    },
    async listPullRequests() {
      if (input.pullRequestError !== undefined) throw input.pullRequestError;
      return input.issues as never;
    },
    async listIssueComments(_owner: string, _repo: string, issueNumber: number) {
      return input.issueComments[issueNumber] ?? [];
    },
    async listReviews(_owner: string, _repo: string, pullNumber: number) {
      if (input.reviewError !== undefined) throw input.reviewError;
      return input.reviews?.[pullNumber] ?? [];
    },
    async listReviewComments(_owner: string, _repo: string, pullNumber: number) {
      return input.reviewComments?.[pullNumber] ?? [];
    },
    ...(collaboratorPermission === undefined
      ? {}
      : {
          async collaboratorPermission() {
            return collaboratorPermission;
          },
        }),
    async listCheckRunsForRef() {
      return [];
    },
    async getCombinedStatusForRef() {
      return [];
    },
    async listPullRequestFiles() {
      return [];
    },
  };
}

function issue(number: number, title: string): GitHubIssuePayload {
  return {
    number,
    title,
    body: '',
    state: 'open' as const,
    updated_at: '2026-08-08T00:00:00Z',
    user: { login: 'a', type: 'User' },
  };
}

function comment(id: number, body: string): GitHubIssueCommentPayload {
  return {
    id,
    body,
    created_at: '2026-08-08T00:00:00Z',
    updated_at: '2026-08-08T00:00:00Z',
    user: { login: 'a', type: 'User' },
  };
}

function review(id: number, state: string, body: string): GitHubReviewPayload {
  return {
    id,
    state,
    body,
    commit_id: 'head-a',
    submitted_at: '2026-08-08T00:00:00Z',
    user: { login: 'a', type: 'User' },
  };
}

it('discards an aborted poll cursor before a following partial poll commits', async () => {
  const saved: number[] = [];
  let partial = false;
  const controller = new AbortController();
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
    }),
    {
      ...fakeClient({
        issues: [issue(5, 'Issue')],
        issueComments: { 5: [comment(10, '/changes')] },
      }),
      async listPullRequests() {
        if (partial) throw new Error('GitHub unavailable');
        return [];
      },
    },
    undefined,
    undefined,
    {
      checkpoints: {
        async load() {
          return 0;
        },
        async save(_consumer, position) {
          saved.push(position);
        },
        async reset() {},
      },
    },
  );

  const journal = new InMemoryEventJournal({ now: () => new Date('2026-08-08T00:00:00Z') });
  const append = journal.appendToStream.bind(journal);
  journal.appendToStream = async (...args) => {
    const result = await append(...args);
    // Deadline fires after one draft is durable, leaving the comment unpersisted.
    controller.abort();
    return result;
  };
  const service = new PollService(journal, {
    adapter: GitHubAdapter,
    source,
    eventTypes: Object.values(GitHubEventType),
  } as unknown as ProviderInstance);
  expect(await service.pollOnce(controller.signal)).toEqual({
    appended: 1,
    failed: 1,
    fresh: false,
  });
  expect(await journal.readAll(0)).toHaveLength(1);
  await source.markPollPersisted?.();
  expect(saved).toEqual([]);

  partial = true;
  await service.pollOnce(new AbortController().signal, { bypassInterval: true });
  expect((await journal.readAll(0)).map(({ event }) => event)).toContainEqual(
    expect.objectContaining({
      eventType: GitHubEventType.CommentObserved,
      payload: expect.objectContaining({ body: '/changes' }),
    }),
  );
  await source.markPollPersisted?.();
  expect(saved).toEqual([]);

  partial = false;
  await source.poll(new AbortController().signal, { bypassInterval: true });
  await source.markPollPersisted?.();
  expect(saved).toEqual([Date.parse('2026-08-08T00:00:00Z')]);
});

it('does not publish cursors from a journal read that finishes after abort', async () => {
  let release!: () => void;
  let entered!: () => void;
  const reading = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const journal = new InMemoryEventJournal({ now: () => new Date('2026-08-08T00:00:00Z') });
  const read = journal.readStream.bind(journal);
  journal.readStream = async (...args) => {
    entered();
    await gate;
    return read(...args);
  };
  const saved: number[] = [];
  let partial = false;
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
    }),
    {
      ...fakeClient({ issues: [issue(5, 'Issue')], issueComments: {} }),
      async listPullRequests() {
        if (partial) throw new Error('GitHub unavailable');
        // PR evidence is what makes the poll consult the journal.
        return [issue(6, 'A PR')] as never;
      },
    },
    undefined,
    undefined,
    {
      journal,
      checkpoints: {
        async load() {
          return 0;
        },
        async save(_consumer, position) {
          saved.push(position);
        },
        async reset() {},
      },
    },
  );
  const controller = new AbortController();
  const leaked = source.poll(controller.signal);
  await reading;
  controller.abort();
  partial = true;
  const following = source.poll(new AbortController().signal, { bypassInterval: true });
  release();
  await expect(leaked).rejects.toThrow();
  await following;
  expect(source.pollReadCompleted?.()).toBe(false);
  await source.markPollPersisted?.();
  expect(saved).toEqual([]);
});

it('reads no journal rows for unchanged pull requests on repeat polls', async () => {
  const journal = new InMemoryEventJournal({ now: () => new Date('2026-08-08T00:00:00Z') });
  let rows = 0;
  const counted =
    <A extends unknown[], R extends readonly unknown[]>(fn: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      const result = await fn(...args);
      rows += result.length;
      return result;
    };
  journal.readStream = counted(journal.readStream.bind(journal));
  journal.readAll = counted(journal.readAll.bind(journal));
  let title = 'A PR';
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'atolis-hq', repo: 'wake-test' }],
    }),
    {
      ...fakeClient({ issues: [], issueComments: {} }),
      async listPullRequests() {
        return Array.from({ length: 30 }, (_, n) => issue(6 + n, n === 0 ? title : 'PR')) as never;
      },
    },
    undefined,
    undefined,
    { journal },
  );
  const service = new PollService(journal, {
    adapter: GitHubAdapter,
    source,
    eventTypes: Object.values(GitHubEventType),
  } as unknown as ProviderInstance);
  const poll = () => service.pollOnce(new AbortController().signal, { bypassInterval: true });

  expect((await poll()).appended).toBeGreaterThan(0);
  const stored = (await journal.readAll(0)).length;
  // Unrelated traffic that a full-stream read would have to walk.
  for (let i = 0; i < 20; i++) await poll();
  rows = 0;
  const unchanged = await poll();
  expect(unchanged.appended).toBe(0);
  expect(rows).toBe(0);

  title = 'Renamed PR';
  rows = 0;
  const changed = await poll();
  expect(changed.appended).toBeGreaterThan(0);
  expect(rows).toBeLessThan(stored + 1);
  rows = 0;
  expect((await poll()).appended).toBe(0);
  // Only the event this process just appended is read back, once.
  expect(rows).toBeLessThanOrEqual(changed.appended);
});

it('reports failed polls and recovers on a complete quiet poll', async () => {
  const registry = createGitHubAdapterHealthRegistry([{ owner: 'org', repo: 'repo' }]);
  let fail = true;
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'org', repo: 'repo' }],
    }),
    {
      ...fakeClient({ issues: [], issueComments: {} }),
      async listIssues() {
        if (fail) throw Object.assign(new Error('sensitive'), { status: 503 });
        return [];
      },
    },
    undefined,
    undefined,
    { health: registry },
  );
  for (let i = 0; i < 3; i++)
    await source.poll(new AbortController().signal, { bypassInterval: true });
  expect(registry.snapshotAll().find((c) => c.channel === 'poll')).toMatchObject({
    status: 'degraded',
    successCount: 0,
    failureCount: 3,
  });
  fail = false;
  await source.poll(new AbortController().signal, { bypassInterval: true });
  expect(registry.snapshotAll().find((c) => c.channel === 'poll')).toMatchObject({
    status: 'ok',
    successCount: 1,
    failureCount: 3,
  });
  expect(registry.snapshotAll().find((c) => c.channel === 'poll')?.detail).toContain('1/4');
});

it('advances the watermark after intermittent top-level 5xx recovery', async () => {
  const saved: number[] = [];
  const registry = createGitHubAdapterHealthRegistry([{ owner: 'org', repo: 'repo' }]);
  let attempts = 0;
  const client = fakeClient({
    issues: [{ ...issue(5, 'issue'), updated_at: '2026-08-16T19:23:00.000Z' }],
    issueComments: {},
  });
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'org', repo: 'repo' }],
      polling: { maxConcurrent: 1 },
    }),
    {
      ...client,
      async listIssues(...args: Parameters<typeof client.listIssues>) {
        attempts++;
        if (attempts % 2 === 1) throw Object.assign(new Error('private request'), { status: 503 });
        return client.listIssues(...args);
      },
    },
    undefined,
    undefined,
    {
      health: registry,
      checkpoints: {
        async load() {
          return 0;
        },
        async save(_key, value) {
          saved.push(value);
        },
        async reset() {},
      },
    },
  );
  for (let i = 0; i < 4; i++) {
    await source.poll(new AbortController().signal, { bypassInterval: true });
    await source.markPollPersisted?.();
  }
  expect(saved).toEqual([
    Date.parse('2026-08-16T19:23:00.000Z'),
    Date.parse('2026-08-16T19:23:00.000Z'),
  ]);
  expect(registry.snapshotAll().find((c) => c.channel === 'poll')?.detail).toContain('2/4');
});

it.each([401, 403, 429])(
  'immediately degrades poll and query health on HTTP %i without leaking messages',
  async (status) => {
    const registry = createGitHubAdapterHealthRegistry([{ owner: 'org', repo: 'repo' }]);
    const source = createGitHubSource(
      gitHubConfigSchema.parse({
        enabled: true,
        token: 'token',
        repositories: [{ owner: 'org', repo: 'repo' }],
      }),
      {
        ...fakeClient({ issues: [], issueComments: {} }),
        async listIssues() {
          throw Object.assign(new Error('private request'), { name: 'HttpError', status });
        },
      },
      undefined,
      undefined,
      { health: registry },
    );
    await source.poll(new AbortController().signal);
    for (const channel of ['poll', GitHubPollQuery.Issues]) {
      const check = registry.snapshotAll().find((row) => row.channel === channel)!;
      expect(check).toMatchObject({ status: 'degraded', failureCount: 1 });
      expect(check.detail).toContain(`HttpError ${status}`);
      expect(check.detail).not.toContain('private request');
    }
  },
);

it('finishes queued nested reads after one 503 and advances the watermark on the next complete poll', async () => {
  const saved: number[] = [];
  const registry = createGitHubAdapterHealthRegistry([{ owner: 'org', repo: 'repo' }]);
  let signalEntered!: () => void;
  let releaseRead!: () => void;
  const entered = new Promise<void>((resolve) => {
    signalEntered = resolve;
  });
  const release = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const reviews: number[] = [];
  const comments: number[] = [];
  let fail = true;
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'org', repo: 'repo' }],
      polling: { maxConcurrent: 1 },
    }),
    {
      ...fakeClient({ issues: [issue(5, 'issue'), issue(6, 'issue')], issueComments: {} }),
      async listReviews(_owner, _repo, number) {
        reviews.push(number);
        if (fail) {
          fail = false;
          signalEntered();
          await release;
          throw Object.assign(new Error('private request'), { name: 'HttpError', status: 503 });
        }
        return [];
      },
      async listIssueComments(_owner, _repo, number) {
        comments.push(number);
        return [comment(number, 'survived')];
      },
    },
    undefined,
    undefined,
    {
      health: registry,
      checkpoints: {
        async load() {
          return saved.at(-1) ?? 0;
        },
        async save(_key, value) {
          saved.push(value);
        },
        async reset() {},
      },
    },
  );
  const firstPoll = source.poll(new AbortController().signal);
  await entered;
  expect(reviews).toEqual([5]);
  expect(comments).toEqual([]);
  releaseRead();
  const drafts = await firstPoll;
  await source.markPollPersisted?.();
  expect(reviews).toEqual([5, 6]);
  expect(comments).toEqual([5, 6, 5, 6]);
  expect(drafts.some((draft) => draft.eventType === GitHubEventType.CommentObserved)).toBe(true);
  expect(saved).toEqual([]);
  for (const channel of ['poll', GitHubPollQuery.Reviews]) {
    const check = registry.snapshotAll().find((row) => row.channel === channel)!;
    expect(check.detail).toContain('HttpError 503');
    expect(check.detail).not.toContain('private request');
  }
  await source.poll(new AbortController().signal, { bypassInterval: true });
  await source.markPollPersisted?.();
  expect(saved).toEqual([Date.parse('2026-08-08T00:00:00Z')]);
  expect(registry.snapshotAll().find((row) => row.channel === 'poll')).toMatchObject({
    successCount: 1,
    failureCount: 1,
  });
});

it('retries an unacknowledged early issue batch without advancing its watermark', async () => {
  const journal = new InMemoryEventJournal({ now: () => new Date('2026-08-08T00:00:00Z') });
  const append = journal.appendToStream.bind(journal);
  let fail = true;
  journal.appendToStream = async (...args) => {
    if (fail && args[2][0]?.eventType === GitHubEventType.WorkObserved) {
      throw new Error('disk unavailable');
    }
    return append(...args);
  };
  const saved: number[] = [];
  const source = createGitHubSource(
    gitHubConfigSchema.parse({
      enabled: true,
      token: 'token',
      repositories: [{ owner: 'org', repo: 'repo' }],
    }),
    {
      ...fakeClient({
        issues: [issue(5, 'Retry issue')],
        issueComments: { 5: [comment(1, 'Still available')] },
      }),
      async listPullRequests() {
        return [];
      },
    },
    undefined,
    undefined,
    {
      journal,
      checkpoints: {
        async load() {
          return 0;
        },
        async save(_key, value) {
          saved.push(value);
        },
        async reset() {},
      },
    },
  );
  const service = new PollService(journal, {
    adapter: GitHubAdapter,
    source,
    eventTypes: Object.values(GitHubEventType),
  } as unknown as ProviderInstance);
  expect(await service.pollOnce(new AbortController().signal)).toEqual({
    appended: 0,
    failed: 1,
    fresh: false,
  });
  await source.markPollPersisted?.();
  expect(saved).toEqual([]);
  fail = false;
  expect(await service.pollOnce(new AbortController().signal, { bypassInterval: true })).toEqual({
    appended: 2,
    failed: 0,
    fresh: true,
  });
  expect(saved).toEqual([Date.parse('2026-08-08T00:00:00Z')]);
  expect(await journal.readAll(0)).toHaveLength(2);
});
