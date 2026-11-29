import {
  createEventData,
  EventActorKind,
  EventSourceKind,
  type EventJournal,
} from '@atolis-hq/eventing';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ExecutionEventType, runId, runStream } from '../../src/execution/index.js';
import {
  OrchestrationEventType,
  workflowInstanceId,
  workflowInstanceStream,
} from '../../src/orchestration/index.js';
import { WorkEventType, workItemStream } from '../../src/work/index.js';
import { workId } from './identities.js';

export const analyticsNow = '2026-08-01T12:30:00.000Z';

export async function configureAnalyticsHome(home: string) {
  await writeFile(
    join(home, 'config.yaml'),
    `schemaVersion: 1
execution:
  agentRunners: { fake: { kind: fake } }
  runnerPools: { standard: [fake] }
  defaultRunnerPool: standard
orchestration:
  workflows:
    default:
      stages:
        work:
          activity: agent
          with: { prompt: test }
          execution: { workspace: none }
          on:
            done: { then: done, concludesWork: true }
            failed: { then: await-human }
            blocked: { then: await-human }
            rejected: { then: await-human }
`,
  );
}

let eventNumber = 0;

export function analyticsEvent<Type extends string, Payload>(
  type: Type,
  payload: Payload,
  occurredAt = '2026-08-01T12:00:00.000Z',
) {
  return createEventData({
    eventId: `analytics-${++eventNumber}`,
    eventType: type,
    occurredAt,
    actor: { kind: EventActorKind.System, id: 'analytics-fixture' },
    source: { kind: EventSourceKind.Internal, id: 'analytics-fixture' },
    correlationId: 'analytics-fixture',
    causationId: 'analytics-fixture',
    payload,
  });
}

export async function seedAnalytics(
  journal: EventJournal,
  count: number,
  offset = 0,
  historical = false,
) {
  const emit: typeof analyticsEvent = (type, payload, occurredAt) =>
    analyticsEvent(type, payload, historical ? '2025-01-01T12:00:00.000Z' : occurredAt);
  for (let i = offset; i < count + offset; i++) {
    const id = `analytics-${i}`;
    const work = workItemStream(workId(id));
    const workflow = workflowInstanceStream(workflowInstanceId(id));
    await journal.appendToStream(work, 0, [
      emit(WorkEventType.ItemCreated, { objective: id }, '2026-07-31T12:00:00.000Z'),
    ]);
    await journal.appendToStream(workflow, 0, [
      emit(OrchestrationEventType.InstanceStarted, {
        workItemId: work.id,
        workflowName: 'default',
        orchestrationGroupId: id,
        entry: 'work',
      }),
      emit(OrchestrationEventType.InstanceCompleted, {}),
    ]);
    const stream = runStream(runId(id));
    await journal.appendToStream(stream, 0, [
      emit(ExecutionEventType.RunStarted, {
        activationId: id,
        activity: 'agent',
        workflowInstanceId: workflow.id,
        orchestrationGroupId: id,
        attempt: 1,
        startedAt: historical ? '2025-01-01T11:00:00.000Z' : '2026-08-01T11:00:00.000Z',
      }),
      emit(ExecutionEventType.RunRunnerResultReported, {
        transport: 'succeeded',
        agent: {
          outcome: 'DONE',
          displayBody: '',
          metadata: { inputTokens: i + 1, outputTokens: 10, costUsd: 0.01 },
        },
      }),
      emit(ExecutionEventType.RunSucceeded, {
        outcome: { kind: 'done' },
        finishedAt: historical ? '2025-01-01T12:00:00.000Z' : '2026-08-01T12:00:00.000Z',
      }),
    ]);
  }
}

export async function seedAnalyticsDelivery(journal: EventJournal) {
  const child = workItemStream(workId('analytics-child'));
  const parent = workId('analytics-0');
  await journal.appendToStream(child, 0, [
    analyticsEvent(WorkEventType.ItemCreated, {
      objective: 'Child',
      delegation: { parentWorkItemId: parent, rootWorkItemId: parent, ancestors: [parent] },
    }),
  ]);
  const workflow = workflowInstanceStream(workflowInstanceId('analytics-child'));
  await journal.appendToStream(workflow, 0, [
    analyticsEvent(OrchestrationEventType.InstanceStarted, {
      workItemId: child.id,
      workflowName: 'default',
      orchestrationGroupId: 'analytics-child',
      entry: 'work',
    }),
    analyticsEvent(OrchestrationEventType.InstanceCompleted, {}),
  ]);
  const root = workflowInstanceStream(workflowInstanceId('analytics-0'));
  await journal.appendToStream(root, 2, [
    analyticsEvent(OrchestrationEventType.DelegationResultSelected, {
      cohortId: 'analytics-cohort',
      childWorkItemId: child.id,
      outputs: [],
    }),
    analyticsEvent(OrchestrationEventType.DelegationResultSelected, {
      cohortId: 'analytics-cohort',
      childWorkItemId: child.id,
      outputs: [],
    }),
    analyticsEvent(OrchestrationEventType.DeliveryMaintenanceRecorded, {
      maintenanceId: 'analytics-maintenance',
      target: { childWorkItemId: child.id, outputName: 'change' },
      kind: 'rebase',
      resourceId: 'pr',
      repositoryResourceId: 'repo',
      previous: { revision: 'a'.repeat(40), pullRequestBase: 'main' },
      current: { revision: 'b'.repeat(40), pullRequestBase: 'main' },
      producer: { runId: 'analytics-0', activationId: 'analytics-0' },
    }),
  ]);
}
