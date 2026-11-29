import { correlationId, EventActorKind } from '@atolis-hq/eventing';
import { InMemoryEventJournal } from '@atolis-hq/eventing/memory';
import { describe, expect, it } from 'vitest';
import {
  createRunnerPipeline,
  createWorkCancellationPolicy,
  reconcileDelegatedWorkConclusions,
} from '../../../src/control-plane/index.js';
import type { WorkItemId, WorkItemView } from '../../../src/work/index.js';
import { createWorkService } from '../../../src/work/index.js';
import { workId } from '../../support/identities.js';

class FakeClock {
  now() {
    return new Date('2026-08-05T00:00:00.000Z');
  }
}

class SequentialIds {
  private next_ = 1;
  next(prefix: string) {
    return `${prefix}-${this.next_++}`;
  }
}

function fakeWorkPort() {
  const calls: { method: 'close' | 'cancel'; workItemId: WorkItemId; reason: string }[] = [];
  return {
    calls,
    list: async () => [],
    async close(workItemId: WorkItemId, reason: string) {
      calls.push({ method: 'close', workItemId, reason });
      return { workItemId, state: 'closed' } as unknown as WorkItemView;
    },
    async cancel(workItemId: WorkItemId, reason: string) {
      calls.push({ method: 'cancel', workItemId, reason });
      return { workItemId, state: 'cancelled' } as unknown as WorkItemView;
    },
  };
}

function fakeOrchestrationPort(
  workflows: { workflowInstanceId: string; workItemId: WorkItemId }[],
) {
  const blocked: { workflowInstanceId: string; reason: string }[] = [];
  return {
    blocked,
    async listAll() {
      return workflows as never;
    },
    async block(workflowInstanceId: string, reason: string) {
      blocked.push({ workflowInstanceId, reason });
      return null;
    },
  };
}

function fakeExecutionPort() {
  const cancelled: { workflowInstanceIds: readonly string[]; reason: string }[] = [];
  return {
    cancelled,
    async cancelActive(workflowInstanceIds: readonly string[], reason: string) {
      cancelled.push({ workflowInstanceIds, reason });
      return [];
    },
  };
}

describe('createWorkCancellationPolicy', () => {
  it('closeWork calls Work.close, cancels active Runs with WorkClosed, and blocks matching workflows', async () => {
    const id = workId('close-1');
    const work = fakeWorkPort();
    const orchestration = fakeOrchestrationPort([
      { workflowInstanceId: 'wf-1', workItemId: id },
      { workflowInstanceId: 'wf-2', workItemId: workId('other') },
    ]);
    const execution = fakeExecutionPort();
    const policy = createWorkCancellationPolicy(
      work as never,
      orchestration as never,
      execution as never,
      new FakeClock() as never,
      new SequentialIds(),
    );

    const result = await policy.closeWork(id, 'issue closed as completed');

    expect(result.state).toBe('closed');
    expect(work.calls).toEqual([
      { method: 'close', workItemId: id, reason: 'issue closed as completed' },
    ]);
    expect(execution.cancelled).toEqual([{ workflowInstanceIds: ['wf-1'], reason: 'work-closed' }]);
    expect(orchestration.blocked).toEqual([
      { workflowInstanceId: 'wf-1', reason: 'work closed: issue closed as completed' },
    ]);
  });

  it('cancelWork still calls Work.cancel, cancels active Runs with WorkCancelled, and blocks matching workflows', async () => {
    const id = workId('cancel-1');
    const work = fakeWorkPort();
    const orchestration = fakeOrchestrationPort([{ workflowInstanceId: 'wf-3', workItemId: id }]);
    const execution = fakeExecutionPort();
    const policy = createWorkCancellationPolicy(
      work as never,
      orchestration as never,
      execution as never,
      new FakeClock() as never,
      new SequentialIds(),
    );

    const result = await policy.cancelWork(id, 'issue closed as not planned');

    expect(result.state).toBe('cancelled');
    expect(work.calls).toEqual([
      { method: 'cancel', workItemId: id, reason: 'issue closed as not planned' },
    ]);
    expect(execution.cancelled).toEqual([
      { workflowInstanceIds: ['wf-3'], reason: 'work-cancelled' },
    ]);
    expect(orchestration.blocked).toEqual([
      { workflowInstanceId: 'wf-3', reason: 'work cancelled: issue closed as not planned' },
    ]);
  });

  it('closeWork still calls cancelActive with an empty list when there are no matching workflows', async () => {
    const id = workId('close-2');
    const work = fakeWorkPort();
    const orchestration = fakeOrchestrationPort([]);
    const execution = fakeExecutionPort();
    const policy = createWorkCancellationPolicy(
      work as never,
      orchestration as never,
      execution as never,
      new FakeClock() as never,
      new SequentialIds(),
    );

    await policy.closeWork(id, 'reason');

    expect(execution.cancelled).toEqual([{ workflowInstanceIds: [], reason: 'work-closed' }]);
    expect(orchestration.blocked).toEqual([]);
  });
});

