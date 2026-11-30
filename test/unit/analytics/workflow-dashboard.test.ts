import { setImmediate } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import {
  ActivityExecutionKind,
  ActivityOutcomeKind,
  activationId,
  activityName,
  type ActivityDescriptor,
} from '../../../src/activities/index.js';
import {
  queryWorkflowDashboard,
  type DashboardWindowId,
  type WorkflowDashboardQuery,
} from '../../../src/analytics/index.js';
import { RunStatus, runId, type RunView } from '../../../src/execution/index.js';
import {
  WorkflowStatus,
  orchestrationGroupId,
  stageName,
  workflowInstanceId,
  workflowName,
  type WorkflowInstanceView,
} from '../../../src/orchestration/index.js';
import { workId } from '../../support/identities.js';

const now = '2026-11-29T12:30:00.000Z';
const query = { window: '7d', resolution: 'auto', resource: 'duration' } as const;
const activities: ActivityDescriptor[] = [
  {
    name: activityName('agent'),
    executionKind: ActivityExecutionKind.Agent,
    outcomeKinds: [],
    resources: [],
  },
  {
    name: activityName('script'),
    executionKind: ActivityExecutionKind.Script,
    outcomeKinds: [],
    resources: [],
  },
];

function run(patch: Partial<RunView> = {}): RunView {
  return {
    runId: runId('test-run'),
    activationId: activationId('activation'),
    activity: activityName('agent'),
    workflowInstanceId: workflowInstanceId('workflow'),
    orchestrationGroupId: orchestrationGroupId('group'),
    attempt: 1,
    status: RunStatus.Succeeded,
    ambiguityAttempts: 0,
    escalated: false,
    startedAt: '2026-11-29T11:00:00.000Z',
    finishedAt: '2026-11-29T12:00:00.000Z',
    stage: 'review',
    outcome: { kind: ActivityOutcomeKind.Done },
    ...patch,
  };
}

function workflow(id = 'workflow', name = 'default'): WorkflowInstanceView {
  return {
    workflowInstanceId: workflowInstanceId(id),
    workflowName: workflowName(name),
    workItemId: workId('dashboard'),
    orchestrationGroupId: orchestrationGroupId('group'),
    status: WorkflowStatus.Completed,
    currentStage: stageName('review'),
    repeatCounts: {},
    retryCounts: {},
    supplementalQueue: [],
    acceptedSignalIds: [],
    operatorRetryCommandIds: [],
    acceptedOutcomes: [],
    acceptedChildCompletionIds: [],
    causalRejectionIds: [],
    childCompletionRecorded: false,
  };
}

function agent(metadata: Record<string, string | number | boolean | null>): Pick<RunView, 'agent'> {
  return { agent: { outcome: 'DONE', displayBody: '', metadata } };
}

function withoutFinish(view: RunView): RunView {
  const { finishedAt: _finishedAt, ...rest } = view;
  return rest;
}

