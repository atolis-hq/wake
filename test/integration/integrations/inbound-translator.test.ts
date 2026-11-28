import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  createEventData,
  EventProcessorHost,
  WrongExpectedSequenceError,
  type EventProcessor,
} from '@atolis-hq/eventing';
import {
  activityName,
  ActivityOutcomeKind,
  ProviderPermission,
  ReviewerAuthorizationSource,
} from '../../../src/activities/index.js';
import { RunRepository } from '../../../src/execution/index.js';
import { FakeEventType } from '../../../src/integrations/fake/external-source.js';
import { FakeInboundTranslator } from '../../../src/integrations/fake/inbound-translator.js';

import type { CheckpointStore, EventJournal } from '@atolis-hq/eventing';
import {
  createInMemoryProcessorRunSerialiser,
  InMemoryCheckpointStore,
  InMemoryEventJournal,
} from '@atolis-hq/eventing/memory';
import {
  conversationIdForWorkItem,
  createConversationService,
} from '../../../src/conversations/index.js';
import {
  BuiltInAdapterId,
  GitHubEventType,
  InboundTranslator,
  integrationStream,
  type ExternalWorkObservedPayload,
} from '../../../src/integrations/github/index.js';
import { createGitHubDelivery } from '../../../src/integrations/github/infrastructure/delivery.js';
import {
  adapterId,
  createDeliveryIntentEventData,
  DeliveryEventType,
  DeliveryIntentEventType,
  deliveryProjection,
  DeliveryService,
  deliveryStream,
  publishConversationCommandFeedback,
  selectDeliveryEvent,
} from '../../../src/integrations/index.js';
import {
  ConversationSurfaceCapability,
  createConversationCommandReactor,
  OrchestrationEventType,
  selectWorkflowOrchestrationEvent,
  workflowInstanceId,
  workflowName,
} from '../../../src/orchestration/index.js';
import {
  resourceCapability,
  ResourceCorrelationRole,
  resourceKind,
} from '../../../src/resources/index.js';
import { createWorkService } from '../../../src/work/index.js';
import { FakeClock, TestWorld } from '../../e2e/support/world.js';
import { createTestIntakeRouting } from '../../support/intake-routing.js';
import { createTestResourceServices } from '../../support/resource-lookup.js';

const githubStream = integrationStream(BuiltInAdapterId.GitHub);

