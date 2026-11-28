import { correlationId } from '@atolis-hq/eventing';
import { InMemoryEventJournal } from '@atolis-hq/eventing/memory';
import { expect, it } from 'vitest';
import { z } from 'zod';
import {
  activityName,
  ActivityOutcomeKind,
  ActivityRegistry,
} from '../../../src/activities/index.js';
import {
  orchestrationGroupId,
  signalName,
  stageName,
  watchId,
  workflowInstanceId,
  workflowName,
} from '../../../src/orchestration/contracts/identifiers.js';
import {
  ApprovalAuthorityKind,
  ApprovedSignal,
  compileWorkflow,
  createOrchestrationService,
  createSignalReactor,
  isApprovalAwaitingSignalKind,
  OrchestrationEventType,
  orchestrationStatusTransitions,
  ResourceTransitionSignal,
  TransitionTargetKind,
  WatchGateVerdictSignal,
  WorkflowStatus,
} from '../../../src/orchestration/index.js';
import {} from '../../../src/resources/index.js';
import { createWorkService } from '../../../src/work/index.js';
import { FakeClock } from '../../e2e/support/world.js';
import { resId, workId } from '../../support/identities.js';

async function waitingService(
  input: { readonly watchGate?: boolean; readonly humanAuthority?: boolean } = {},
) {
  const journal = new InMemoryEventJournal(new FakeClock());
  const work = createWorkService(journal);
  const baseContext = {
    correlationId: correlationId('corr-1'),
    occurredAt: '2026-07-30T12:00:00.000Z',
    actor: { kind: 'operator' as const, id: 'owner' },
  };
  await work.create(
    { workItemId: workId('1'), objective: 'ship' },
    { ...baseContext, commandId: 'create-work' },
  );
  const activities = new ActivityRegistry();
  activities.register({
    name: activityName('implement'),
    inputSchema: z.object({}).strict(),
    outcomeSchema: z.object({ kind: z.enum(['failed', 'blocked']) }).strict(),
    outcomeKinds: ['failed', 'blocked'],
    resources: [],
    executionKind: 'deterministic',
    handler: {
      async execute() {
        return { kind: 'blocked' };
      },
    },
  });
  const definition = compileWorkflow(
    'default',
    {
      stages: {
        implement: {
          activity: 'implement',
          with: {},
          on: {
            failed: { retry: { max: 1 }, then: 'await-human' },
            blocked: { then: 'await-human' },
          },
        },
      },
    },
    activities,
  );
  const service = createOrchestrationService(journal, work, { default: definition });
  const started = await service.start(
    {
      workflowInstanceId: workflowInstanceId('workflow-1'),
      workItemId: workId('1'),
      workflowName: workflowName('default'),
      orchestrationGroupId: orchestrationGroupId('group-1'),
    },
    { ...baseContext, commandId: 'start' },
  );
  const retried = await service.acceptOutcome(
    {
      workflowInstanceId: started.workflowInstanceId,
      activationId: started.pendingActivation!.activationId,
      outcome: { kind: 'failed' },
    },
    { ...baseContext, commandId: 'run-1' },
  );
  const waiting = await service.acceptOutcome(
    {
      workflowInstanceId: retried.workflowInstanceId,
      activationId: retried.pendingActivation!.activationId,
      outcome: { kind: 'blocked' },
    },
    { ...baseContext, commandId: 'run-2' },
  );
  await service.waitForSignal(
    waiting.workflowInstanceId,
    {
      signalKind: input.watchGate ? WatchGateVerdictSignal : signalName('accepted'),
      resourceId: resId('pr-1'),
      revision: 'abc123',
      ...(input.watchGate
        ? {
            from: [
              { kind: 'watch' as const, watch: watchId('pr-review') },
              ...(input.humanAuthority ? [{ kind: 'human' as const }] : []),
            ],
            onRejectResume: { kind: 'stage' as const, stage: stageName('implement') },
          }
        : {}),
    },
    { ...baseContext, commandId: 'wait' },
  );
  return { service, baseContext, journal };
}