it('cancels every descendant Run and watch while leaving unrelated roots alone', async () => {
  const parent = workId('parent');
  const child = workId('child');
  const other = workId('other');
  const work = {
    ...fakeWorkPort(),
    async get(id: WorkItemId) {
      return {
        workItemId: id,
        objective: 'Delivery work',
        tags: [],
        autoApprovalGranted: false,
        relatedWorkItems: [],
        state: 'open',
        ...(id === child
          ? {
              delegation: { parentWorkItemId: parent, rootWorkItemId: parent, ancestors: [parent] },
            }
          : {}),
      } satisfies WorkItemView;
    },
  };
  const orchestration = fakeOrchestrationPort([
    { workflowInstanceId: 'parent', workItemId: parent },
    { workflowInstanceId: 'child', workItemId: child },
    { workflowInstanceId: 'child-watch', workItemId: child },
    { workflowInstanceId: 'other', workItemId: other },
  ]);
  const execution = fakeExecutionPort();
  const policy = createWorkCancellationPolicy(
    work,
    orchestration,
    execution,
    new FakeClock(),
    new SequentialIds(),
  );
  await policy.cancelWork(parent, 'stop delivery');
  expect(execution.cancelled).toEqual([
    { workflowInstanceIds: ['parent', 'child', 'child-watch'], reason: 'work-cancelled' },
  ]);
  expect(orchestration.blocked.map((entry) => entry.workflowInstanceId)).toEqual([
    'parent',
    'child',
    'child-watch',
  ]);
});