describe('InboundTranslator', () => {
  it('rejects fake evidence from a non-integration stream before handling it', async () => {
    const clock = new FakeClock();
    const journal = new InMemoryEventJournal(clock);
    const checkpoints = new InMemoryCheckpointStore();
    const translator = new FakeInboundTranslator(adapterId('fake'), {} as never);
    const foreign = createEventData({
      eventId: 'fake-on-delivery-stream',
      eventType: FakeEventType.WorkObserved,
      occurredAt: clock.now().toISOString(),
      correlationId: 'fake-on-delivery-stream',
      causationId: 'fake-on-delivery-stream',
      actor: { kind: 'integration', id: 'fake' },
      source: { kind: 'adapter', id: 'fake' },
      payload: { key: 'ignored', title: 'Ignored' },
    });
    await journal.appendToStream({ kind: 'delivery', id: 'fake' } as never, 0, [foreign]);

    await expect(processInbound(translator, journal, checkpoints)).resolves.toMatchObject({
      handledCount: 0,
    });
  });

  it('exposes a GitHub-owned processor that ignores other adapters', async () => {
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
    const foreign = createEventData({
      eventId: 'foreign-work',
      eventType: GitHubEventType.WorkObserved,
      occurredAt: clock.now().toISOString(),
      correlationId: 'foreign-work',
      causationId: 'foreign-work',
      actor: { kind: 'integration', id: 'other' },
      source: { kind: 'adapter', id: 'other' },
      payload: observation(),
    });
    await journal.appendToStream(integrationStream('other' as never), 0, [foreign]);

    const host = new EventProcessorHost(
      journal,
      checkpoints,
      createInMemoryProcessorRunSerialiser(),
      new FakeClock(),
    );
    const pass = await host.runOnce(translator.processor);

    expect(translator.processor.consumer).toBe('reactor:integration.github.inbound');
    expect(pass).toMatchObject({ eventCount: 1, handledCount: 0 });
    expect(await checkpoints.load(translator.processor.consumer)).toBe(1);
  });

  it('translates an external work observation into Work and Resource command candidates', () => {
    const translator = new InboundTranslator();
    const candidates = translator.translate(observation());

    expect(candidates.map((candidate) => candidate.kind)).toEqual([
      'discover-resource',
      'create-work-item',
      'correlate-resource',
    ]);
  });

  it('keeps adapter payload types inside integrations', () => {
    const candidates = new InboundTranslator().translate(observation());

    for (const candidate of candidates) {
      expect(candidate).not.toHaveProperty('raw');
      expect(candidate).not.toHaveProperty('private-provider-field');
    }
  });

  it('reprocessing the same adapter event does not mint another WorkItem', async () => {
    const clock = new FakeClock();
    const journal = new InMemoryEventJournal(clock);
    const { resources, lookup } = createTestResourceServices(journal);
    const work = createWorkService(journal);
    const checkpoints = new InMemoryCheckpointStore();
    const event = createEventData({
      eventId: 'github:delivery-7',
      eventType: 'integration.github.work-observed',
      occurredAt: clock.now().toISOString(),
      correlationId: 'github:delivery-7',
      causationId: 'github:delivery-7',
      actor: { kind: 'integration', id: 'github' },
      source: { kind: 'adapter', id: 'github' },
      payload: observation(),
    });
    await journal.appendToStream(githubStream, 0, [event]);
    const { orchestration, routing } = createTestIntakeRouting(journal, work);
    const translator = new InboundTranslator(journal, work, resources, {
      lookup,
      orchestration,
      routing,
    });

    await processInbound(translator, journal, checkpoints);
    await checkpoints.reset('reactor:integration.github.inbound');
    await processInbound(translator, journal, checkpoints);

    const resource = await lookup.resourceIdForExternalKey({
      adapter: 'github',
      key: 'owner/repo#7',
    });
    expect(resource).toMatch(/^resource-[0-9a-hjkmnp-tv-z]{26}$/);
    expect(resource).not.toMatch(/github/);
    expect(
      await resources.correlationsForWork((await resources.correlations(resource!))[0]!.workItemId),
    ).toHaveLength(1);
  });

  it('resumes a partially admitted observation after restarting the translator', async () => {
    const clock = new FakeClock();
    const journal = new InMemoryEventJournal(clock);
    const { resources, lookup } = createTestResourceServices(journal);
    const work = createWorkService(journal);
    const checkpoints = new InMemoryCheckpointStore();
    const { orchestration, routing } = createTestIntakeRouting(journal, work);
    const stream = integrationStream(BuiltInAdapterId.GitHub);
    await journal.appendToStream(stream, 0, [
      createEventData({
        eventId: 'github:issue:owner/repo#partial:v1',
        eventType: GitHubEventType.WorkObserved,
        occurredAt: clock.now().toISOString(),
        correlationId: 'github:owner/repo#partial',
        causationId: 'github:issue:owner/repo#partial:v1',
        actor: { kind: 'integration', id: 'github' },
        source: { kind: 'adapter', id: 'github' },
        payload: { ...observation(), externalKey: 'owner/repo#partial' },
      }),
    ]);
    const originalCreate = work.create.bind(work);
    vi.spyOn(work, 'create').mockRejectedValueOnce(new Error('transient create failure'));
    const dependencies = { lookup, orchestration, routing };

    const failedTranslator = new InboundTranslator(journal, work, resources, dependencies);
    await expect(processInbound(failedTranslator, journal, checkpoints)).rejects.toThrow(
      'transient create failure',
    );
    vi.mocked(work.create).mockImplementation(originalCreate);
    await processInbound(
      new InboundTranslator(journal, work, resources, dependencies),
      journal,
      checkpoints,
    );

    const resource = await lookup.resourceIdForExternalKey({
      adapter: 'github',
      key: 'owner/repo#partial',
    });
    expect(resource).not.toBeNull();
    const correlation = (await resources.correlations(resource!)).find(
      (value) => value.role === ResourceCorrelationRole.Primary,
    );
    expect(correlation).toBeDefined();
    expect(await work.get(correlation!.workItemId)).not.toBeNull();
    expect(
      (await journal.readStream(stream)).filter(
        (candidate) => candidate.event.eventType === GitHubEventType.AdmissionStarted,
      ),
    ).toHaveLength(1);
  });

  it('retries admission when admission-started loses append contention before work persists', async () => {
    const clock = new FakeClock();
    const journal = new InMemoryEventJournal(clock);
    const { resources, lookup } = createTestResourceServices(journal);
    const work = createWorkService(journal);
    const checkpoints = new InMemoryCheckpointStore();
    const { orchestration, routing } = createTestIntakeRouting(journal, work);
    const source = createEventData({
      eventId: 'github:issue:owner/repo#contention:v1',
      eventType: GitHubEventType.WorkObserved,
      occurredAt: clock.now().toISOString(),
      correlationId: 'github:owner/repo#contention',
      causationId: 'github:issue:owner/repo#contention:v1',
      actor: { kind: 'integration', id: 'github' },
      source: { kind: 'adapter', id: 'github' },
      payload: { ...observation(), externalKey: 'owner/repo#contention' },
    });
    await journal.appendToStream(githubStream, 0, [source]);
    const append = journal.appendToStream.bind(journal);
    let contended = false;
    vi.spyOn(journal, 'appendToStream').mockImplementation(
      async (stream, expectedSequence, events) => {
        if (
          !contended &&
          stream.kind === 'integration' &&
          stream.id === BuiltInAdapterId.GitHub &&
          events[0]?.eventType === GitHubEventType.AdmissionStarted
        ) {
          contended = true;
          await append(stream, expectedSequence, [
            createEventData({
              eventId: 'github:concurrent-delivery',
              eventType: GitHubEventType.DeliveryObserved,
              occurredAt: clock.now().toISOString(),
              correlationId: 'github:concurrent-delivery',
              causationId: 'github:concurrent-delivery',
              actor: { kind: 'integration', id: 'github' },
              source: { kind: 'adapter', id: 'github' },
              payload: { deliveryId: 'concurrent-delivery', raw: {} },
            }),
          ]);
          throw new WrongExpectedSequenceError('simulated admission contention');
        }
        return append(stream, expectedSequence, events);
      },
    );
    const translator = new InboundTranslator(journal, work, resources, {
      lookup,
      orchestration,
      routing,
    });

    await expect(processInbound(translator, journal, checkpoints)).rejects.toThrow(
      'simulated admission contention',
    );
    await processInbound(translator, journal, checkpoints);

    const resource = await lookup.resourceIdForExternalKey({
      adapter: 'github',
      key: 'owner/repo#contention',
    });
    expect(resource).not.toBeNull();
    const primary = (await resources.correlations(resource!)).find(
      (value) => value.role === ResourceCorrelationRole.Primary,
    );
    expect(primary).toBeDefined();
    expect(await work.get(primary!.workItemId)).not.toBeNull();
    expect(
      (await journal.readStream(githubStream)).filter(
        (event) => event.event.eventType === GitHubEventType.AdmissionStarted,
      ),
    ).toHaveLength(1);
  });

  it('does not mint work for an ignored-labelled issue', async () => {
    const clock = new FakeClock();
    const journal = new InMemoryEventJournal(clock);
    const { resources, lookup } = createTestResourceServices(journal);
    const work = createWorkService(journal);
    const checkpoints = new InMemoryCheckpointStore();
    const { orchestration, routing } = createTestIntakeRouting(journal, work);
    const event = createEventData({
      eventId: 'github:issue:owner/repo#7:security',
      eventType: 'integration.github.work-observed',
      occurredAt: clock.now().toISOString(),
      correlationId: 'github:owner/repo#7',
      causationId: 'github:issue:owner/repo#7:security',
      actor: { kind: 'integration', id: 'github' },
      source: { kind: 'adapter', id: 'github' },
      payload: { ...observation(), labels: ['security'] },
    });
    await journal.appendToStream(githubStream, 0, [event]);
    const translator = new InboundTranslator(journal, work, resources, {
      lookup,
      orchestration,
      routing,
      intake: [
        {
          where: {
            kind: 'issue',
            state: [],
            requiredAssignees: [],
            requiredAuthors: [],
            labels: [],
          },
          matchMode: 'any',
          ignoredLabels: ['security'],
          tags: [],
        },
      ],
    });

    await processInbound(translator, journal, checkpoints);

    expect(
      await lookup.resourceIdForExternalKey({ adapter: 'github', key: 'owner/repo#7' }),
    ).toBeNull();
  });

  it('bounds a poison event across restarts and continues translating later evidence', async () => {
    const clock = new FakeClock();
    const journal = new InMemoryEventJournal(clock);
    const { resources, lookup } = createTestResourceServices(journal);
    const work = createWorkService(journal);
    const checkpoints = new InMemoryCheckpointStore();
    const { orchestration, routing } = createTestIntakeRouting(journal, work);
    const resourceIdForExternalKey = lookup.resourceIdForExternalKey.bind(lookup);
    vi.spyOn(lookup, 'resourceIdForExternalKey').mockImplementation(async (externalKey) => {
      if (externalKey.key === 'owner/repo#poison') throw new Error('poison lookup');
      return resourceIdForExternalKey(externalKey);
    });
    const stream = integrationStream(BuiltInAdapterId.GitHub);
    const [poison, later] = await journal.appendToStream(stream, 0, [
      createEventData({
        eventId: 'github:issue:owner/repo#poison:v1',
        eventType: GitHubEventType.WorkObserved,
        occurredAt: clock.now().toISOString(),
        correlationId: 'github:owner/repo#poison',
        causationId: 'github:issue:owner/repo#poison:v1',
        actor: { kind: 'integration', id: 'github' },
        source: { kind: 'adapter', id: 'github' },
        payload: { ...observation(), externalKey: 'owner/repo#poison' },
      }),
      createEventData({
        eventId: 'github:issue:owner/repo#later:v1',
        eventType: GitHubEventType.WorkObserved,
        occurredAt: clock.now().toISOString(),
        correlationId: 'github:owner/repo#later',
        causationId: 'github:issue:owner/repo#later:v1',
        actor: { kind: 'integration', id: 'github' },
        source: { kind: 'adapter', id: 'github' },
        payload: { ...observation(), externalKey: 'owner/repo#later' },
      }),
    ]);
    const translator = new InboundTranslator(journal, work, resources, {
      lookup,
      orchestration,
      routing,
    });

    await expect(processInbound(translator, journal, checkpoints)).rejects.toThrow('poison lookup');
    expect(await checkpoints.load('reactor:integration.github.inbound')).toBe(0);
    await expect(processInbound(translator, journal, checkpoints)).rejects.toThrow('poison lookup');
    await expect(processInbound(translator, journal, checkpoints)).rejects.toThrow('poison lookup');
    await expect(processInbound(translator, journal, checkpoints)).rejects.toThrow('poison lookup');
    await processInbound(translator, journal, checkpoints);
    expect(await checkpoints.load('reactor:integration.github.inbound')).toBeGreaterThanOrEqual(
      later!.globalPosition,
    );
    expect(
      await lookup.resourceIdForExternalKey({ adapter: 'github', key: 'owner/repo#later' }),
    ).not.toBeNull();
    const failures = (await journal.readStream(stream)).filter(
      (event) => event.event.eventType === GitHubEventType.InboundTranslationFailed,
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      event: {
        payload: {
          adapter: 'github',
          sourceEventId: poison!.event.eventId,
          attempt: 4,
          globalPosition: poison!.globalPosition,
          eventType: GitHubEventType.WorkObserved,
          correlationId: poison!.event.correlationId,
          causationId: poison!.event.causationId,
        },
      },
    });
  });

  it('records one skip diagnostic for a deleted correlation and continues later inbound work', async () => {
    const clock = new FakeClock();
    const journal = new InMemoryEventJournal(clock);
    const { resources, lookup } = createTestResourceServices(journal);
    const work = createWorkService(journal);
    const checkpoints = new InMemoryCheckpointStore();
    const { orchestration, routing } = createTestIntakeRouting(journal, work);
    const translator = new InboundTranslator(journal, work, resources, {
      lookup,
      orchestration,
      routing,
    });
    const initial = createEventData({
      eventId: 'github:issue:owner/repo#7:v1',
      eventType: 'integration.github.work-observed',
      occurredAt: clock.now().toISOString(),
      correlationId: 'github:owner/repo#7',
      causationId: 'github:issue:owner/repo#7:v1',
      actor: { kind: 'integration', id: 'github' },
      source: { kind: 'adapter', id: 'github' },
      payload: observation(),
    });
    await journal.appendToStream(githubStream, 0, [initial]);
    await processInbound(translator, journal, checkpoints);
    const staleResource = await lookup.resourceIdForExternalKey({
      adapter: 'github',
      key: 'owner/repo#7',
    });
    const staleWork = (await resources.correlations(staleResource!))[0]!.workItemId;
    const deletion = {
      commandId: 'delete-stale-work',
      correlationId: 'delete-stale-work' as never,
      occurredAt: clock.now().toISOString(),
      actor: { kind: 'operator' as const, id: 'web' },
    };
    await work.delete(staleWork, deletion);
    await resources.retract(staleResource!, staleWork, deletion);
    const resumed = new InboundTranslator(journal, work, resources, {
      lookup,
      orchestration,
      routing,
    });

    const [ignored, admitted] = await journal.appendToStream(
      githubStream,
      (await journal.readStream(githubStream)).length,
      [
        createEventData({
          eventId: 'github:issue:owner/repo#7:v2',
          eventType: 'integration.github.work-observed',
          occurredAt: clock.now().toISOString(),
          correlationId: 'github:owner/repo#7',
          causationId: 'github:issue:owner/repo#7:v2',
          actor: { kind: 'integration', id: 'github' },
          source: { kind: 'adapter', id: 'github' },
          payload: { ...observation(), revision: 'def456' },
        }),
        createEventData({
          eventId: 'github:issue:owner/repo#8:v1',
          eventType: 'integration.github.work-observed',
          occurredAt: clock.now().toISOString(),
          correlationId: 'github:owner/repo#8',
          causationId: 'github:issue:owner/repo#8:v1',
          actor: { kind: 'integration', id: 'github' },
          source: { kind: 'adapter', id: 'github' },
          payload: { ...observation(), externalKey: 'owner/repo#8', revision: 'ghi789' },
        }),
      ],
    );

    await expect(processInbound(resumed, journal, checkpoints)).resolves.toMatchObject({
      eventCount: expect.any(Number),
    });
    expect(await checkpoints.load('reactor:integration.github.inbound')).toBe(
      admitted!.globalPosition,
    );
    expect(ignored).toBeDefined();
    expect(
      await lookup.resourceIdForExternalKey({ adapter: 'github', key: 'owner/repo#8' }),
    ).not.toBeNull();
    expect(await work.get(staleWork)).toMatchObject({ deleted: true });
    expect(await resources.get(staleResource!)).toMatchObject({ revision: 'abc123' });
    const diagnostics = (
      await journal.readStream(integrationStream(BuiltInAdapterId.GitHub))
    ).filter((event) => event.event.eventType === GitHubEventType.DeletedWorkObservationSkipped);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      event: {
        eventId: `github:deleted-work-skip:github:issue:owner/repo#7:v2:${staleWork}`,
        payload: {
          externalKey: 'owner/repo#7',
          workItemId: staleWork,
          sourceEventId: 'github:issue:owner/repo#7:v2',
          revision: 'def456',
          reason: 'work-item-deleted',
        },
      },
    });

    // Replaying the same provider evidence after the deletion must find the
    // deterministic diagnostic instead of appending another one.
    await checkpoints.reset('reactor:integration.github.inbound');
    await checkpoints.save('reactor:integration.github.inbound', ignored!.globalPosition - 1);
    await processInbound(resumed, journal, checkpoints);
    expect(
      (await journal.readStream(integrationStream(BuiltInAdapterId.GitHub))).filter(
        (event) => event.event.eventType === GitHubEventType.DeletedWorkObservationSkipped,
      ),
    ).toHaveLength(1);
  });

  it('grants changed-files capability to a newly admitted pull request', async () => {
    const clock = new FakeClock();
    const journal = new InMemoryEventJournal(clock);
    const { resources, lookup } = createTestResourceServices(journal);
    const work = createWorkService(journal);
    const checkpoints = new InMemoryCheckpointStore();
    const event = createEventData({
      eventId: 'github:pr:owner/repo#11:v1',
      eventType: 'integration.github.work-observed',
      occurredAt: clock.now().toISOString(),
      correlationId: 'github:owner/repo#11',
      causationId: 'github:owner/repo#11:v1',
      actor: { kind: 'integration', id: 'github' },
      source: { kind: 'adapter', id: 'github' },
      payload: { ...observation(), kind: 'pull-request', externalKey: 'owner/repo#11' },
    });
    await journal.appendToStream(githubStream, 0, [event]);
    const { orchestration, routing } = createTestIntakeRouting(journal, work);
    const translator = new InboundTranslator(journal, work, resources, {
      lookup,
      orchestration,
      routing,
    });

    await processInbound(translator, journal, checkpoints);

    const resourceId = await lookup.resourceIdForExternalKey({
      adapter: 'github',
      key: 'owner/repo#11',
    });
    await expect(resources.get(resourceId!)).resolves.toMatchObject({
      capabilities: expect.arrayContaining(['changed-files']),
    });
  });

  it('captures the observed title on the discovered resource', async () => {
    const clock = new FakeClock();
    const journal = new InMemoryEventJournal(clock);
    const { resources, lookup } = createTestResourceServices(journal);
    const work = createWorkService(journal);
    const checkpoints = new InMemoryCheckpointStore();
    const event = createEventData({
      eventId: 'github:delivery-8',
      eventType: 'integration.github.work-observed',
      occurredAt: clock.now().toISOString(),
      correlationId: 'github:delivery-8',
      causationId: 'github:delivery-8',
      actor: { kind: 'integration', id: 'github' },
      source: { kind: 'adapter', id: 'github' },
      payload: observation(),
    });
    await journal.appendToStream(githubStream, 0, [event]);
    const { orchestration, routing } = createTestIntakeRouting(journal, work);
    const translator = new InboundTranslator(journal, work, resources, {
      lookup,
      orchestration,
      routing,
    });

    await processInbound(translator, journal, checkpoints);

    const resourceId = await lookup.resourceIdForExternalKey({
      adapter: 'github',
      key: 'owner/repo#7',
    });
    await expect(resources.get(resourceId!)).resolves.toMatchObject({ title: 'Improve intake' });
  });

  it('delivers a watch-gate verdict marker from a comment to its waiting parent', async () => {
    const fixture = await waitingWatchGate();
    const translator = new InboundTranslator(
      fixture.world.journal,
      fixture.world.work,
      fixture.world.resources,
      {
        orchestration: fixture.world.orchestration,
        runs: new RunRepository(fixture.world.journal),
      },
    );
    const event = createEventData({
      eventId: 'github:comment:watch-gate-verdict',
      eventType: 'integration.github.comment-observed',
      occurredAt: fixture.world.clock.now().toISOString(),
      correlationId: 'github:atolis-hq/wake#1',
      causationId: 'github:comment:watch-gate-verdict',
      actor: { kind: 'integration', id: 'github' },
      source: { kind: 'adapter', id: 'github' },
      payload: {
        reviewKind: 'issue',
        externalKey: 'atolis-hq/wake#1',
        body: watchGateVerdictMarker(fixture.run.runId),
        revision: fixture.world.clock.now().toISOString(),
        actor: { id: 'wake-bot', kind: 'bot' },
        raw: { id: 1 },
      },
    });
    await fixture.world.journal.appendToStream(githubStream, 0, [event]);

    await processInbound(translator, fixture.world.journal, fixture.world.checkpoints);

    expect((await fixture.world.viewWorkflow(fixture.parent.workflowInstanceId))?.status).toBe(
      'completed',
    );
    const accepted = (await fixture.world.journal.readAll(0))
      .map(selectWorkflowOrchestrationEvent)
      .find(
        (event) =>
          event?.stream.id === fixture.parent.workflowInstanceId &&
          event.event.eventType === OrchestrationEventType.SignalAccepted,
      );
    expect(accepted?.event.payload).toMatchObject({
      providerEventId: event.eventId,
      childWorkflowInstanceId: fixture.run.workflowInstanceId,
    });
  });

  it('resumes exactly an eligible blocked agent stage from a plain GitHub issue reply', async () => {
    const fixture = await blockedIssueWorkflow();
    const translator = new InboundTranslator(
      fixture.world.journal,
      fixture.world.work,
      fixture.world.resources,
      {
        lookup: fixture.world.resourceLookup,
        orchestration: fixture.world.orchestration,
        pullRequests: fixture.world.pullRequests,
        conversations: createConversationService(fixture.world.journal),
        conversationCapabilities: [ConversationSurfaceCapability.Review],
      },
    );
    const event = createEventData({
      eventId: 'github:issue-comment:atolis-hq/wake#583:1',
      eventType: GitHubEventType.CommentObserved,
      occurredAt: fixture.world.clock.now().toISOString(),
      correlationId: 'github:atolis-hq/wake#583',
      causationId: 'github:issue-comment:1',
      actor: { kind: 'integration', id: 'github' },
      source: { kind: 'adapter', id: 'github' },
      payload: {
        reviewKind: 'issue',
        externalKey: 'atolis-hq/wake#583',
        body: 'The missing context is in the latest commit.',
        revision: fixture.world.clock.now().toISOString(),
        actor: { id: 'maintainer', kind: 'human' },
        authorization: {
          source: ReviewerAuthorizationSource.ProviderPermission,
          permission: ProviderPermission.Maintain,
        },
        raw: { id: 1 },
      },
    });
    await fixture.world.journal.appendToStream(githubStream, 0, [event]);

    await processInbound(translator, fixture.world.journal, fixture.world.checkpoints);
    await processConversationCommands(fixture.world);

    expect(await fixture.world.viewWorkflow(fixture.workflow.workflowInstanceId)).toMatchObject({
      status: 'active',
      currentStage: 'refine',
      pendingActivation: { activity: activityName('agent'), ordinal: 2 },
    });
    expect(await fixture.world.events('orchestration.operator-retry-requested')).toHaveLength(1);
  });

  it('records but does not apply an unauthorized GitHub workflow command', async () => {
    const fixture = await blockedIssueWorkflow();
    const conversations = createConversationService(fixture.world.journal);
    const translator = new InboundTranslator(
      fixture.world.journal,
      fixture.world.work,
      fixture.world.resources,
      {
        lookup: fixture.world.resourceLookup,
        orchestration: fixture.world.orchestration,
        pullRequests: fixture.world.pullRequests,
        conversations,
      },
    );
    const event = createEventData({
      eventId: 'github:issue-comment:atolis-hq/wake#583:unauthorized-changes',
      eventType: GitHubEventType.CommentObserved,
      occurredAt: fixture.world.clock.now().toISOString(),
      correlationId: 'github:atolis-hq/wake#583',
      causationId: 'github:issue-comment:unauthorized-changes',
      actor: { kind: 'integration', id: 'github' },
      source: { kind: 'adapter', id: 'github' },
      payload: {
        reviewKind: 'issue',
        externalKey: 'atolis-hq/wake#583',
        body: '/changes please revise this',
        revision: fixture.world.clock.now().toISOString(),
        actor: { id: 'untrusted-user', kind: 'human' },
        authorization: { source: ReviewerAuthorizationSource.None },
        raw: { id: 2 },
      },
    });
    await fixture.world.journal.appendToStream(githubStream, 0, [event]);

    await processInbound(translator, fixture.world.journal, fixture.world.checkpoints);

    expect(await fixture.world.viewWorkflow(fixture.workflow.workflowInstanceId)).toMatchObject({
      status: 'blocked',
    });
    expect((await conversations.forWorkItem(fixture.workflow.workItemId))?.entries).toMatchObject([
      { body: '/changes please revise this' },
    ]);
  });

  it.each([
    {
      name: 'recorded producer survives a delivery account change',
      producer: 'agent-account',
      fallback: 'MAINTAINER',
      applied: true,
      reason: '',
    },
    {
      name: 'recorded producer cannot escape self-approval after an account change',
      producer: 'MAINTAINER',
      fallback: 'agent-account',
      applied: false,
      reason: 'artifact producer',
    },
    {
      name: 'issue author approves another account plan',
      producer: 'agent-account',
      fallback: undefined,
      applied: true,
      reason: '',
    },
    {
      name: 'producer cannot self-approve case-insensitively',
      producer: 'MAINTAINER',
      fallback: undefined,
      applied: false,
      reason: 'artifact producer',
    },
    {
      name: 'legacy Wake marker permits current delivery identity fallback',
      producer: undefined,
      fallback: 'agent-account',
      applied: true,
      reason: '',
    },
    {
      name: 'legacy producer cannot self-approve',
      producer: undefined,
      fallback: 'MAINTAINER',
      applied: false,
      reason: 'artifact producer',
    },
    {
      name: 'unattributed publication stays denied',
      producer: undefined,
      fallback: undefined,
      applied: false,
      reason: 'attribution is unknown',
    },
  ])('$name', async ({ producer, fallback, applied, reason }) => {
    const { world, workflow } = await waitingIssueWorkflow();
    await recordPlanPublication(world, workflow, producer);
    const unrelated = await world.createWork({ objective: 'Unrelated waiting work' });
    const otherWorkflow = await world.startWorkflow({
      workItemId: unrelated.workItemId,
      workflowName: workflowName('waiting-issue-approval'),
    });
    await world.acceptOutcome(
      otherWorkflow.workflowInstanceId,
      otherWorkflow.pendingActivation!.activationId,
      { kind: ActivityOutcomeKind.Done },
    );
    const automaticId = workflowInstanceId(workflow.workflowInstanceId + ':automatic');
    const automaticWait = await world.orchestration.start(
      {
        workflowInstanceId: automaticId,
        workItemId: workflow.workItemId,
        workflowName: workflowName('waiting-issue-approval'),
        orchestrationGroupId: workflow.orchestrationGroupId,
        parentWorkflowInstanceId: workflow.workflowInstanceId,
        watchId: 'automatic',
        triggerId: 'test-trigger',
        causalCycleId: 'test-cycle',
        requestId: automaticId,
      },
      {
        commandId: 'start-automatic-child',
        correlationId: 'start-automatic-child' as never,
        occurredAt: world.clock.now().toISOString(),
        actor: { kind: 'system', id: 'test' },
      },
    );
    await world.acceptOutcome(
      automaticWait.workflowInstanceId,
      automaticWait.pendingActivation!.activationId,
      { kind: ActivityOutcomeKind.Done },
    );
    await world.waitForSignal(automaticWait.workflowInstanceId, {
      signalKind: 'auto-only' as never,
      from: [{ kind: 'auto' }],
    });
    const conversations = createConversationService(world.journal);
    const translator = new InboundTranslator(world.journal, world.work, world.resources, {
      lookup: world.resourceLookup,
      orchestration: world.orchestration,
      conversations,
      conversationCapabilities: [ConversationSurfaceCapability.Review],
      ...(fallback === undefined ? {} : { authenticatedLogin: async () => fallback }),
    });
    await world.journal.appendToStream(githubStream, 0, [
      issueCommandEvent(
        world,
        '/approved',
        201,
        {
          source: ReviewerAuthorizationSource.ProviderPermission,
          permission: ProviderPermission.Write,
        },
        'maintainer',
      ),
    ]);
    await processInbound(translator, world.journal, world.checkpoints);
    await processInbound(
      createConversationCommandReactor(world.orchestration, {
        conversations,
        publish: async () => {},
      }),
      world.journal,
      world.checkpoints,
    );
    expect((await world.orchestration.get(workflow.workflowInstanceId))?.status).toBe(
      applied ? 'completed' : 'waiting',
    );
    expect((await conversations.forWorkItem(workflow.workItemId))?.entries.at(-1)?.body).toContain(
      applied ? 'Command applied.' : reason,
    );
    expect((await world.orchestration.get(automaticWait.workflowInstanceId))?.status).toBe(
      'waiting',
    );
    expect((await world.orchestration.get(otherWorkflow.workflowInstanceId))?.status).toBe(
      'waiting',
    );
  });

  it('denies an approval with no attributable artifact publication', async () => {
    const { world, workflow } = await waitingIssueWorkflow();
    const conversations = createConversationService(world.journal);
    const translator = new InboundTranslator(world.journal, world.work, world.resources, {
      lookup: world.resourceLookup,
      orchestration: world.orchestration,
      conversations,
      conversationCapabilities: [ConversationSurfaceCapability.Review],
      authenticatedLogin: async () => 'agent-account',
    });
    await world.journal.appendToStream(githubStream, 0, [
      issueCommandEvent(
        world,
        '/approved',
        202,
        {
          source: ReviewerAuthorizationSource.ProviderPermission,
          permission: ProviderPermission.Write,
        },
        'maintainer',
      ),
    ]);
    await processInbound(translator, world.journal, world.checkpoints);
    await processInbound(
      createConversationCommandReactor(world.orchestration, {
        conversations,
        publish: async () => {},
      }),
      world.journal,
      world.checkpoints,
    );
    expect((await world.orchestration.get(workflow.workflowInstanceId))?.status).toBe('waiting');
    expect((await conversations.forWorkItem(workflow.workItemId))?.entries.at(-1)?.body).toContain(
      'attribution is unknown',
    );
  });

  it.each([
    { author: 'MAINTAINER', applied: false, reason: 'PR author' },
    { author: 'agent-account', applied: true, reason: '' },
    { author: 'unknown-github-identity', applied: false, reason: 'attribution is unknown' },
  ])('uses the PR author for a PR gate ($author)', async ({ author, applied, reason }) => {
    const { world, workflow } = await waitingIssueWorkflow('pull-request');
    const conversations = createConversationService(world.journal);
    const translator = new InboundTranslator(world.journal, world.work, world.resources, {
      lookup: world.resourceLookup,
      orchestration: world.orchestration,
      conversations,
      conversationCapabilities: [ConversationSurfaceCapability.Review],
      authenticatedLogin: async () => 'different-publisher',
    });
    await world.journal.appendToStream(githubStream, 0, [
      issueCommandEvent(
        world,
        '/accepted',
        203,
        {
          source: ReviewerAuthorizationSource.ProviderPermission,
          permission: ProviderPermission.Write,
        },
        author,
      ),
    ]);
    await processInbound(translator, world.journal, world.checkpoints);
    await processInbound(
      createConversationCommandReactor(world.orchestration, {
        conversations,
        publish: async () => {},
      }),
      world.journal,
      world.checkpoints,
    );
    expect((await world.orchestration.get(workflow.workflowInstanceId))?.status).toBe(
      applied ? 'completed' : 'waiting',
    );
    expect((await conversations.forWorkItem(workflow.workItemId))?.entries.at(-1)?.body).toContain(
      applied ? 'Command applied.' : reason,
    );
  });

  it('denies conflicting producer attribution across publications of the same activation', async () => {
    const { world, workflow } = await waitingIssueWorkflow();
    await recordPlanPublication(world, workflow, 'first-agent');
    await recordPlanPublication(world, workflow, 'second-agent', 'second');
    const conversations = createConversationService(world.journal);
    const translator = new InboundTranslator(world.journal, world.work, world.resources, {
      lookup: world.resourceLookup,
      orchestration: world.orchestration,
      conversations,
      conversationCapabilities: [ConversationSurfaceCapability.Review],
      authenticatedLogin: async () => 'first-agent',
    });
    await world.journal.appendToStream(githubStream, 0, [
      issueCommandEvent(
        world,
        '/approved',
        204,
        {
          source: ReviewerAuthorizationSource.ProviderPermission,
          permission: ProviderPermission.Write,
        },
        'maintainer',
      ),
    ]);
    await processInbound(translator, world.journal, world.checkpoints);
    await processInbound(
      createConversationCommandReactor(world.orchestration, {
        conversations,
        publish: async () => {},
      }),
      world.journal,
      world.checkpoints,
    );
    expect((await conversations.forWorkItem(workflow.workItemId))?.entries.at(-1)?.body).toContain(
      'attribution is unknown or ambiguous',
    );
    expect((await world.orchestration.get(workflow.workflowInstanceId))?.status).toBe('waiting');
  });

  it('does not reuse approval attribution after /changes creates a new plan wait', async () => {
    const { world, workflow } = await waitingIssueWorkflow();
    await recordPlanPublication(world, workflow, 'agent-account');
    const conversations = createConversationService(world.journal);
    const translator = new InboundTranslator(world.journal, world.work, world.resources, {
      lookup: world.resourceLookup,
      orchestration: world.orchestration,
      conversations,
      conversationCapabilities: [ConversationSurfaceCapability.Review],
    });
    await world.journal.appendToStream(githubStream, 0, [
      issueCommandEvent(
        world,
        '/approved',
        205,
        {
          source: ReviewerAuthorizationSource.ProviderPermission,
          permission: ProviderPermission.Write,
        },
        'maintainer',
      ),
    ]);
    await processInbound(translator, world.journal, world.checkpoints);
    const context = {
      commandId: 'revise-before-approval',
      correlationId: 'revise-before-approval' as never,
      occurredAt: world.clock.now().toISOString(),
      actor: { kind: 'operator' as const, id: 'maintainer' },
    };
    await world.orchestration.applyConversationCommand(
      workflow.workItemId,
      {
        body: '/changes revise',
        actorId: 'maintainer',
        authorized: true,
        reviewAuthorized: false,
        capabilities: [ConversationSurfaceCapability.Review],
      },
      context,
    );
    const revised = await world.orchestration.get(workflow.workflowInstanceId);
    await world.acceptOutcome(
      workflow.workflowInstanceId,
      revised!.pendingActivation!.activationId,
      { kind: ActivityOutcomeKind.Done },
    );
    await processInbound(
      createConversationCommandReactor(world.orchestration, {
        conversations,
        publish: async () => {},
      }),
      world.journal,
      world.checkpoints,
    );
    expect((await conversations.forWorkItem(workflow.workItemId))?.entries.at(-1)?.body).toContain(
      'reviewed subject changed',
    );
    expect((await world.orchestration.get(workflow.workflowInstanceId))?.status).toBe('waiting');
  });

  it.each([
    { body: '/approved', producer: 'MAINTAINER', reason: 'artifact producer' },
    {
      body: '/approved\n<!-- wake:agent -->',
      producer: 'agent-account',
      reason: 'independent-review authority',
    },
  ])(
    'keeps configured-reviewer self-approval and Wake echo protections ($body)',
    async ({ body, producer, reason }) => {
      const { world, workflow } = await waitingIssueWorkflow();
      await recordPlanPublication(world, workflow, producer);
      const conversations = createConversationService(world.journal);
      const translator = new InboundTranslator(world.journal, world.work, world.resources, {
        lookup: world.resourceLookup,
        orchestration: world.orchestration,
        conversations,
        conversationCapabilities: [ConversationSurfaceCapability.Review],
      });
      await world.journal.appendToStream(githubStream, 0, [
        issueCommandEvent(
          world,
          body,
          206,
          {
            source: ReviewerAuthorizationSource.ConfiguredReviewer,
            reviewerId: 'maintainer',
          },
          'maintainer',
        ),
      ]);
      await processInbound(translator, world.journal, world.checkpoints);
      await processInbound(
        createConversationCommandReactor(world.orchestration, {
          conversations,
          publish: async () => {},
        }),
        world.journal,
        world.checkpoints,
      );
      expect((await world.orchestration.get(workflow.workflowInstanceId))?.status).toBe('waiting');
      expect(
        (await conversations.forWorkItem(workflow.workItemId))?.entries.at(-1)?.body,
      ).toContain(reason);
    },
  );

  it('requires provider authorization and treats /accepted as approval on an issue wait', async () => {
    const fixture = await waitingIssueWorkflow();
    await recordPlanPublication(fixture.world, fixture.workflow, 'agent-account');
    const apply = vi.spyOn(fixture.world.orchestration, 'applyConversationCommandWithFeedback');
    const conversations = createConversationService(fixture.world.journal);
    const translator = new InboundTranslator(
      fixture.world.journal,
      fixture.world.work,
      fixture.world.resources,
      {
        lookup: fixture.world.resourceLookup,
        orchestration: fixture.world.orchestration,
        conversations,
        conversationCapabilities: [ConversationSurfaceCapability.Review],
      },
    );
    const unauthorized = issueCommandEvent(
      fixture.world,
      '/approved',
      3,
      {
        source: ReviewerAuthorizationSource.ProviderPermission,
        permission: ProviderPermission.Read,
      },
      'maintainer',
    );
    await fixture.world.journal.appendToStream(githubStream, 0, [unauthorized]);
    await processInbound(translator, fixture.world.journal, fixture.world.checkpoints);
    await processConversationCommands(fixture.world);
    expect((await fixture.world.viewWorkflow(fixture.workflow.workflowInstanceId))?.status).toBe(
      'waiting',
    );

    const accepted = issueCommandEvent(fixture.world, '/accepted looks good', 4, {
      source: ReviewerAuthorizationSource.ProviderPermission,
      permission: ProviderPermission.Write,
    });
    await fixture.world.journal.appendToStream(githubStream, 1, [accepted]);
    await processInbound(translator, fixture.world.journal, fixture.world.checkpoints);
    await processConversationCommands(fixture.world);
    expect(apply).toHaveBeenLastCalledWith(
      fixture.workflow.workItemId,
      expect.objectContaining({ authorized: true }),
      expect.anything(),
    );
    await expect(apply.mock.results.at(-1)?.value).resolves.toEqual({ applied: true });
    expect((await fixture.world.viewWorkflow(fixture.workflow.workflowInstanceId))?.status).toBe(
      'completed',
    );
  });

  it('leaves a recorded command for the conversation processor', async () => {
    const fixture = await blockedIssueWorkflow();
    const translator = new InboundTranslator(
      fixture.world.journal,
      fixture.world.work,
      fixture.world.resources,
      {
        lookup: fixture.world.resourceLookup,
        orchestration: fixture.world.orchestration,
        conversations: createConversationService(fixture.world.journal),
        conversationCapabilities: [ConversationSurfaceCapability.Review],
      },
    );
    const event = issueCommandEvent(
      fixture.world,
      '/changes please revise',
      5,
      {
        source: ReviewerAuthorizationSource.ProviderPermission,
        permission: ProviderPermission.Write,
      },
      'maintainer',
    );
    await fixture.world.journal.appendToStream(githubStream, 0, [event]);

    await processInbound(translator, fixture.world.journal, fixture.world.checkpoints);
    expect((await fixture.world.viewWorkflow(fixture.workflow.workflowInstanceId))?.status).toBe(
      'blocked',
    );

    await processConversationCommands(fixture.world);
    expect((await fixture.world.viewWorkflow(fixture.workflow.workflowInstanceId))?.status).toBe(
      'active',
    );
  });

  it('gives an issue-author maintainer actionable retry feedback without approving blocked work', async () => {
    const { world, workflow } = await blockedIssueWorkflow();
    const context = {
      commandId: 'author-retry',
      correlationId: 'author-recovery' as never,
      occurredAt: world.clock.now().toISOString(),
      actor: { kind: 'operator' as const, id: 'maintainer' },
    };
    const input = {
      body: '/retry',
      actorId: 'maintainer',
      authorized: true,
      reviewAuthorized: false,
      capabilities: [ConversationSurfaceCapability.Operator],
    };
    expect(
      await world.orchestration.applyConversationCommandWithFeedback(
        workflow.workItemId,
        input,
        context,
      ),
    ).toMatchObject({ applied: false, reason: expect.stringContaining('/changes') });
    expect(
      await world.orchestration.applyConversationCommandWithFeedback(
        workflow.workItemId,
        { ...input, body: '/approved' },
        context,
      ),
    ).toMatchObject({ applied: false, reason: expect.stringContaining('Independent-review') });
    const resumeContext = { ...context, commandId: 'author-changes' };
    expect(
      await world.orchestration.applyConversationCommandWithFeedback(
        workflow.workItemId,
        { ...input, body: '/changes minimal diagnostic extension is authorized' },
        resumeContext,
      ),
    ).toEqual({ applied: true });
    expect(
      await world.orchestration.applyConversationCommandWithFeedback(
        workflow.workItemId,
        { ...input, body: '/changes minimal diagnostic extension is authorized' },
        resumeContext,
      ),
    ).toEqual({ applied: true });
    const updated = await world.orchestration.get(workflow.workflowInstanceId);
    expect(updated).toMatchObject({
      status: 'active',
      acceptedSignalIds: [],
      retryCounts: workflow.retryCounts,
      pendingActivation: { ordinal: 2 },
    });
  });

  it.each(['frozen', 'cancelled', 'deleted'] as const)(
    'does not continue %s work through a command or plain-reply recovery',
    async (state) => {
      const { world, workflow } = await blockedIssueWorkflow();
      const context = {
        commandId: 'work-stop-' + state,
        correlationId: 'stopped-work' as never,
        occurredAt: world.clock.now().toISOString(),
        actor: { kind: 'operator' as const, id: 'maintainer' },
      };
      if (state === 'frozen') await world.work.freeze(workflow.workItemId, context);
      if (state === 'cancelled') await world.work.cancel(workflow.workItemId, 'stop', context);
      if (state === 'deleted') await world.work.delete(workflow.workItemId, context);
      expect(
        await world.orchestration.applyConversationCommandWithFeedback(
          workflow.workItemId,
          {
            body: '/changes authorized instructions',
            actorId: 'maintainer',
            authorized: true,
            reviewAuthorized: false,
            capabilities: [ConversationSurfaceCapability.Operator],
          },
          { ...context, commandId: 'stopped-command' },
        ),
      ).toMatchObject({ applied: false });
      const before = await world.orchestration.get(workflow.workflowInstanceId);
      await world.orchestration.resumeBlockedStageForChanges(workflow.workflowInstanceId, {
        ...context,
        commandId: 'stopped-reply',
      });
      expect(await world.orchestration.get(workflow.workflowInstanceId)).toEqual(before);
    },
  );

  it('records and publishes actionable command feedback once through durable delivery', async () => {
    const { world, workflow } = await blockedIssueWorkflow();
    const conversations = createConversationService(world.journal);
    const translator = new InboundTranslator(world.journal, world.work, world.resources, {
      lookup: world.resourceLookup,
      conversations,
      conversationCapabilities: [ConversationSurfaceCapability.Review],
    });
    await world.journal.appendToStream(githubStream, 0, [
      issueCommandEvent(
        world,
        '/retry',
        8,
        {
          source: ReviewerAuthorizationSource.ProviderPermission,
          permission: ProviderPermission.Maintain,
        },
        'maintainer',
      ),
    ]);
    await processInbound(translator, world.journal, world.checkpoints);
    const reactor = createConversationCommandReactor(world.orchestration, {
      conversations,
      publish: async (event, body, context) => {
        if (event.entry.origin.kind !== 'external') throw new Error('Expected external command');
        const input = {
          journal: world.journal,
          orchestration: world.orchestration,
          workItemId: workflow.workItemId,
          resourceId: event.entry.origin.resourceId,
          body,
          context,
        };
        await publishConversationCommandFeedback(input);
        await publishConversationCommandFeedback(input);
      },
    });
    await processInbound(reactor, world.journal, world.checkpoints);
    const conversation = await conversations.forWorkItem(workflow.workItemId);
    expect(conversation?.entries.at(-1)?.body).toContain('/changes');
    const intents = await world.events(DeliveryIntentEventType.ReplyPublishRequested);
    expect(intents).toHaveLength(1);
    expect(intents[0]?.event.payload).toMatchObject({
      body: expect.stringContaining('Command not applied: No retry-eligible failed stage'),
    });
    expect((await world.orchestration.get(workflow.workflowInstanceId))?.status).toBe('blocked');
  });

  it.each([true, false])(
    'keeps failed-stage retry separate from continuation (review authority=%s)',
    async (reviewAuthorized) => {
      const { world, workflow } = await blockedIssueWorkflow(ActivityOutcomeKind.Failed);
      const context = {
        commandId: 'failed-changes',
        correlationId: 'failed-recovery' as never,
        occurredAt: world.clock.now().toISOString(),
        actor: { kind: 'operator' as const, id: 'maintainer' },
      };
      const input = {
        body: '/changes please continue',
        actorId: 'maintainer',
        authorized: true,
        reviewAuthorized,
        capabilities: [ConversationSurfaceCapability.Operator],
      };
      expect(
        await world.orchestration.applyConversationCommandWithFeedback(
          workflow.workItemId,
          input,
          context,
        ),
      ).toMatchObject({ applied: false, reason: expect.stringContaining('/retry') });
      expect(
        await world.orchestration.applyConversationCommandWithFeedback(
          workflow.workItemId,
          { ...input, body: '/retry' },
          { ...context, commandId: 'failed-retry' },
        ),
      ).toEqual({ applied: true });
      expect(await world.orchestration.get(workflow.workflowInstanceId)).toMatchObject({
        status: 'active',
        pendingActivation: { ordinal: 2 },
        acceptedSignalIds: [],
      });
    },
  );

  it.each([true, false])(
    'separates review rejection evidence from work-control continuation at an agent wait (review authority=%s)',
    async (reviewAuthorized) => {
      const { world, workflow } = await waitingIssueWorkflow();
      const context = {
        commandId: 'waiting-changes',
        correlationId: 'waiting-recovery' as never,
        occurredAt: world.clock.now().toISOString(),
        actor: { kind: 'operator' as const, id: 'maintainer' },
      };
      expect(
        await world.orchestration.applyConversationCommandWithFeedback(
          workflow.workItemId,
          {
            body: '/changes please revise',
            actorId: 'maintainer',
            authorized: true,
            reviewAuthorized,
            capabilities: [ConversationSurfaceCapability.Review],
          },
          context,
        ),
      ).toEqual({ applied: true });
      expect(await world.orchestration.get(workflow.workflowInstanceId)).toMatchObject({
        status: 'active',
        acceptedSignalIds: reviewAuthorized ? [context.commandId] : [],
        pendingActivation: { ordinal: 2 },
      });
    },
  );

  it('does not infer independent-review authority from a new work-control command input', async () => {
    const { world, workflow } = await waitingIssueWorkflow();
    expect(
      await world.orchestration.applyConversationCommandWithFeedback(
        workflow.workItemId,
        {
          body: '/approved',
          actorId: 'maintainer',
          authorized: true,
          capabilities: [ConversationSurfaceCapability.Operator],
        },
        {
          commandId: 'control-is-not-review',
          correlationId: 'control-is-not-review' as never,
          occurredAt: world.clock.now().toISOString(),
          actor: { kind: 'operator', id: 'maintainer' },
        },
      ),
    ).toMatchObject({
      applied: false,
      reason: expect.stringContaining('Independent-review authority'),
    });
    expect((await world.orchestration.get(workflow.workflowInstanceId))?.status).toBe('waiting');
  });

  it('reuses a rejected command receipt when publication retries after the workflow changes', async () => {
    const { world, workflow } = await blockedIssueWorkflow();
    const conversations = createConversationService(world.journal);
    const translator = new InboundTranslator(world.journal, world.work, world.resources, {
      lookup: world.resourceLookup,
      conversations,
      conversationCapabilities: [ConversationSurfaceCapability.Review],
    });
    await world.journal.appendToStream(githubStream, 0, [
      issueCommandEvent(
        world,
        '/retry',
        9,
        {
          source: ReviewerAuthorizationSource.ProviderPermission,
          permission: ProviderPermission.Maintain,
        },
        'maintainer',
      ),
    ]);
    await processInbound(translator, world.journal, world.checkpoints);
    let attempts = 0;
    const reactor = createConversationCommandReactor(world.orchestration, {
      conversations,
      publish: async (event, body, context) => {
        if (++attempts === 1) throw new Error('feedback publication unavailable');
        if (event.entry.origin.kind !== 'external') throw new Error('Expected external command');
        await publishConversationCommandFeedback({
          journal: world.journal,
          orchestration: world.orchestration,
          workItemId: workflow.workItemId,
          resourceId: event.entry.origin.resourceId,
          body,
          context,
        });
      },
    });
    await expect(processInbound(reactor, world.journal, world.checkpoints)).rejects.toThrow(
      'feedback publication unavailable',
    );
    const context = {
      commandId: 'separate-recovery',
      correlationId: 'separate-recovery' as never,
      occurredAt: world.clock.now().toISOString(),
      actor: { kind: 'operator' as const, id: 'maintainer' },
    };
    const resumed = await world.orchestration.resumeBlockedStageForChanges(
      workflow.workflowInstanceId,
      context,
    );
    await world.acceptOutcome(
      workflow.workflowInstanceId,
      resumed!.pendingActivation!.activationId,
      { kind: ActivityOutcomeKind.Failed },
    );
    const beforeReplay = await world.orchestration.get(workflow.workflowInstanceId);
    await processInbound(reactor, world.journal, world.checkpoints);
    expect(await world.orchestration.get(workflow.workflowInstanceId)).toEqual(beforeReplay);
    expect(attempts).toBe(2);
    const replies = await world.events(DeliveryIntentEventType.ReplyPublishRequested);
    expect(replies).toHaveLength(1);
    expect(replies[0]?.event.payload).toMatchObject({
      body: expect.stringContaining('Command not applied: No retry-eligible failed stage'),
    });
  });

  it('keeps successful command receipts quiet on initial handling and replay after work is frozen', async () => {
    const { world, workflow } = await blockedIssueWorkflow();
    const conversations = createConversationService(world.journal);
    const translator = new InboundTranslator(world.journal, world.work, world.resources, {
      lookup: world.resourceLookup,
      conversations,
      conversationCapabilities: [ConversationSurfaceCapability.Review],
    });
    await world.journal.appendToStream(githubStream, 0, [
      issueCommandEvent(
        world,
        '/changes Please continue.',
        12,
        {
          source: ReviewerAuthorizationSource.ProviderPermission,
          permission: ProviderPermission.Maintain,
        },
        'maintainer',
      ),
    ]);
    await processInbound(translator, world.journal, world.checkpoints);
    const publish = vi.fn(async () => {});
    const reactor = createConversationCommandReactor(world.orchestration, {
      conversations,
      publish,
    });
    await processInbound(reactor, world.journal, world.checkpoints);
    expect((await world.orchestration.get(workflow.workflowInstanceId))?.status).toBe('active');
    const history = await conversations.forWorkItem(workflow.workItemId);
    expect(history?.entries.at(-1)?.body).toBe('Command applied.');
    expect(publish).not.toHaveBeenCalled();
    await world.work.freeze(workflow.workItemId, {
      commandId: 'freeze-before-receipt-replay',
      correlationId: 'freeze-before-receipt-replay' as never,
      occurredAt: world.clock.now().toISOString(),
      actor: { kind: 'operator', id: 'maintainer' },
    });
    const beforeReplay = await world.orchestration.get(workflow.workflowInstanceId);
    await processInbound(reactor, world.journal, new InMemoryCheckpointStore());
    expect(await world.orchestration.get(workflow.workflowInstanceId)).toEqual(beforeReplay);
    expect(await conversations.forWorkItem(workflow.workItemId)).toEqual(history);
    expect(publish).not.toHaveBeenCalled();
    expect(await world.events(DeliveryIntentEventType.ReplyPublishRequested)).toHaveLength(0);
  });

  it('preserves a successful continuation receipt after work is frozen without reactivating it', async () => {
    const { world, workflow } = await blockedIssueWorkflow();
    const context = {
      commandId: 'continued-before-freeze',
      correlationId: 'continued-before-freeze' as never,
      occurredAt: world.clock.now().toISOString(),
      actor: { kind: 'operator' as const, id: 'maintainer' },
    };
    const input = {
      body: '/changes authorized instructions',
      actorId: 'maintainer',
      authorized: true,
      reviewAuthorized: false,
      capabilities: [ConversationSurfaceCapability.Operator],
    };
    expect(
      await world.orchestration.applyConversationCommandWithFeedback(
        workflow.workItemId,
        input,
        context,
      ),
    ).toEqual({ applied: true });
    await world.work.freeze(workflow.workItemId, {
      ...context,
      commandId: 'freeze-after-continue',
    });
    const beforeReplay = await world.orchestration.get(workflow.workflowInstanceId);
    expect(
      await world.orchestration.applyConversationCommandWithFeedback(
        workflow.workItemId,
        input,
        context,
      ),
    ).toEqual({ applied: true });
    expect(await world.orchestration.get(workflow.workflowInstanceId)).toEqual(beforeReplay);
  });

  it("does not re-run an author maintainer's successful review wait from a casual plain comment", async () => {
    const { world, workflow } = await waitingIssueWorkflow();
    const before = await world.orchestration.get(workflow.workflowInstanceId);
    const translator = new InboundTranslator(world.journal, world.work, world.resources, {
      lookup: world.resourceLookup,
      conversations: createConversationService(world.journal),
      conversationCapabilities: [ConversationSurfaceCapability.Review],
    });
    await world.journal.appendToStream(githubStream, 0, [
      issueCommandEvent(
        world,
        'Thanks for the update.',
        10,
        {
          source: ReviewerAuthorizationSource.ProviderPermission,
          permission: ProviderPermission.Maintain,
        },
        'maintainer',
      ),
    ]);
    await processInbound(translator, world.journal, world.checkpoints);
    await processConversationCommands(world);
    expect(await world.orchestration.get(workflow.workflowInstanceId)).toEqual(before);
  });

  it('records an untrusted command denial without publishing a public bot reply', async () => {
    const { world, workflow } = await blockedIssueWorkflow();
    const conversations = createConversationService(world.journal);
    const translator = new InboundTranslator(world.journal, world.work, world.resources, {
      lookup: world.resourceLookup,
      conversations,
      conversationCapabilities: [ConversationSurfaceCapability.Review],
    });
    await world.journal.appendToStream(githubStream, 0, [
      issueCommandEvent(world, '/changes Please continue.', 11, {
        source: ReviewerAuthorizationSource.None,
      }),
    ]);
    await processInbound(translator, world.journal, world.checkpoints);
    const publish = vi.fn(async () => {});
    await processInbound(
      createConversationCommandReactor(world.orchestration, { conversations, publish }),
      world.journal,
      world.checkpoints,
    );
    expect(publish).not.toHaveBeenCalled();
    expect((await conversations.forWorkItem(workflow.workItemId))?.entries.at(-1)?.body).toContain(
      'Verified repository write',
    );
    expect((await world.orchestration.get(workflow.workflowInstanceId))?.status).toBe('blocked');
  });

  it('explains missing work-control authority to a review-only actor requesting continuation', async () => {
    const { world, workflow } = await blockedIssueWorkflow();
    const context = {
      commandId: 'review-only-changes',
      correlationId: 'review-only-changes' as never,
      occurredAt: world.clock.now().toISOString(),
      actor: { kind: 'operator' as const, id: 'configured-reviewer' },
    };
    const input = {
      body: '/changes Continue with these instructions.',
      actorId: 'configured-reviewer',
      authorized: false,
      reviewAuthorized: true,
      capabilities: [ConversationSurfaceCapability.Review],
    };
    expect(
      await world.orchestration.applyConversationCommandWithFeedback(
        workflow.workItemId,
        input,
        context,
      ),
    ).toMatchObject({
      applied: false,
      reason: expect.stringContaining('Continuing blocked work requires verified repository'),
    });
    expect(
      await world.orchestration.applyConversationCommandWithFeedback(
        workflow.workItemId,
        { ...input, continuation: true },
        context,
      ),
    ).toMatchObject({
      applied: false,
      reason: 'Continuation requires verified work-control authority.',
    });
    expect((await world.orchestration.get(workflow.workflowInstanceId))?.status).toBe('blocked');
  });

  it('records an unverified delivery marker as external feedback rather than agent publication', async () => {
    const fixture = await blockedIssueWorkflow();
    const conversations = createConversationService(fixture.world.journal);
    const conversationId = conversationIdForWorkItem(fixture.workflow.workItemId);
    const context = {
      commandId: 'conversation-echo',
      correlationId: 'conversation-echo' as never,
      occurredAt: fixture.world.clock.now().toISOString(),
      actor: { kind: 'system' as const, id: 'test' },
    };
    await conversations.createForWorkItem(fixture.workflow.workItemId, context);
    await conversations.record(
      {
        conversationId,
        entryId: 'agent-run-1',
        body: 'I need the latest commit.',
        origin: { kind: 'agent', actorId: 'wake', runId: 'run-1', stage: 'refine' },
      },
      context,
    );
    const translator = new InboundTranslator(
      fixture.world.journal,
      fixture.world.work,
      fixture.world.resources,
      {
        lookup: fixture.world.resourceLookup,
        orchestration: fixture.world.orchestration,
        pullRequests: fixture.world.pullRequests,
        conversations,
      },
    );
    const event = createEventData({
      eventId: 'github:issue-comment:atolis-hq/wake#583:987',
      eventType: GitHubEventType.CommentObserved,
      occurredAt: fixture.world.clock.now().toISOString(),
      correlationId: 'github:atolis-hq/wake#583',
      causationId: 'github:issue-comment:987',
      actor: { kind: 'integration', id: 'github' },
      source: { kind: 'adapter', id: 'github' },
      payload: {
        reviewKind: 'issue',
        externalKey: 'atolis-hq/wake#583',
        body: 'I need the latest commit.\n<!-- wake:delivery:agent-run-1 -->',
        revision: fixture.world.clock.now().toISOString(),
        actor: { id: 'wake-bot', kind: 'bot' },
        raw: { id: 987 },
      },
    });
    await fixture.world.journal.appendToStream(githubStream, 0, [event]);

    await processInbound(translator, fixture.world.journal, fixture.world.checkpoints);

    const entries = (await conversations.forWorkItem(fixture.workflow.workItemId))?.entries;
    expect(entries).toHaveLength(2);
    expect(entries?.[1]).toMatchObject({
      body: 'I need the latest commit.\n<!-- wake:delivery:agent-run-1 -->',
      origin: { kind: 'external', actorId: 'wake-bot', messageId: '987' },
      representations: [],
    });
  });

  it('creates a missing conversation before recording a correlated inbound comment', async () => {
    const fixture = await blockedIssueWorkflow();
    const conversations = createConversationService(fixture.world.journal);
    const translator = new InboundTranslator(
      fixture.world.journal,
      fixture.world.work,
      fixture.world.resources,
      {
        lookup: fixture.world.resourceLookup,
        orchestration: fixture.world.orchestration,
        pullRequests: fixture.world.pullRequests,
        conversations,
      },
    );
    const event = createEventData({
      eventId: 'github:issue-comment:atolis-hq/wake#583:988',
      eventType: GitHubEventType.CommentObserved,
      occurredAt: fixture.world.clock.now().toISOString(),
      correlationId: 'github:atolis-hq/wake#583',
      causationId: 'github:issue-comment:988',
      actor: { kind: 'integration', id: 'github' },
      source: { kind: 'adapter', id: 'github' },
      payload: {
        reviewKind: 'issue',
        externalKey: 'atolis-hq/wake#583',
        body: 'Please continue.',
        revision: fixture.world.clock.now().toISOString(),
        location: { path: 'src/current.ts', line: 41, side: 'RIGHT' },
        actor: { id: 'maintainer', kind: 'human' },
        raw: { id: 988 },
      },
    });
    await fixture.world.journal.appendToStream(githubStream, 0, [event]);

    await processInbound(translator, fixture.world.journal, fixture.world.checkpoints);

    expect((await conversations.forWorkItem(fixture.workflow.workItemId))?.entries).toMatchObject([
      {
        entryId: event.eventId,
        body: 'Please continue.',
        origin: { location: { path: 'src/current.ts', line: 41, side: 'RIGHT' } },
      },
    ]);

    const updated = createEventData({
      ...event,
      eventId: 'github:issue-comment:atolis-hq/wake#583:988:updated',
      occurredAt: '2026-08-18T00:00:00.000Z',
      payload: { ...event.payload, body: 'Please continue with the updated plan.' },
    });
    await fixture.world.journal.appendToStream(githubStream, 1, [updated]);

    await processInbound(translator, fixture.world.journal, fixture.world.checkpoints);

    expect((await conversations.forWorkItem(fixture.workflow.workItemId))?.entries).toMatchObject([
      {
        entryId: event.eventId,
        body: 'Please continue with the updated plan.',
        revisions: [
          { body: 'Please continue.' },
          { body: 'Please continue with the updated plan.' },
        ],
      },
    ]);
  });

  it('defers canonical recording without applying an inbound workflow signal', async () => {
    const fixture = await blockedIssueWorkflow();
    const translator = new InboundTranslator(
      fixture.world.journal,
      fixture.world.work,
      fixture.world.resources,
      {
        lookup: fixture.world.resourceLookup,
        orchestration: fixture.world.orchestration,
        pullRequests: fixture.world.pullRequests,
        conversations: {
          createForWorkItem: async () => Promise.reject(new Error('conversation unavailable')),
        } as never,
      },
    );
    const event = createEventData({
      eventId: 'github:issue-comment:atolis-hq/wake#583:989',
      eventType: GitHubEventType.CommentObserved,
      occurredAt: fixture.world.clock.now().toISOString(),
      correlationId: 'github:atolis-hq/wake#583',
      causationId: 'github:issue-comment:989',
      actor: { kind: 'integration', id: 'github' },
      source: { kind: 'adapter', id: 'github' },
      payload: {
        reviewKind: 'issue',
        externalKey: 'atolis-hq/wake#583',
        body: 'The missing context is in the latest commit.',
        revision: fixture.world.clock.now().toISOString(),
        actor: { id: 'maintainer', kind: 'human' },
        raw: { id: 989 },
      },
    });
    const [observed] = await fixture.world.journal.appendToStream(githubStream, 0, [event]);
    if (observed === undefined) throw new Error('Expected comment observation');

    await processInbound(translator, fixture.world.journal, fixture.world.checkpoints);

    expect(await fixture.world.viewWorkflow(fixture.workflow.workflowInstanceId)).toMatchObject({
      status: 'blocked',
      currentStage: 'refine',
    });
    await expect(
      fixture.world.checkpoints.load('reactor:integration.github.inbound'),
    ).resolves.toBe(observed.globalPosition);
    expect(
      (await fixture.world.events(GitHubEventType.ConversationRecordDeferred)).map(
        (event) => event.event.payload,
      ),
    ).toContainEqual({ adapter: BuiltInAdapterId.GitHub, sourceEventId: event.eventId });
  });

  it('does not run provider recovery before each processor batch', async () => {
    const fixture = await blockedIssueWorkflow();
    const translator = new InboundTranslator(
      fixture.world.journal,
      fixture.world.work,
      fixture.world.resources,
      {
        lookup: fixture.world.resourceLookup,
        orchestration: fixture.world.orchestration,
        pullRequests: fixture.world.pullRequests,
        conversations: createConversationService(fixture.world.journal),
      },
    );
    const readStream = vi.spyOn(fixture.world.journal, 'readStream');
    const retryCorrelations = vi.spyOn(fixture.world.resources, 'retryPendingWorkCorrelations');

    await processInbound(translator, fixture.world.journal, fixture.world.checkpoints);
    readStream.mockClear();
    await processInbound(translator, fixture.world.journal, fixture.world.checkpoints);

    expect(retryCorrelations).not.toHaveBeenCalled();
    expect(
      readStream.mock.calls.filter(
        ([stream]) => stream.kind === 'integration' && stream.id === BuiltInAdapterId.GitHub,
      ),
    ).toHaveLength(0);
    await translator.reconciler.reconcileOnce();
    expect(retryCorrelations).toHaveBeenCalledOnce();
  });

  it('recovers deferred canonical recording without replaying inbound workflow signals', async () => {
    const fixture = await blockedIssueWorkflow();
    const conversations = createConversationService(fixture.world.journal);
    const record = vi
      .spyOn(conversations, 'record')
      .mockRejectedValueOnce(new Error('conversation temporarily unavailable'));
    const translator = new InboundTranslator(
      fixture.world.journal,
      fixture.world.work,
      fixture.world.resources,
      {
        lookup: fixture.world.resourceLookup,
        orchestration: fixture.world.orchestration,
        pullRequests: fixture.world.pullRequests,
        conversations,
      },
    );
    const event = createEventData({
      eventId: 'github:issue-comment:atolis-hq/wake#583:990',
      eventType: GitHubEventType.CommentObserved,
      occurredAt: fixture.world.clock.now().toISOString(),
      correlationId: 'github:atolis-hq/wake#583',
      causationId: 'github:issue-comment:990',
      actor: { kind: 'integration', id: 'github' },
      source: { kind: 'adapter', id: 'github' },
      payload: {
        reviewKind: 'issue',
        externalKey: 'atolis-hq/wake#583',
        body: 'Please include the missing migration note.',
        revision: fixture.world.clock.now().toISOString(),
        actor: { id: 'maintainer', kind: 'human' },
        raw: { id: 990 },
      },
    });
    await fixture.world.journal.appendToStream(githubStream, 0, [event]);

    await processInbound(translator, fixture.world.journal, fixture.world.checkpoints);
    record.mockRestore();
    await translator.reconciler.reconcileOnce();

    expect((await conversations.forWorkItem(fixture.workflow.workItemId))?.entries).toMatchObject([
      { entryId: event.eventId, body: 'Please include the missing migration note.' },
    ]);
    expect(
      (await fixture.world.events(GitHubEventType.ConversationRecordRecovered)).map(
        (recovered) => recovered.event.payload,
      ),
    ).toContainEqual({ adapter: BuiltInAdapterId.GitHub, sourceEventId: event.eventId });
    expect(await fixture.world.events('orchestration.operator-retry-requested')).toHaveLength(0);
  });
});