async function rejectedApprovalWaitingService(
  onRejectResume?: { readonly kind: 'stage'; readonly stage: ReturnType<typeof stageName> },
  timeoutMs?: number,
) {
  const journal = new InMemoryEventJournal(new FakeClock());
  const work = createWorkService(journal);
  const baseContext = {
    correlationId: correlationId('corr-1'),
    occurredAt: '2026-07-30T12:00:00.000Z',
    actor: { kind: 'operator' as const, id: 'owner' },
  };
  await work.create(
    { workItemId: workId('1'), objective: 'ship' },
    { ...baseContext, commandId: 'create-work' },
  );
  const activities = new ActivityRegistry();
  for (const name of ['refine', 'implement']) {
    activities.register({
      name: activityName(name),
      inputSchema: z.object({}).strict(),
      outcomeSchema: z.object({ kind: z.literal('blocked') }).strict(),
      outcomeKinds: ['blocked'],
      resources: [],
      executionKind: 'deterministic',
      handler: {
        async execute() {
          return { kind: 'blocked' };
        },
      },
    });
  }
  const definition = compileWorkflow(
    'default',
    {
      stages: {
        refine: {
          activity: 'refine',
          with: {},
          on: {
            blocked: {
              then: 'implement',
              await: {
                signal: ApprovedSignal,
                from: ['human'],
                ...(timeoutMs === undefined ? {} : { timeoutMs }),
              },
            },
          },
        },
        implement: {
          activity: 'implement',
          with: {},
          on: { blocked: { then: 'done', concludesWork: false } },
        },
      },
    },
    activities,
  );
  const service = createOrchestrationService(journal, work, { default: definition });
  const started = await service.start(
    {
      workflowInstanceId: workflowInstanceId('workflow-1'),
      workItemId: workId('1'),
      workflowName: workflowName('default'),
      orchestrationGroupId: orchestrationGroupId('group-1'),
    },
    { ...baseContext, commandId: 'start' },
  );
  const waiting = await service.acceptOutcome(
    {
      workflowInstanceId: started.workflowInstanceId,
      activationId: started.pendingActivation!.activationId,
      outcome: { kind: 'blocked' },
    },
    { ...baseContext, commandId: 'refine-blocked' },
  );
  await service.waitForSignal(
    waiting.workflowInstanceId,
    {
      signalKind: ApprovedSignal,
      resourceId: resId('pr-1'),
      revision: 'abc123',
      from: [{ kind: 'human' }],
      resume: { kind: 'stage', stage: stageName('implement') },
      ...(timeoutMs === undefined ? {} : { timeoutMs, waitStartedAt: baseContext.occurredAt }),
      ...(onRejectResume === undefined ? {} : { onRejectResume }),
    },
    { ...baseContext, commandId: 'set-rejection-resume' },
  );
  return { service, baseContext, journal };
}

it('does not let a human reply reset the retry count', async () => {
  const { service, baseContext } = await waitingService();
  const resumed = await service.acceptSignal(
    workflowInstanceId('workflow-1'),
    {
      kind: signalName('accepted'),
      resourceId: resId('pr-1'),
      revision: 'abc123',
      actorId: 'owner',
      actorDecision: { authorized: true, evidenceId: 'review-decision-1' },
      providerEventId: 'github-comment-1',
    },
    { ...baseContext, commandId: 'signal-1' },
  );
  expect(resumed.retryCounts).toEqual({ 'implement:failed': 1 });
  expect(resumed.pendingActivation?.ordinal).toBe(3);
});

it('runs the complete signal acceptance inside its operation coordinator', async () => {
  const { service, baseContext, journal } = await waitingService();
  const before = (await journal.readAll(0)).length;
  let coordinatorCalls = 0;
  service.setAcceptSignalOperationCoordinator(async (operation) => {
    coordinatorCalls += 1;
    expect(await journal.readAll(0)).toHaveLength(before);
    const result = await operation();
    expect((await journal.readAll(0)).length).toBeGreaterThan(before);
    return result;
  });

  await service.acceptSignal(
    workflowInstanceId('workflow-1'),
    {
      kind: signalName('accepted'),
      resourceId: resId('pr-1'),
      revision: 'abc123',
      actorId: 'owner',
      actorDecision: { authorized: true, evidenceId: 'review-decision-1' },
      providerEventId: 'github-comment-1',
    },
    { ...baseContext, commandId: 'signal-1' },
  );

  expect(coordinatorCalls).toBe(1);
});

