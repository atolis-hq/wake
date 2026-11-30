import { EventProcessorHost } from '@atolis-hq/eventing';
import {
  InMemoryCheckpointStore,
  InMemoryEventJournal,
  createInMemoryProcessorRunSerialiser,
} from '@atolis-hq/eventing/memory';
import { expect, it } from 'vitest';
import {
  GitHubEventType,
  InboundTranslator,
  createGitHubSource,
  gitHubConfigSchema,
} from '../../../src/integrations/github/index.js';
import { watermarkCheckpoint } from '../../../src/integrations/github/infrastructure/poll-watermark.js';
import type { GitHubSourceClient } from '../../../src/integrations/github/infrastructure/source-contracts.js';
import { PollService, type ProviderInstance } from '../../../src/integrations/index.js';
import { createWorkService } from '../../../src/work/index.js';
import { FakeClock } from '../../e2e/support/world.js';
import { createTestIntakeRouting } from '../../support/intake-routing.js';
import { createTestResourceServices } from '../../support/resource-lookup.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it.each(['other repository PR list', 'same repository comments', 'same repository PR checks'])(
  'admits durable issues before a held %s finishes, and safely replays after restart',
  async (heldRead) => {
    const clock = new FakeClock();
    const journal = new InMemoryEventJournal(clock);
    const checkpoints = new InMemoryCheckpointStore();
    const { resources, lookup } = createTestResourceServices(journal);
    const work = createWorkService(journal);
    const { orchestration, routing } = createTestIntakeRouting(journal, work);
    const translator = new InboundTranslator(journal, work, resources, {
      lookup,
      orchestration,
      routing,
    });
    const host = new EventProcessorHost(
      journal,
      checkpoints,
      createInMemoryProcessorRunSerialiser(),
      clock,
    );
    const gate = deferred();
    const entered = deferred();
    let hold = true;
    let fail = true;
    let title = 'Available issue';
    const config = gitHubConfigSchema.parse({
      enabled: true,
      token: 'fake',
      repositories: [
        { owner: 'org', repo: 'a' },
        { owner: 'org', repo: 'b' },
      ],
    });
    const updated_at = clock.now().toISOString();
    const wait = async () => {
      if (hold) {
        entered.resolve();
        await gate.promise;
      }
    };
    const client: GitHubSourceClient = {
      async listIssues() {
        return [
          {
            number: 7,
            title,
            body: '',
            state: 'open',
            updated_at,
            user: { login: 'author', type: 'User' },
          },
        ];
      },
      async listPullRequests(_owner, repo) {
        if (heldRead === 'other repository PR list' && repo === 'b') await wait();
        return [
          {
            number: 8,
            title: 'PR',
            body: '',
            state: 'open',
            updated_at,
            head: { sha: 'head' },
            base: { sha: 'base' },
          },
        ];
      },
      async listIssueComments(_owner, repo) {
        if (heldRead === 'same repository comments' && repo === 'a') await wait();
        if (fail) throw new Error('temporary comments failure');
        return [
          {
            id: 1,
            body: 'Recovered comment',
            created_at: updated_at,
            updated_at,
            user: { login: 'author', type: 'User' },
          },
        ];
      },
      async listReviews() {
        return [
          {
            id: 2,
            state: 'COMMENTED',
            body: 'Review feedback',
            commit_id: 'head',
            submitted_at: updated_at,
            user: { login: 'reviewer', type: 'User' },
          },
        ];
      },
      async listReviewComments() {
        return [];
      },
      async listCheckRunsForRef(_owner, repo) {
        if (heldRead === 'same repository PR checks' && repo === 'a') await wait();
        return [];
      },
      async getCombinedStatusForRef() {
        return [];
      },
      async listPullRequestFiles() {
        return [];
      },
    };
    const poller = () =>
      new PollService(journal, {
        adapter: 'github',
        eventTypes: Object.values(GitHubEventType),
        source: createGitHubSource(config, client, undefined, undefined, { journal, checkpoints }),
      } as unknown as ProviderInstance);
    const pending = poller().pollOnce(new AbortController().signal);
    try {
      await entered.promise;
      // Capture the cursor before reading to avoid missing a concurrent append.
      for (;;) {
        const position = await journal.latestGlobalPosition();
        if (
          (await journal.readAll(0)).some(
            ({ event }) => event.eventType === GitHubEventType.WorkObserved,
          )
        )
          break;
        await journal.waitForEventsAfter(position, new AbortController().signal, 1000);
      }
      await host.runOnce(translator.processor);
      const resource = await lookup.resourceIdForExternalKey({ adapter: 'github', key: 'org/a#7' });
      expect(resource).not.toBeNull();
      const correlations = await resources.correlations(resource!);
      expect(correlations).toHaveLength(1);
      expect((await work.get(correlations[0]!.workItemId))?.objective).toBe(title);
      expect(await checkpoints.load(watermarkCheckpoint(undefined, 'org/a'))).toBe(0);
      expect(await checkpoints.load(watermarkCheckpoint(undefined, 'org/b'))).toBe(0);
    } finally {
      gate.resolve();
    }
    expect((await pending).fresh).toBe(false);
    hold = false;
    fail = false;
    title = 'Changed issue';
    expect((await poller().pollOnce(new AbortController().signal)).fresh).toBe(true);
    await host.runOnce(translator.processor);
    const evidence = (await journal.readAll(0)).map(({ event }) => event);
    expect(evidence).toContainEqual(
      expect.objectContaining({
        eventType: GitHubEventType.CommentObserved,
        payload: expect.objectContaining({ body: 'Recovered comment' }),
      }),
    );
    expect(evidence).toContainEqual(
      expect.objectContaining({
        eventType: GitHubEventType.CommentObserved,
        payload: expect.objectContaining({ body: 'Review feedback' }),
      }),
    );
    const resource = await lookup.resourceIdForExternalKey({ adapter: 'github', key: 'org/a#7' });
    expect(await resources.correlations(resource!)).toHaveLength(1);
    const ids = evidence
      .filter((event) => Object.values(GitHubEventType).includes(event.eventType as never))
      .map((event) => event.eventId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(await checkpoints.load(watermarkCheckpoint(undefined, 'org/a'))).toBe(
      Date.parse(updated_at),
    );
  },
);