describe('InboundTranslator conclusion', () => {
  it('closes the work item when a re-observed issue carries a Completed outcome', async () => {
    const clock = new FakeClock();
    const journal = new InMemoryEventJournal(clock);
    const { resources, lookup } = createTestResourceServices(journal);
    const work = createWorkService(journal);
    const checkpoints = new InMemoryCheckpointStore();
    const { orchestration, routing } = createTestIntakeRouting(journal, work);
    const calls: { method: 'closeWork' | 'cancelWork'; reason: string }[] = [];
    const conclusion = {
      async closeWork(workItemId: string, reason: string) {
        calls.push({ method: 'closeWork', reason });
        return work.get(workItemId as never) as never;
      },
      async cancelWork(workItemId: string, reason: string) {
        calls.push({ method: 'cancelWork', reason });
        return work.get(workItemId as never) as never;
      },
    };
    const translator = new InboundTranslator(journal, work, resources, {
      lookup,
      orchestration,
      routing,
      conclusion,
    });

    const open = createEventData({
      eventId: 'github:issue:owner/repo#9:v1',
      eventType: 'integration.github.work-observed',
      occurredAt: clock.now().toISOString(),
      correlationId: 'github:owner/repo#9',
      causationId: 'github:owner/repo#9:v1',
      actor: { kind: 'integration', id: 'github' },
      source: { kind: 'adapter', id: 'github' },
      payload: { ...observation(), externalKey: 'owner/repo#9', revision: 'v1' },
    });
    await journal.appendToStream(githubStream, 0, [open]);
    await processInbound(translator, journal, checkpoints);

    const closed = createEventData({
      eventId: 'github:issue:owner/repo#9:v2',
      eventType: 'integration.github.work-observed',
      occurredAt: clock.now().toISOString(),
      correlationId: 'github:owner/repo#9',
      causationId: 'github:owner/repo#9:v2',
      actor: { kind: 'integration', id: 'github' },
      source: { kind: 'adapter', id: 'github' },
      payload: {
        ...observation(),
        externalKey: 'owner/repo#9',
        revision: 'v2',
        state: 'closed',
        outcome: 'completed',
      },
    });
    await journal.appendToStream(githubStream, (await journal.readStream(githubStream)).length, [
      closed,
    ]);
    await processInbound(translator, journal, checkpoints);

    expect(calls).toEqual([
      { method: 'closeWork', reason: expect.stringContaining('owner/repo#9') },
    ]);
  });

  it('cancels the work item when a re-observed issue carries a Cancelled outcome', async () => {
    const clock = new FakeClock();
    const journal = new InMemoryEventJournal(clock);
    const { resources, lookup } = createTestResourceServices(journal);
    const work = createWorkService(journal);
    const checkpoints = new InMemoryCheckpointStore();
    const { orchestration, routing } = createTestIntakeRouting(journal, work);
    const calls: { method: 'closeWork' | 'cancelWork'; reason: string }[] = [];
    const conclusion = {
      async closeWork(workItemId: string, reason: string) {
        calls.push({ method: 'closeWork', reason });
        return work.get(workItemId as never) as never;
      },
      async cancelWork(workItemId: string, reason: string) {
        calls.push({ method: 'cancelWork', reason });
        return work.get(workItemId as never) as never;
      },
    };
    const translator = new InboundTranslator(journal, work, resources, {
      lookup,
      orchestration,
      routing,
      conclusion,
    });

    const open = createEventData({
      eventId: 'github:issue:owner/repo#10:v1',
      eventType: 'integration.github.work-observed',
      occurredAt: clock.now().toISOString(),
      correlationId: 'github:owner/repo#10',
      causationId: 'github:owner/repo#10:v1',
      actor: { kind: 'integration', id: 'github' },
      source: { kind: 'adapter', id: 'github' },
      payload: { ...observation(), externalKey: 'owner/repo#10', revision: 'v1' },
    });
    await journal.appendToStream(githubStream, 0, [open]);
    await processInbound(translator, journal, checkpoints);

    const closed = createEventData({
      eventId: 'github:issue:owner/repo#10:v2',
      eventType: 'integration.github.work-observed',
      occurredAt: clock.now().toISOString(),
      correlationId: 'github:owner/repo#10',
      causationId: 'github:owner/repo#10:v2',
      actor: { kind: 'integration', id: 'github' },
      source: { kind: 'adapter', id: 'github' },
      payload: {
        ...observation(),
        externalKey: 'owner/repo#10',
        revision: 'v2',
        state: 'closed',
        outcome: 'cancelled',
      },
    });
    await journal.appendToStream(githubStream, (await journal.readStream(githubStream)).length, [
      closed,
    ]);
    await processInbound(translator, journal, checkpoints);

    expect(calls).toEqual([
      { method: 'cancelWork', reason: expect.stringContaining('owner/repo#10') },
    ]);
  });
});