it('restarts the current refine stage when an approval is rejected', async () => {
  const { service, baseContext, journal } = await rejectedApprovalWaitingService();
  const before = (await journal.readAll(0)).length;

  await service.acceptSignal(
    workflowInstanceId('workflow-1'),
    {
      kind: ApprovedSignal,
      resourceId: resId('pr-1'),
      revision: 'abc123',
      outcome: ActivityOutcomeKind.Rejected,
      actorId: 'owner',
      actorDecision: { authorized: true, evidenceId: 'review-rejected' },
      providerEventId: 'github-comment-rejected',
      authority: { kind: 'human' },
    },
    { ...baseContext, commandId: 'approval-rejected' },
  );

  const events = (await journal.readAll(0)).slice(before);
  expect(events.map((event) => event.event.eventType)).toEqual([
    OrchestrationEventType.SignalAccepted,
    OrchestrationEventType.ActivityRequested,
  ]);
  expect(events.at(-1)?.event.payload).toMatchObject({ activity: 'refine' });
  expect(events.at(-1)?.event.payload).not.toHaveProperty('watchDriven');
});

it('honors an explicit rejection resume target', async () => {
  const { service, baseContext, journal } = await rejectedApprovalWaitingService({
    kind: 'stage',
    stage: stageName('refine'),
  });
  const before = (await journal.readAll(0)).length;

  await service.acceptSignal(
    workflowInstanceId('workflow-1'),
    {
      kind: ApprovedSignal,
      resourceId: resId('pr-1'),
      revision: 'abc123',
      outcome: ActivityOutcomeKind.Rejected,
      actorId: 'owner',
      actorDecision: { authorized: true, evidenceId: 'review-rejected' },
      providerEventId: 'github-comment-rejected',
      authority: { kind: 'human' },
    },
    { ...baseContext, commandId: 'approval-rejected' },
  );

  const events = (await journal.readAll(0)).slice(before);
  expect(events.map((event) => event.event.eventType)).toEqual([
    OrchestrationEventType.SignalAccepted,
    OrchestrationEventType.StageEntered,
    OrchestrationEventType.ActivityRequested,
  ]);
  expect(events.at(-1)?.event.payload).toMatchObject({ activity: 'refine' });
});

it('lets an explicitly human-authorized signal resolve a retained blocked wait', async () => {
  const { service, baseContext, journal } = await rejectedApprovalWaitingService();
  await service.block(workflowInstanceId('workflow-1'), 'group-budget-exhausted', {
    ...baseContext,
    commandId: 'exhaust-budget',
  });
  const before = (await journal.readAll(0)).length;

  const resumed = await service.acceptSignal(
    workflowInstanceId('workflow-1'),
    {
      kind: ApprovedSignal,
      resourceId: resId('pr-1'),
      revision: 'abc123',
      actorId: 'owner',
      actorDecision: { authorized: true, evidenceId: 'human-approval' },
      providerEventId: 'github-comment-approved',
      authority: { kind: 'human' },
    },
    { ...baseContext, commandId: 'approval-after-block' },
  );

  expect(resumed).toMatchObject({
    status: WorkflowStatus.Active,
    currentStage: stageName('implement'),
    acceptedSignalIds: ['github-comment-approved'],
    pendingActivation: { activity: activityName('implement') },
  });
  expect((await journal.readAll(0)).slice(before).map((event) => event.event.eventType)).toEqual([
    OrchestrationEventType.SignalAccepted,
    OrchestrationEventType.StageEntered,
    OrchestrationEventType.ActivityRequested,
  ]);
});