describe('delegated conclusions', () => {
  function fixture() {
    const items = new Map<WorkItemId, WorkItemView>();

    function add(name: string, parent?: string, state: WorkItemView['state'] = 'open') {
      const parentItem = parent === undefined ? undefined : items.get(workId(parent))!;
      const item: WorkItemView = {
        workItemId: workId(name),
        objective: name,
        state,
        tags: [],
        autoApprovalGranted: false,
        relatedWorkItems: [],
        ...(parentItem === undefined
          ? {}
          : {
              delegation: {
                parentWorkItemId: parentItem.workItemId,
                rootWorkItemId: parentItem.delegation?.rootWorkItemId ?? parentItem.workItemId,
                ancestors: [...(parentItem.delegation?.ancestors ?? []), parentItem.workItemId],
              },
            }),
      };
      items.set(item.workItemId, item);
      return item;
    }

    let fail: WorkItemId | undefined;
    const calls: WorkItemId[] = [];

    async function change(id: WorkItemId, state: WorkItemView['state']) {
      if (id === fail) throw new Error('injected failure');
      const item = items.get(id)!;
      if (item.deleted === true) throw new Error(`WorkItem ${id} is deleted`);
      if (item.state !== 'open') throw new Error('already concluded');
      calls.push(id);
      const updated = { ...item, state };
      items.set(id, updated);
      return updated;
    }

    const work = {
      list: async () => [...items.values()],
      get: async (id: WorkItemId) => items.get(id) ?? null,
      close: async (id: WorkItemId) => change(id, 'closed'),
      cancel: async (id: WorkItemId) => change(id, 'cancelled'),
    };
    const execution = fakeExecutionPort();
    const orchestration = fakeOrchestrationPort([
      { workflowInstanceId: 'active-child', workItemId: workId('idle') },
      { workflowInstanceId: 'blocked-child', workItemId: workId('nested') },
    ]);
    const policy = createWorkCancellationPolicy(
      work,
      orchestration,
      execution,
      new FakeClock(),
      new SequentialIds(),
    );
    return {
      add,
      items,
      work,
      policy,
      execution,
      orchestration,
      calls,
      failAt: (id?: WorkItemId) => {
        fail = id;
      },
    };
  }

  it.each(['closed', 'cancelled'] as const)(
    'cascades %s through nested idle and workflow children',
    async (state) => {
      const f = fixture();
      f.add('root');
      f.add('idle', 'root');
      f.add('nested', 'idle');
      f.add('terminal', 'root', 'cancelled');
      f.add('other');
      f.add('untouched', 'other');
      if (state === 'closed') await f.policy.closeWork(workId('root'), 'original reason');
      else await f.policy.cancelWork(workId('root'), 'original reason');
      expect(f.execution.cancelled[0]).toEqual({
        workflowInstanceIds: ['active-child', 'blocked-child'],
        reason: state === 'closed' ? 'work-closed' : 'work-cancelled',
      });
      expect(f.orchestration.blocked.map((entry) => entry.workflowInstanceId)).toContain(
        'active-child',
      );
      expect(f.items.get(workId('idle'))?.state).toBe(state);
      expect(f.items.get(workId('nested'))?.state).toBe(state);
      expect(f.items.get(workId('terminal'))?.state).toBe('cancelled');
      expect(f.items.get(workId('untouched'))?.state).toBe('open');
    },
  );

  it.each(['closed', 'cancelled'] as const)(
    'recovers a partial %s cascade and isolates failures',
    async (state) => {
      const f = fixture();
      f.add('root');
      f.add('first', 'root');
      f.add('failed', 'root');
      f.add('nested', 'failed');
      f.add('independent', 'root');
      f.failAt(workId('failed'));
      const conclude = state === 'closed' ? f.policy.closeWork : f.policy.cancelWork;
      await expect(conclude(workId('root'), 'reason')).rejects.toThrow('injected failure');
      expect(f.items.get(workId('root'))?.state).toBe(state);
      await expect(reconcileDelegatedWorkConclusions(f.work, f.policy)).rejects.toThrow(
        'Delegated work conclusions failed',
      );
      expect(f.items.get(workId('independent'))?.state).toBe(state);
      expect(f.items.get(workId('nested'))?.state).toBe('open');
      f.failAt();
      await reconcileDelegatedWorkConclusions(f.work, f.policy);
      expect(f.items.get(workId('nested'))?.state).toBe(state);
      expect(f.calls.filter((id) => id === workId('root'))).toHaveLength(1);
      await reconcileDelegatedWorkConclusions(f.work, f.policy);
    },
  );

  it.each(['closed', 'cancelled'] as const)(
    'skips deleted open children in %s recursive and recovery conclusions',
    async (state) => {
      const f = fixture();
      f.add('root');
      f.add('gone', 'root');
      f.add('under-gone', 'gone');
      f.add('sibling', 'root');
      f.items.set(workId('gone'), { ...f.items.get(workId('gone'))!, deleted: true });
      const conclude = state === 'closed' ? f.policy.closeWork : f.policy.cancelWork;
      await conclude(workId('root'), 'reason');
      expect(f.items.get(workId('gone'))?.state).toBe('open');
      expect(f.items.get(workId('sibling'))?.state).toBe(state);
      expect(f.items.get(workId('under-gone'))?.state).toBe(state);
    },
  );

  it.each(['closed', 'cancelled'] as const)(
    'recovery skips deleted open children of a %s parent without failing',
    async (state) => {
      const f = fixture();
      f.add('root', undefined, state);
      f.add('gone', 'root');
      f.add('sibling', 'root');
      f.add('under-gone', 'gone');
      f.items.set(workId('gone'), { ...f.items.get(workId('gone'))!, deleted: true });
      await reconcileDelegatedWorkConclusions(f.work, f.policy);
      await reconcileDelegatedWorkConclusions(f.work, f.policy);
      expect(f.calls).not.toContain(workId('gone'));
      expect(f.items.get(workId('gone'))?.state).toBe('open');
      expect(f.items.get(workId('sibling'))?.state).toBe(state);
      expect(f.items.get(workId('under-gone'))?.state).toBe(state);
    },
  );

  it.each(['closed', 'cancelled'] as const)(
    'recovery still concludes children of a %s parent that was deleted afterwards',
    async (state) => {
      const f = fixture();
      f.add('root', undefined, state);
      f.items.set(workId('root'), { ...f.items.get(workId('root'))!, deleted: true });
      f.add('child', 'root');
      await reconcileDelegatedWorkConclusions(f.work, f.policy);
      expect(f.items.get(workId('child'))?.state).toBe(state);
    },
  );

  it('recovery treats a deleted open ancestor as transparent', async () => {
    const f = fixture();
    f.add('root', undefined, 'cancelled');
    f.add('middle', 'root');
    f.items.set(workId('middle'), { ...f.items.get(workId('middle'))!, deleted: true });
    f.add('leaf', 'middle');
    await reconcileDelegatedWorkConclusions(f.work, f.policy);
    expect(f.items.get(workId('leaf'))?.state).toBe('cancelled');
  });

  it('maintenance leaves children under open parents untouched', async () => {
    const f = fixture();
    f.add('root');
    f.add('child', 'root');
    await reconcileDelegatedWorkConclusions(f.work, f.policy);
    expect(f.calls).toEqual([]);
  });
});