function observation(): ExternalWorkObservedPayload {
  return {
    externalKey: 'owner/repo#7',
    kind: 'issue',
    title: 'Improve intake',
    body: 'Body',
    state: 'open',
    revision: 'abc123',
    actor: { id: 'octocat', kind: 'human' },
    raw: { 'private-provider-field': true },
  };
}

async function processInbound(
  translator: { readonly processor: EventProcessor },
  journal: EventJournal,
  checkpoints: CheckpointStore,
) {
  return new EventProcessorHost(
    journal,
    checkpoints,
    createInMemoryProcessorRunSerialiser(),
    new FakeClock(),
  ).runOnce(translator.processor);
}

async function processConversationCommands(world: TestWorld) {
  return processInbound(
    createConversationCommandReactor(world.orchestration),
    world.journal,
    world.checkpoints,
  );
}

async function waitingWatchGate() {
  const world = new TestWorld();
  world.registerActivity(testActivity('parent-work'));
  world.registerActivity(testActivity('pr-review'));
  world.configureWorkflow('pr-review', {
    stages: {
      review: {
        activity: 'pr-review',
        with: {},
        on: { done: { then: 'done', concludesWork: false } },
      },
    },
  });
  world.configureWorkflow('parent', {
    stages: {
      work: {
        activity: 'parent-work',
        with: {},
        on: { done: { then: 'done', concludesWork: false, watchGates: ['pr-review'] } },
      },
    },
    watches: [
      {
        id: 'pr-review',
        while: { stages: ['work'], statuses: ['waiting'] },
        on: { events: ['pr-review.requested'] },
        workflow: 'pr-review',
        maxPerGroup: 1,
      },
    ],
  });
  const work = await world.createWork({ objective: 'inbound verdict' });
  const parent = await world.startWorkflow({
    workItemId: work.workItemId,
    workflowName: workflowName('parent'),
  });
  await world.advance(work.workItemId);
  await world.advance(work.workItemId);
  await world.triggerWatch('pr-review.requested', 'pr-review-trigger');
  await world.advance(work.workItemId);
  await world.advance(work.workItemId);
  const child = (await world.orchestration.listAll()).find(
    (workflow) => workflow.parentWorkflowInstanceId === parent.workflowInstanceId,
  );
  if (child === undefined) throw new Error('Expected a watch child workflow');
  const run = (await world.viewRuns()).find(
    (candidate) => candidate.workflowInstanceId === child.workflowInstanceId,
  );
  if (run === undefined) throw new Error('Expected a real child run');
  return { world, parent, run };
}