it('blocks a configured await at its deadline and rejects a late signal', async () => {
  const { service, baseContext, journal } = await rejectedApprovalWaitingService(undefined, 60_000);
  const before = (await journal.readAll(0)).length;

  const result = await service.acceptSignal(
    workflowInstanceId('workflow-1'),
    {
      kind: ApprovedSignal,
      resourceId: resId('pr-1'),
      revision: 'abc123',
      actorId: 'owner',
      actorDecision: { authorized: true, evidenceId: 'late-approval' },
      providerEventId: 'github-comment-late',
      authority: { kind: 'human' },
    },
    { ...baseContext, commandId: 'late-approval', occurredAt: '2026-07-30T12:01:00.000Z' },
  );

  expect(result).toMatchObject({
    status: WorkflowStatus.Blocked,
    blockReason: 'await.timeout-exceeded',
  });
  expect(result.acceptedSignalIds).toEqual([]);
  expect((await journal.readAll(0)).slice(before).map((event) => event.event.eventType)).toEqual([
    OrchestrationEventType.InstanceBlocked,
  ]);
});

it('lets an operator retry a stage blocked by an expired await', async () => {
  const { service, baseContext } = await rejectedApprovalWaitingService(undefined, 60_000);
  await service.expireTimedOutWaits({
    ...baseContext,
    commandId: 'expire-await',
    occurredAt: '2026-07-30T12:01:00.000Z',
  });

  const retried = await service.retryBlockedFailedStage(workflowInstanceId('workflow-1'), {
    ...baseContext,
    commandId: 'retry-expired-await',
  });

  expect(retried).toMatchObject({
    status: WorkflowStatus.Active,
    pendingActivation: { ordinal: 2, activity: activityName('refine') },
    operatorRetryCommandIds: ['retry-expired-await'],
  });
});

it('leaves an explicit await without a deadline eligible for a later signal', async () => {
  const { service, baseContext } = await rejectedApprovalWaitingService();

  const result = await service.acceptSignal(
    workflowInstanceId('workflow-1'),
    {
      kind: ApprovedSignal,
      resourceId: resId('pr-1'),
      revision: 'abc123',
      actorId: 'owner',
      actorDecision: { authorized: true, evidenceId: 'eventual-approval' },
      providerEventId: 'github-comment-eventual',
      authority: { kind: 'human' },
    },
    { ...baseContext, commandId: 'eventual-approval', occurredAt: '2027-07-30T12:00:00.000Z' },
  );

  expect(result.status).toBe(WorkflowStatus.Active);
});

it('blocks distinct workflow instances under one command without reusing an event id', async () => {
  const journal = new InMemoryEventJournal(new FakeClock());
  const work = createWorkService(journal);
  const baseContext = {
    correlationId: correlationId('shared-command'),
    occurredAt: '2026-07-30T12:00:00.000Z',
    actor: { kind: 'system' as const, id: 'control-plane' },
  };
  const activities = new ActivityRegistry();
  activities.register({
    name: activityName('blockable'),
    inputSchema: z.object({}).strict(),
    outcomeSchema: z.object({ kind: z.literal('done') }).strict(),
    outcomeKinds: ['done'],
    resources: [],
    executionKind: 'deterministic',
    handler: {
      async execute() {
        return { kind: 'done' };
      },
    },
  });
  const definition = compileWorkflow(
    'default',
    {
      stages: {
        run: {
          activity: 'blockable',
          with: {},
          on: { done: { then: 'done', concludesWork: false } },
        },
      },
    },
    activities,
  );
  const service = createOrchestrationService(journal, work, { default: definition });
  const workflows = await Promise.all(
    ['1', '2'].map(async (value) => {
      const id = workId(`block-${value}`);
      await work.create(
        { workItemId: id, objective: `work ${value}` },
        {
          ...baseContext,
          commandId: `create-${value}`,
        },
      );
      return service.start(
        {
          workflowInstanceId: workflowInstanceId(`block-${value}`),
          workItemId: id,
          workflowName: workflowName('default'),
          orchestrationGroupId: orchestrationGroupId(`block-${value}`),
        },
        { ...baseContext, commandId: `start-${value}` },
      );
    }),
  );

  await service.block(workflows[0]!.workflowInstanceId, 'work closed', {
    ...baseContext,
    commandId: 'conclude-work',
  });
  await service.block(workflows[1]!.workflowInstanceId, 'work closed', {
    ...baseContext,
    commandId: 'conclude-work',
  });

  const blocked = (await journal.readAll(0)).filter(
    (event) => event.event.eventType === OrchestrationEventType.InstanceBlocked,
  );
  expect(blocked.map((event) => event.event.eventId)).toEqual([
    'conclude-work:block-1:orchestration.instance-blocked',
    'conclude-work:block-2:orchestration.instance-blocked',
  ]);
});