it('discovers idle descendants from authoritative Work state after restarting the service', async () => {
  const clock = new FakeClock();
  const journal = new InMemoryEventJournal(clock);
  const work = createWorkService(journal);
  const root = workId('durable-root');
  const child = workId('durable-child');
  const context = {
    commandId: 'create-root',
    correlationId: correlationId('test'),
    occurredAt: clock.now().toISOString(),
    actor: { kind: EventActorKind.System, id: 'test' },
  };
  await work.create({ workItemId: root, objective: 'root' }, context);
  // Initialise the index before later writes, including a write from another service.
  expect(await work.list()).toHaveLength(1);
  await createWorkService(journal).create(
    {
      workItemId: child,
      objective: 'idle child',
      delegation: { parentWorkItemId: root, rootWorkItemId: root, ancestors: [root] },
    },
    { ...context, commandId: 'create-child' },
  );
  await work.close(root, 'interrupted cascade', { ...context, commandId: 'close-root' });
  const restarted = createWorkService(journal);
  const policy = createWorkCancellationPolicy(
    restarted,
    fakeOrchestrationPort([]),
    fakeExecutionPort(),
    clock,
    new SequentialIds(),
  );
  await reconcileDelegatedWorkConclusions(restarted, policy);
  expect((await work.get(child))?.state).toBe('closed');
  expect(await work.list()).toHaveLength(2);
});

it.each(['close', 'cancel'] as const)(
  'composed runner pipeline reaches delivery despite deleted open children of a %s-concluded parent',
  async (conclusion) => {
    const clock = new FakeClock();
    const journal = new InMemoryEventJournal(clock);
    const work = createWorkService(journal);
    let n = 0;
    const ctx = () => ({
      commandId: 'cmd-' + n++,
      correlationId: correlationId('test'),
      occurredAt: clock.now().toISOString(),
      actor: { kind: EventActorKind.System, id: 'test' },
    });
    const parent = workId('hist-parent');
    await work.create({ workItemId: parent, objective: 'parent' }, ctx());
    const delegation = { parentWorkItemId: parent, rootWorkItemId: parent, ancestors: [parent] };
    const gone = [workId('hist-gone-1'), workId('hist-gone-2')];
    const live = workId('hist-live');
    for (const id of [...gone, live])
      await work.create({ workItemId: id, objective: id, delegation }, ctx());
    for (const id of gone) await work.delete(id, ctx());
    // Simulate the interrupted cascade: only the parent was concluded.
    await work[conclusion](parent, 'historical', ctx());

    const policy = createWorkCancellationPolicy(
      work,
      fakeOrchestrationPort([]),
      fakeExecutionPort(),
      clock,
      new SequentialIds(),
    );
    const pendingIntents = ['pr.merge'];
    const delivered: string[] = [];
    const pipeline = createRunnerPipeline({
      runTriggers: async () => {},
      maintain: () => reconcileDelegatedWorkConclusions(work, policy),
      deliver: async () => {
        const intent = pendingIntents.shift();
        if (intent !== undefined) delivered.push(intent);
      },
    });
    await pipeline.run({} as never);
    await pipeline.run({} as never);
    expect(delivered).toEqual(['pr.merge']);
    const state = conclusion === 'close' ? 'closed' : 'cancelled';
    expect((await work.get(live))?.state).toBe(state);
    for (const id of gone)
      expect(await work.get(id)).toMatchObject({ state: 'open', deleted: true });
  },
);