async function blockedIssueWorkflow(
  outcome:
    | typeof ActivityOutcomeKind.Blocked
    | typeof ActivityOutcomeKind.Failed = ActivityOutcomeKind.Blocked,
) {
  const world = new TestWorld();
  world.registerActivity({
    name: activityName('agent'),
    inputSchema: z.object({}).strict(),
    outcomeSchema: z
      .object({
        kind: z.enum([
          ActivityOutcomeKind.Done,
          ActivityOutcomeKind.Blocked,
          ActivityOutcomeKind.Failed,
        ]),
      })
      .strict(),
    outcomeKinds: [
      ActivityOutcomeKind.Done,
      ActivityOutcomeKind.Blocked,
      ActivityOutcomeKind.Failed,
    ],
    resources: [],
    executionKind: 'deterministic',
    handler: {
      async execute() {
        return { kind: ActivityOutcomeKind.Done } as const;
      },
    },
  });
  world.configureWorkflow('blocked-issue-reply', {
    stages: {
      refine: { activity: 'agent', with: {}, on: { done: { then: 'done', concludesWork: false } } },
    },
  });
  const work = await world.createWork({ objective: 'resume blocked agent work' });
  const resource = await world.discoverResource({
    resourceId: `resource-${'0'.repeat(25)}3` as never,
    kind: resourceKind('issue'),
    externalKey: { adapter: 'github', key: 'atolis-hq/wake#583' },
    capabilities: [resourceCapability('commentable')],
  });
  await world.resources.correlate(resource.resourceId, work.workItemId, 'primary', {
    commandId: 'correlate-blocked-issue',
    correlationId: 'blocked-issue-reply' as never,
    occurredAt: world.clock.now().toISOString(),
    actor: { kind: 'system', id: 'test' },
  });
  const workflow = await world.startWorkflow({
    workItemId: work.workItemId,
    workflowName: workflowName('blocked-issue-reply'),
  });
  await world.acceptOutcome(workflow.workflowInstanceId, workflow.pendingActivation!.activationId, {
    kind: outcome,
  });
  return { world, workflow };
}