it('does not let a watch signal resolve a blocked mixed-authority wait', async () => {
  const { service, baseContext } = await waitingService({ watchGate: true, humanAuthority: true });
  await service.block(workflowInstanceId('workflow-1'), 'group-budget-exhausted', {
    ...baseContext,
    commandId: 'exhaust-budget',
  });

  const unchanged = await service.acceptSignal(
    workflowInstanceId('workflow-1'),
    {
      kind: WatchGateVerdictSignal,
      resourceId: resId('pr-1'),
      revision: 'abc123',
      outcome: ActivityOutcomeKind.Done,
      actorId: 'bot',
      actorDecision: { authorized: true, evidenceId: 'watch-verdict' },
      providerEventId: 'watch-verdict',
      authority: { kind: 'watch', watch: watchId('pr-review') },
    },
    { ...baseContext, commandId: 'watch-after-block' },
  );

  expect(unchanged).toMatchObject({ status: WorkflowStatus.Blocked, acceptedSignalIds: [] });
  expect(unchanged.waitingFor?.from).toContainEqual({ kind: 'human' });
});

it('does not let a human signal resolve a blocked wait without human authority', async () => {
  const { service, baseContext } = await waitingService({ watchGate: true });
  await service.block(workflowInstanceId('workflow-1'), 'group-budget-exhausted', {
    ...baseContext,
    commandId: 'exhaust-budget',
  });

  const unchanged = await service.acceptSignal(
    workflowInstanceId('workflow-1'),
    {
      kind: WatchGateVerdictSignal,
      resourceId: resId('pr-1'),
      revision: 'abc123',
      outcome: ActivityOutcomeKind.Done,
      actorId: 'human',
      actorDecision: { authorized: true, evidenceId: 'human-approval' },
      providerEventId: 'human-approval',
      authority: { kind: 'human' },
    },
    { ...baseContext, commandId: 'human-after-block' },
  );

  expect(unchanged).toMatchObject({ status: WorkflowStatus.Blocked, acceptedSignalIds: [] });
});

it('accepts one matching signal while waiting and ignores duplicates', async () => {
  const { service, baseContext } = await waitingService();
  const reactor = createSignalReactor(service);
  const signal = {
    kind: signalName('accepted'),
    resourceId: resId('pr-1'),
    revision: 'abc123',
    actorId: 'owner',
    actorDecision: { authorized: true, evidenceId: 'review-decision-1' },
    providerEventId: 'github-comment-1',
  } as const;
  const [accepted] = await reactor.accept(signal, {
    ...baseContext,
    commandId: 'signal-1',
  });
  const duplicate = await reactor.accept(signal, {
    ...baseContext,
    commandId: 'signal-duplicate',
  });
  expect(accepted?.acceptedSignalIds).toEqual(['github-comment-1']);
  expect(duplicate).toEqual([]);
});