describe('workflow dashboard preview policy', () => {
  it('uses the explicit allowlist with Integrated successful and custom outcomes excluded', async () => {
    const runs = [
      ...Object.values(ActivityOutcomeKind).map((kind) => run({ outcome: { kind } })),
      run({ status: RunStatus.Failed, outcome: { kind: ActivityOutcomeKind.Done } }),
      run({ status: RunStatus.Starting }),
      run({ status: RunStatus.Cancelled }),
      run({ status: RunStatus.Ambiguous }),
      run({ outcome: { kind: 'custom-success' } }),
    ];
    const result = await queryWorkflowDashboard(runs, [], activities, query, now);
    expect(result.summary).toMatchObject({
      runs: 11,
      evaluated: 7,
      excluded: 4,
      failures: 2,
      failureRate: 2 / 7,
      successRate: 2 / 7,
      strictDoneRate: 1 / 7,
      rejectionRate: 1 / 6,
    });
    expect(Object.values(result.summary.outcomes)).toEqual(Array.from({ length: 11 }, () => 1));
    expect(result.buckets.reduce((sum, bucket) => sum + bucket.runs, 0)).toBe(11);
    expect(result.stages[0]?.workflow).toBeNull();
  });

  it('uses recognized succeeded transports for rejection rate, excluding execution failures', async () => {
    const result = await queryWorkflowDashboard(
      [run({ status: RunStatus.Failed }), run({ outcome: { kind: ActivityOutcomeKind.Rejected } })],
      [],
      activities,
      query,
      now,
    );
    expect(result.summary).toMatchObject({ evaluated: 2, failureRate: 0.5, rejectionRate: 1 });
    const onlyFailure = await queryWorkflowDashboard(
      [run({ status: RunStatus.Failed })],
      [],
      activities,
      query,
      now,
    );
    expect(onlyFailure.summary.rejectionRate).toBeNull();
  });

  it('keeps missing, invalid, zero and normalized token categories independent', async () => {
    const runs = [
      run(),
      run(
        agent({
          inputTokens: 0,
          outputTokens: 4,
          cacheReadTokens: -1,
          cacheWriteTokens: null,
          costUsd: 0,
        }),
      ),
      run(agent({ inputTokens: -1, outputTokens: Number.NaN, costUsd: -1 })),
      run({ activity: activityName('script') }),
      run({ activity: activityName('script'), ...agent({ inputTokens: 3, costUsd: 2 }) }),
      run({ activity: activityName('removed-agent') }),
    ];
    const result = await queryWorkflowDashboard(runs, [], activities, query, now);
    expect(result.summary.tokens).toMatchObject({
      total: 7,
      mean: 3.5,
      contributingCount: 2,
      eligibleCount: 5,
      missingCount: 2,
      invalidCount: 1,
      notApplicableCount: 1,
      partialCount: 2,
      categories: {
        input: { total: 3, contributingCount: 2, invalidCount: 1 },
        output: { total: 4, contributingCount: 1, missingCount: 3, invalidCount: 1 },
        cacheRead: { total: null, contributingCount: 0, invalidCount: 1 },
      },
    });
    expect(result.summary.usd).toMatchObject({
      total: 2,
      mean: 1,
      contributingCount: 2,
      eligibleCount: 5,
      missingCount: 2,
      invalidCount: 1,
      notApplicableCount: 1,
    });
    expect(result.summary.duration.contributingCount).toBe(6);
  });

  it('counts only finished valid durations, includes preparation, and returns exact median/nearest-rank p90', async () => {
    const runs = [
      run({
        startedAt: '2026-11-29T12:00:00Z',
        executionStartedAt: '2026-11-29T12:00:00.009Z',
        finishedAt: '2026-11-29T12:00:00.010Z',
      }),
      run({ startedAt: '2026-11-29T12:00:00Z', finishedAt: '2026-11-29T12:00:00.020Z' }),
      run({ status: RunStatus.Started }),
      withoutFinish(run()),
      run({ finishedAt: 'invalid' }),
      run({ finishedAt: '2026-11-29T10:00:00Z' }),
    ];
    const result = await queryWorkflowDashboard(runs, [], activities, query, now);
    expect(result.summary.duration).toEqual({
      total: 30,
      mean: 15,
      median: 15,
      p90: 20,
      contributingCount: 2,
      eligibleCount: 5,
      missingCount: 1,
      invalidCount: 2,
      notApplicableCount: 1,
    });
  });

  it('uses true rolling 168h half-open start cohorts, executing workflow filters, and scoped stage keys', async () => {
    const runs = [
      run({ startedAt: '2026-11-22T12:30:00Z' }),
      run({ startedAt: '2026-11-22T12:29:59.999Z' }),
      run({ startedAt: now }),
      run({ workflowInstanceId: workflowInstanceId('delegated') }),
      run({ activity: activityName('script') }),
      run({ workflowInstanceId: workflowInstanceId('unknown') }),
    ];
    const result = await queryWorkflowDashboard(
      runs,
      [workflow(), workflow('delegated', 'child')],
      activities,
      query,
      now,
    );
    expect(result.window.from).toBe('2026-11-22T12:30:00.000Z');
    expect(result.summary.runs).toBe(4);
    expect(result.stages).toHaveLength(4);
    expect(result.workflows).toEqual(['child', 'default']);
    const filtered = await queryWorkflowDashboard(
      runs,
      [workflow(), workflow('delegated', 'child')],
      activities,
      { ...query, workflow: 'child' },
      now,
    );
    expect(filtered.summary.runs).toBe(1);
    expect(filtered.workflows).toEqual(['child', 'default']);
    expect(filtered.stages[0]).toMatchObject({ workflow: 'child', stage: 'review', runShare: 1 });
  });

  it.each(['1d', '7d', '30d'] satisfies DashboardWindowId[])(
    'clips UTC buckets and bounds auto/detailed %s series',
    async (window) => {
      for (const resolution of ['auto', 'detailed'] as const) {
        const result = await queryWorkflowDashboard(
          [],
          [],
          activities,
          { ...query, window, resolution },
          now,
        );
        expect(result.buckets.length).toBeLessThan(200);
        expect(result.buckets[0]?.from).toBe(result.window.from);
        expect(result.buckets.at(-1)?.to).toBe(now);
        expect(result.buckets.at(-1)?.partial).toBe(window !== '1d' || resolution !== 'detailed');
        expect(result.summary.tokens.total).toBeNull();
        expect(result.summary.failureRate).toBeNull();
        expect(
          result.buckets.every((bucket) => bucket.runs === 0 && bucket.duration.mean === null),
        ).toBe(true);
      }
    },
  );

  it('only computes the requested product and omits unloaded products', async () => {
    const poisoned = run();
    Object.defineProperty(poisoned, 'stage', {
      get() {
        throw new Error('stage unavailable');
      },
    });
    Object.defineProperty(poisoned, 'agent', {
      get() {
        throw new Error('usage unavailable');
      },
    });
    for (const panel of ['summary', 'outcomes'] as const) {
      const result = await queryWorkflowDashboard(
        [poisoned],
        [],
        activities,
        { ...query, panel },
        now,
      );
      expect(result).toMatchObject({ panel });
      expect(result).not.toHaveProperty('stages');
      if (panel === 'summary') expect(result).not.toHaveProperty('buckets');
    }
    await expect(
      queryWorkflowDashboard([poisoned], [], activities, { ...query, panel: 'stages' }, now),
    ).rejects.toThrow('usage unavailable');
    const resources = await queryWorkflowDashboard(
      [run()],
      [],
      activities,
      { ...query, panel: 'resources' },
      now,
    );
    expect(resources).not.toHaveProperty('summary');
    expect(resources).not.toHaveProperty('stages');
    if ('buckets' in resources) expect(resources.buckets[0]).not.toHaveProperty('outcomes');
  });

  it('yields and cancels while processing in-memory batches', async () => {
    const controller = new AbortController();
    const pending = queryWorkflowDashboard(
      Array.from({ length: 2000 }, () => run()),
      [],
      activities,
      { ...query, signal: controller.signal } satisfies WorkflowDashboardQuery,
      now,
    );
    await setImmediate();
    controller.abort(new Error('superseded'));
    await expect(pending).rejects.toThrow('superseded');
  });
});