async function waitingIssueWorkflow(kind = 'issue') {
  const world = new TestWorld();
  world.registerActivity({
    name: activityName('agent'),
    inputSchema: z.object({}).strict(),
    outcomeSchema: z.object({ kind: z.literal(ActivityOutcomeKind.Done) }).strict(),
    outcomeKinds: [ActivityOutcomeKind.Done],
    resources: [],
    executionKind: 'deterministic',
    handler: {
      async execute() {
        return { kind: ActivityOutcomeKind.Done } as const;
      },
    },
  });
  world.configureWorkflow('waiting-issue-approval', {
    stages: {
      review: {
        activity: 'agent',
        with: {},
        on: {
          done: {
            then: 'done',
            concludesWork: false,
            await: { signal: 'approved', from: ['human'] },
          },
        },
      },
    },
  });
  const work = await world.createWork({ objective: 'await issue approval' });
  const resource = await world.discoverResource({
    resourceId: `resource-${'0'.repeat(25)}4` as never,
    kind: resourceKind(kind),
    externalKey: { adapter: 'github', key: 'atolis-hq/wake#583' },
    capabilities: [resourceCapability('commentable')],
  });
  await world.resources.correlate(resource.resourceId, work.workItemId, 'primary', {
    commandId: 'correlate-waiting-issue',
    correlationId: 'waiting-issue-approval' as never,
    occurredAt: world.clock.now().toISOString(),
    actor: { kind: 'system', id: 'test' },
  });
  const workflow = await world.startWorkflow({
    workItemId: work.workItemId,
    workflowName: workflowName('waiting-issue-approval'),
  });
  await world.acceptOutcome(workflow.workflowInstanceId, workflow.pendingActivation!.activationId, {
    kind: ActivityOutcomeKind.Done,
  });
  return { world, workflow };
}