it('ignores mismatched or unauthorised signal evidence', async () => {
  const { service, baseContext } = await waitingService();
  const mismatched = await service.acceptSignal(
    workflowInstanceId('workflow-1'),
    {
      kind: signalName('accepted'),
      resourceId: resId('pr-2'),
      revision: 'abc123',
      actorId: 'owner',
      actorDecision: { authorized: true, evidenceId: 'review-decision-1' },
      providerEventId: 'github-comment-1',
    },
    { ...baseContext, commandId: 'mismatched' },
  );
  const unauthorised = await service.acceptSignal(
    workflowInstanceId('workflow-1'),
    {
      kind: signalName('accepted'),
      resourceId: resId('pr-1'),
      revision: 'abc123',
      actorId: 'stranger',
      actorDecision: { authorized: false, evidenceId: 'review-decision-2' },
      providerEventId: 'github-comment-2',
    },
    { ...baseContext, commandId: 'unauthorised' },
  );
  expect(mismatched.status).toBe('waiting');
  expect(unauthorised.acceptedSignalIds).toEqual([]);
});

it.each(['failed', 'blocked'] as const)(
  'ignores a watch-gate signal whose outcome is %s',
  async (outcome) => {
    const { service, baseContext } = await waitingService({ watchGate: true });

    const result = await service.acceptSignal(
      workflowInstanceId('workflow-1'),
      {
        kind: WatchGateVerdictSignal,
        resourceId: resId('pr-1'),
        revision: 'abc123',
        outcome,
        actorId: 'bot',
        actorDecision: { authorized: true, evidenceId: 'watch-verdict' },
        providerEventId: `github-comment-${outcome}`,
        authority: { kind: 'watch', watch: watchId('pr-review') },
      },
      { ...baseContext, commandId: `bad-verdict-${outcome}` },
    );

    expect(result.status).toBe('waiting');
    expect(result.acceptedSignalIds).toEqual([]);
  },
);

it('recognizes only the plain approval and watchGate verdict signal kinds as awaiting approval', () => {
  expect(isApprovalAwaitingSignalKind(ApprovedSignal)).toBe(true);
  expect(isApprovalAwaitingSignalKind(WatchGateVerdictSignal)).toBe(true);
  expect(isApprovalAwaitingSignalKind(signalName('delivery-result'))).toBe(false);
  expect(isApprovalAwaitingSignalKind(signalName('orchestration.child-completed'))).toBe(false);
});

it('is the single source every status-changing orchestration event derives from', () => {
  expect(orchestrationStatusTransitions).toEqual({
    [OrchestrationEventType.ActivityRequested]: WorkflowStatus.Active,
    [OrchestrationEventType.ActivityWaiting]: WorkflowStatus.Waiting,
    [OrchestrationEventType.DelegationWaitStarted]: WorkflowStatus.Waiting,
    [OrchestrationEventType.SignalWaitStarted]: WorkflowStatus.Waiting,
    [OrchestrationEventType.SignalAccepted]: WorkflowStatus.Active,
    [OrchestrationEventType.InstanceCompleted]: WorkflowStatus.Completed,
    [OrchestrationEventType.InstanceBlocked]: WorkflowStatus.Blocked,
    [OrchestrationEventType.InstanceSuperseded]: WorkflowStatus.Superseded,
  });
});

it.each([WatchGateVerdictSignal, ResourceTransitionSignal])(
  'marks a stage resumed by %s as watch-driven',
  async (kind) => {
    const { service, baseContext } = await waitingService();
    const id = workflowInstanceId('workflow-1');
    const authority =
      kind === WatchGateVerdictSignal
        ? ({ kind: ApprovalAuthorityKind.Watch, watch: watchId('review') } as const)
        : ({ kind: ApprovalAuthorityKind.Human } as const);
    await service.waitForSignal(
      id,
      {
        signalKind: kind,
        from: [authority],
        resume: { kind: TransitionTargetKind.Stage, stage: stageName('implement') },
      },
      { ...baseContext, commandId: 'priority-wait' },
    );
    const resumed = await service.acceptSignal(
      id,
      {
        kind,
        authority,
        actorId: 'review',
        providerEventId: 'priority-verdict',
        actorDecision: { authorized: true, evidenceId: 'priority-verdict' },
      },
      { ...baseContext, commandId: 'priority-resume' },
    );
    expect(resumed.pendingActivation?.watchDriven).toBe(true);
    expect((await service.listPendingActivations())[0]?.priority).toMatchObject({
      watchDriven: true,
      retried: true,
    });
  },
);
