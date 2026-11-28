import { expect, it } from 'vitest';
import { z } from 'zod';
import { resId, workId } from '../../support/identities.js';

import { correlationId } from '@atolis-hq/eventing';
import { activityName } from '../../../src/activities/index.js';
import { workflowName } from '../../../src/orchestration/index.js';
import { resourceKind } from '../../../src/resources/index.js';
import { TestWorld } from '../../e2e/support/world.js';

it.each(['closed', 'cancelled'] as const)(
  'concludes a delegated child with a live Run when its parent is %s',
  async (outcome) => {
    const world = new TestWorld();
    let complete!: () => void;
    world.registerActivity({
      name: activityName('long-running'),
      inputSchema: z.object({}).strict(),
      outcomeSchema: z.object({ kind: z.literal('done') }).strict(),
      outcomeKinds: ['done'],
      resources: [],
      executionKind: 'deterministic',
      handler: {
        async execute(_invocation, context) {
          await context.reportExternalExecution({
            kind: 'process',
            id: 'fake-process-1',
            startedAt: context.occurredAt,
          });
          return new Promise((resolve) => {
            complete = () => resolve({ kind: 'done' });
          });
        },
      },
    });
    world.configureWorkflow('cancelable', {
      stages: {
        run: {
          activity: 'long-running',
          with: {},
          execution: { workspace: 'none' },
          on: { done: { then: 'done', concludesWork: false } },
        },
      },
    });
    const parent = await world.createWork({ objective: 'parent' });
    const work = await world.work.create(
      {
        workItemId: workId('delegated-active'),
        objective: 'active child',
        delegation: {
          parentWorkItemId: parent.workItemId,
          rootWorkItemId: parent.workItemId,
          ancestors: [parent.workItemId],
        },
      },
      {
        commandId: 'create-child',
        correlationId: correlationId('child'),
        occurredAt: world.clock.now().toISOString(),
        actor: { kind: 'operator', id: 'test' },
      },
    );
    const resource = await world.discoverResource({
      resourceId: resId('1'),
      kind: resourceKind('issue'),
      externalKey: { adapter: 'fake', key: 'issues/1' },
      capabilities: [],
    });
    await world.resources.correlate(resource.resourceId, work.workItemId, 'primary', {
      commandId: 'correlate',
      correlationId: correlationId('cancel'),
      occurredAt: world.clock.now().toISOString(),
      actor: { kind: 'operator', id: 'owner' },
    });
    const workflow = await world.startWorkflow({
      workItemId: work.workItemId,
      workflowName: workflowName('cancelable'),
    });
    const advancing = world.advance(work.workItemId);
    await activeRun(world);

    if (outcome === 'closed') await world.closeWork(parent.workItemId);
    else await world.cancelWork(parent.workItemId);
    world.restartExecution();

    expect(await world.viewWork(work.workItemId)).toMatchObject({ state: outcome });
    expect((await world.viewRuns())[0]).toMatchObject({
      status: 'cancelled',
      cancellation: {
        reason: outcome === 'closed' ? 'work-closed' : 'work-cancelled',
        confirmedAt: expect.any(String),
      },
    });
    expect((await world.events()).map((event) => event.event.eventType)).toContain(
      'execution.run-cancellation-requested',
    );
    expect((await world.events()).map((event) => event.event.eventType)).toContain(
      'execution.run-cancellation-confirmed',
    );

    complete();
    await advancing;
    expect(await world.viewWorkflow(workflow.workflowInstanceId)).toMatchObject({
      status: 'blocked',
    });
  },
);

async function activeRun(world: TestWorld) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const [run] = await world.viewRuns();
    if (run?.externalExecution !== undefined) return run;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error('Expected an active fake Run');
}