function issueCommandEvent(
  world: TestWorld,
  body: string,
  id: number,
  authorization: {
    readonly source: ReviewerAuthorizationSource;
    readonly permission?: ProviderPermission;
    readonly reviewerId?: string;
  },
  resourceAuthorId = 'another-user',
) {
  return createEventData({
    eventId: `github:issue-comment:atolis-hq/wake#583:${id}`,
    eventType: GitHubEventType.CommentObserved,
    occurredAt: world.clock.now().toISOString(),
    correlationId: 'github:atolis-hq/wake#583',
    causationId: `github:issue-comment:${id}`,
    actor: { kind: 'integration', id: 'github' },
    source: { kind: 'adapter', id: 'github' },
    payload: {
      reviewKind: 'issue',
      externalKey: 'atolis-hq/wake#583',
      body,
      revision: world.clock.now().toISOString(),
      actor: { id: 'maintainer', kind: 'human' },
      resourceAuthorId,
      authorization,
      raw: { id },
    },
  });
}

function testActivity(name: string) {
  return {
    name: activityName(name),
    inputSchema: z.object({}).strict(),
    outcomeSchema: z.object({ kind: z.literal('done') }).strict(),
    outcomeKinds: ['done'] as const,
    resources: [],
    executionKind: 'deterministic' as const,
    handler: {
      async execute() {
        return { kind: 'done' } as const;
      },
    },
  };
}

