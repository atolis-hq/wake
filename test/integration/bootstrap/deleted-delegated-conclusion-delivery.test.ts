import { EventActorKind, correlationId } from '@atolis-hq/eventing';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ActivityEventType } from '../../../src/activities/index.js';
import { createCompositionRoot, parseRootConfig } from '../../../src/bootstrap/index.js';
import { createOneShotRunnerAdvance } from '../../../src/bootstrap/runner-tick-adapter.js';
import { DurableFakeDeliveryProvider } from '../../../src/integrations/index.js';
import {
  WorkflowStatus,
  orchestrationGroupId,
  workflowInstanceId,
  workflowName,
} from '../../../src/orchestration/index.js';
import {
  BuiltInResourceCapability,
  ResourceCorrelationRole,
  resourceKind,
} from '../../../src/resources/index.js';
import { WorkStatus } from '../../../src/work/index.js';
import { resId, workId } from '../../support/identities.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })),
  );
});

let ordinal = 0;

function command() {
  return {
    commandId: `deleted-conclusion-${++ordinal}`,
    correlationId: correlationId('test'),
    occurredAt: '2026-11-29T12:00:00.000Z',
    actor: { kind: EventActorKind.Operator, id: 'operator' },
  };
}

const config = parseRootConfig({
  schemaVersion: 1,
  execution: {
    agentRunners: { fake: { kind: 'fake' } },
    runnerPools: { standard: ['fake'] },
    defaultRunnerPool: 'standard',
  },
  orchestration: {
    default: 'main',
    workflows: {
      main: {
        stages: {
          merge: {
            activity: 'pr.merge',
            with: {
              target: 'primary',
              method: 'squash',
              requireChecks: true,
              requireApproval: false,
              autoMerge: true,
              maxFilesChanged: 50,
            },
            on: {
              done: {
                then: 'wait',
                resourceTransitions: [
                  {
                    events: ['pr.state-changed'],
                    where: { state: 'merged' },
                    then: 'done',
                    concludesWork: false,
                  },
                ],
              },
              blocked: { then: 'await-human' },
            },
          },
        },
      },
    },
  },
  integrations: { fake: { enabled: true } },
});

it.each(['close', 'cancel'] as const)(
  'delivers a pending pr.merge intent despite deleted open children of a %s-concluded parent',
  async (conclusion) => {
    const path = await mkdtemp(join(tmpdir(), 'wake-deleted-conclusion-'));
    roots.push(path);
    const provider = new DurableFakeDeliveryProvider();
    const root = await createCompositionRoot(path, { config, fakeDeliveryProvider: provider });

    // Historical state: the parent concluded, its cascade never ran, and two children were deleted while open.
    const parent = workId('hist-parent');
    await root.work.create({ workItemId: parent, objective: 'historical parent' }, command());
    const delegation = { parentWorkItemId: parent, rootWorkItemId: parent, ancestors: [parent] };
    const gone = [workId('hist-gone-1'), workId('hist-gone-2')];
    const live = workId('hist-live');
    for (const id of [...gone, live])
      await root.work.create({ workItemId: id, objective: id, delegation }, command());
    for (const id of gone) await root.work.delete(id, command());
    await root.work[conclusion](parent, 'historical conclusion', command());

    // A valid work item with a mergeable PR whose merge intent must still be delivered.
    const wid = workId('deliverable');
    const pr = resId('deliverable-pr');
    const iid = workflowInstanceId('deliverable');
    await root.work.create({ workItemId: wid, objective: 'deliver merge' }, command());
    await root.resources.discover(
      {
        resourceId: pr,
        kind: resourceKind('pull-request'),
        externalKey: { adapter: 'fake', key: 'pull-request' },
        capabilities: [
          BuiltInResourceCapability.Mergeable,
          BuiltInResourceCapability.Reviewable,
          BuiltInResourceCapability.Revisioned,
          BuiltInResourceCapability.ChangedFiles,
        ],
      },
      command(),
    );
    await root.resources.correlate(pr, wid, ResourceCorrelationRole.Primary, command());
    await root.pullRequests.observe(
      {
        resourceId: pr,
        workItemId: wid,
        state: 'open',
        headRevision: 'head',
        baseRevision: 'base',
        checks: 'passing',
        changedFiles: ['src/a.ts'],
      },
      command(),
    );
    await root.orchestration.start(
      {
        workflowInstanceId: iid,
        workItemId: wid,
        workflowName: workflowName('main'),
        orchestrationGroupId: orchestrationGroupId('deliverable'),
      },
      command(),
    );

    const advance = createOneShotRunnerAdvance(root);
    for (let i = 0; i < 10 && provider.deliveryCalls === 0; i++) await advance({ maxProgress: 1 });
    // Further passes stay healthy and idempotent.
    for (let i = 0; i < 3; i++) await advance({ maxProgress: 1 });

    expect(provider.deliveryCalls).toBeGreaterThan(0);
    const facts = await root.journal.readAll(0);
    expect(facts.some((fact) => fact.event.eventType === ActivityEventType.PrMergeRequested)).toBe(
      true,
    );
    expect((await root.orchestration.get(iid))?.status).not.toBe(WorkflowStatus.Blocked);
    expect((await root.work.get(live))?.state).toBe(
      conclusion === 'close' ? WorkStatus.Closed : WorkStatus.Cancelled,
    );
    for (const id of gone)
      expect(await root.work.get(id)).toMatchObject({ state: WorkStatus.Open, deleted: true });
  },
);