function watchGateVerdictMarker(runId: string): string {
  return [
    '```json',
    JSON.stringify({ wake: { watchGateVerdict: { runId, outcome: 'DONE' } } }),
    '```',
  ].join('\n');
}

async function recordPlanPublication(
  world: TestWorld,
  workflow: Awaited<ReturnType<typeof waitingIssueWorkflow>>['workflow'],
  producerId: string | undefined,
  suffix = 'test-plan',
) {
  const resourceId = (await world.resources.correlationsForWork(workflow.workItemId))[0]!
    .resourceId;
  const stream = { kind: 'resource', id: resourceId } as const;
  const draft = createDeliveryIntentEventData({
    eventId: `agent-run:${suffix}`,
    eventType: DeliveryIntentEventType.AgentRunPublishRequested,
    occurredAt: world.clock.now().toISOString(),
    correlationId: 'test-plan',
    causationId: 'test-plan',
    actor: { kind: 'integration', id: 'github' },
    source: { kind: 'internal', id: 'test-plan' },
    payload: {
      workflowInstanceId: workflow.workflowInstanceId,
      activationId: workflow.pendingActivation!.activationId,
      resourceId,
      report: {
        runId: 'test-plan-run',
        displayBody: 'Canonical plan',
        outcome: 'DONE',
        startedAt: world.clock.now().toISOString(),
        finishedAt: world.clock.now().toISOString(),
        metadata: {},
        awaitingApproval: true,
      },
    },
  });
  const [event] = await world.journal.appendToStream(
    stream,
    (await world.journal.readStream(stream)).length,
    [draft],
  );
  const intent = deliveryProjection.project(null, event!)!;
  const service = new DeliveryService({
    journal: world.journal,
    intents: async () => [intent],
    resource: async () => ({ resourceId, adapter: 'github' }),
    adapter: () =>
      createGitHubDelivery(
        async () => 'published-comment',
        undefined,
        undefined,
        undefined,
        producerId === undefined ? undefined : async () => producerId,
      ),
    now: () => world.clock.now().toISOString(),
  });
  await service.deliverNext(new AbortController().signal);
  const facts = (await world.journal.readStream(deliveryStream(draft.eventId))).map(
    selectDeliveryEvent,
  );
  expect(
    facts.find((fact) => fact?.event.eventType === DeliveryEventType.Confirmed)?.event.payload,
  ).toMatchObject({
    externalId: 'published-comment',
    ...(producerId === undefined ? {} : { producerId }),
  });
}
