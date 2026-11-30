import { yieldScan } from '@atolis-hq/eventing';
import {
  ActivityExecutionKind,
  ActivityOutcomeKind,
  type ActivityDescriptor,
} from '../activities/index.js';
import {
  RunStatus,
  isActiveRunStatus,
  type AgentRunResponse,
  type RunView,
} from '../execution/index.js';
import type { WorkflowInstanceView } from '../orchestration/index.js';
import type {
  DashboardMeasurement,
  DashboardOutcome,
  DashboardOutcomeStatistics,
  DashboardStageRow,
  WorkflowDashboardPanelResponse,
  WorkflowDashboardQuery,
  WorkflowDashboardResponse,
} from './contracts.js';
import {
  DashboardPanelId,
  DashboardResolution,
  DashboardTokenCategory,
  DashboardWindowId,
  DashboardOutcome as Outcome,
  type DashboardAggregate,
} from './contracts.js';

const hour = 3_600_000;
const windows = {
  [DashboardWindowId.Day]: {
    span: 24 * hour,
    [DashboardResolution.Auto]: hour,
    [DashboardResolution.Detailed]: hour / 4,
  },
  [DashboardWindowId.Week]: {
    span: 168 * hour,
    [DashboardResolution.Auto]: 6 * hour,
    [DashboardResolution.Detailed]: hour,
  },
  [DashboardWindowId.Month]: {
    span: 720 * hour,
    [DashboardResolution.Auto]: 24 * hour,
    [DashboardResolution.Detailed]: 6 * hour,
  },
};
const categories = Object.values(DashboardTokenCategory);

type Observation = number | 'missing' | 'invalid' | 'not-applicable';

/** Pure read-side query over one population; no operational report policy is reused. */
export async function queryWorkflowDashboard(
  runs: Iterable<RunView>,
  workflows: Iterable<WorkflowInstanceView>,
  activities: readonly ActivityDescriptor[],
  query: WorkflowDashboardQuery & { readonly panel?: undefined },
  now: string,
): Promise<WorkflowDashboardResponse>;

export async function queryWorkflowDashboard(
  runs: Iterable<RunView>,
  workflows: Iterable<WorkflowInstanceView>,
  activities: readonly ActivityDescriptor[],
  query: WorkflowDashboardQuery,
  now: string,
): Promise<WorkflowDashboardResponse | WorkflowDashboardPanelResponse>;

export async function queryWorkflowDashboard(
  runs: Iterable<RunView>,
  workflows: Iterable<WorkflowInstanceView>,
  activities: readonly ActivityDescriptor[],
  query: WorkflowDashboardQuery,
  now: string,
): Promise<WorkflowDashboardResponse | WorkflowDashboardPanelResponse> {
  const names = new Map<string, string>();
  let processed = 0;
  for (const workflow of workflows) {
    if (processed++ % 100 === 0) await yieldScan(query.signal);
    names.set(workflow.workflowInstanceId, workflow.workflowName);
  }
  const accumulator = new DashboardQuery(query, now, names, activities);
  for (const run of runs) {
    if (processed++ % 100 === 0) await yieldScan(query.signal);
    accumulator.add(run);
  }
  await yieldScan(query.signal);
  return accumulator.result();
}

class DashboardQuery {
  private readonly from: number;
  private readonly to: number;
  private readonly first: number;
  private readonly bucketMs: number;
  private readonly plan;
  private readonly kinds;
  private readonly available = new Set<string>();
  private readonly summary = new Aggregate();
  private totalRuns = 0;
  private readonly buckets;
  private readonly groups = new Map<
    string,
    { workflow: string | null; stage: string | null; activity: string; aggregate: Aggregate }
  >();

  constructor(
    private readonly query: WorkflowDashboardQuery,
    now: string,
    private readonly names: ReadonlyMap<string, string>,
    activities: readonly ActivityDescriptor[],
  ) {
    const policy = windows[query.window];
    this.to = Date.parse(query.to ?? now);
    if (!Number.isFinite(this.to)) throw new Error('Invalid dashboard end time');
    this.from = this.to - policy.span;
    this.bucketMs = policy[query.resolution];
    this.first = Math.floor(this.from / this.bucketMs) * this.bucketMs;
    this.plan = products(query.panel);
    this.kinds = new Map(activities.map((activity) => [activity.name, activity.executionKind]));
    this.buckets = Array.from(
      { length: this.plan.buckets ? Math.ceil((this.to - this.first) / this.bucketMs) : 0 },
      (_, index) => ({ start: this.first + index * this.bucketMs, aggregate: new Aggregate() }),
    );
  }

  add(run: RunView) {
    const started = Date.parse(run.startedAt);
    if (!Number.isFinite(started) || started < this.from || started >= this.to) return;
    const workflow = this.names.get(run.workflowInstanceId) ?? null;
    if (workflow !== null) this.available.add(workflow);
    if (this.query.workflow !== undefined && this.query.workflow !== workflow) return;
    this.totalRuns++;
    this.addSelected(run, workflow, started);
  }

  private addSelected(run: RunView, workflow: string | null, started: number) {
    const outcome = this.plan.counts ? classifyOutcome(run) : undefined;
    const measured = this.plan.measurements
      ? measurements(run, this.kinds.get(run.activity))
      : undefined;
    if (this.plan.summary) this.addSummary(run, outcome!, measured);
    const bucket = this.buckets[Math.floor((started - this.first) / this.bucketMs)];
    if (this.plan.outcomes) bucket!.aggregate.addOutcome(outcome!);
    if (this.plan.resources) bucket!.aggregate.addMeasurements(measured!);
    if (this.plan.stages) {
      const group = this.group(run, workflow);
      group.aggregate.addOutcome(outcome!);
      group.aggregate.addMeasurements(measured!);
    }
  }

  private addSummary(
    run: RunView,
    outcome: DashboardOutcome,
    measured: ReturnType<typeof measurements> | undefined,
  ) {
    this.summary.addOutcome(outcome);
    if (this.plan.full) this.summary.addMeasurements(measured!);
    else this.summary.addDuration(durationObservation(run));
  }

  private group(run: RunView, workflow: string | null) {
    const stage = run.stage ?? null;
    const key = JSON.stringify([workflow, stage, run.activity]);
    let group = this.groups.get(key);
    if (group === undefined) {
      group = { workflow, stage, activity: run.activity, aggregate: new Aggregate() };
      this.groups.set(key, group);
    }
    return group;
  }

  private bounds(start: number) {
    return {
      from: new Date(Math.max(this.from, start)).toISOString(),
      to: new Date(Math.min(this.to, start + this.bucketMs)).toISOString(),
      partial: start < this.from || start + this.bucketMs > this.to,
    };
  }

  async result(): Promise<WorkflowDashboardResponse | WorkflowDashboardPanelResponse> {
    const context = {
      window: {
        id: this.query.window,
        from: new Date(this.from).toISOString(),
        to: new Date(this.to).toISOString(),
        bucketMs: this.bucketMs,
      },
      filters: {
        workflow: this.query.workflow ?? null,
        resource: this.query.resource,
        resolution: this.query.resolution,
      },
      workflows: [...this.available].sort(),
    };
    switch (this.query.panel) {
      case undefined:
      case DashboardPanelId.Stages:
        break;
      case DashboardPanelId.Summary:
        return { ...context, panel: this.query.panel, summary: this.summary.summaryResult() };
      case DashboardPanelId.Outcomes:
        return {
          ...context,
          panel: this.query.panel,
          buckets: this.buckets.map(({ start, aggregate }) => ({
            ...this.bounds(start),
            ...aggregate.outcomeResult(),
          })),
        };
      case DashboardPanelId.Resources:
        return {
          ...context,
          panel: this.query.panel,
          buckets: this.buckets.map(({ start, aggregate }) => ({
            ...this.bounds(start),
            ...aggregate.resourceResult(),
          })),
        };
    }
    const stages = await this.stageRows();
    if (this.query.panel === DashboardPanelId.Stages)
      return { ...context, panel: this.query.panel, stages };
    return {
      ...context,
      summary: this.summary.result(),
      buckets: this.buckets.map(({ start, aggregate }) => ({
        ...this.bounds(start),
        ...aggregate.result(),
      })),
      stages,
    };
  }

  private async stageRows() {
    const stages: DashboardStageRow[] = [];
    let processed = 0;
    for (const [key, group] of this.groups) {
      if (processed++ % 100 === 0) await yieldScan(this.query.signal);
      stages.push({
        key,
        workflow: group.workflow,
        stage: group.stage,
        activity: group.activity,
        runShare: group.aggregate.runs / this.totalRuns,
        ...group.aggregate.result(),
      });
    }
    stages.sort((left, right) => left.key.localeCompare(right.key));
    await yieldScan(this.query.signal);
    return stages;
  }
}

function products(panel: WorkflowDashboardQuery['panel']) {
  const full = panel === undefined;
  const summary = full || panel === DashboardPanelId.Summary;
  const outcomes = full || panel === DashboardPanelId.Outcomes;
  const resources = full || panel === DashboardPanelId.Resources;
  const stages = full || panel === DashboardPanelId.Stages;
  return {
    full,
    summary,
    outcomes,
    resources,
    stages,
    counts: summary || outcomes || stages,
    measurements: resources || stages,
    buckets: outcomes || resources,
  };
}

function classifyOutcome(run: RunView): DashboardOutcome {
  if (run.status === RunStatus.Failed) return Outcome.ExecutionFailed;
  if (isActiveRunStatus(run.status)) return Outcome.Active;
  if (run.status === RunStatus.Cancelled) return Outcome.Cancelled;
  if (run.status === RunStatus.Ambiguous) return Outcome.Ambiguous;
  if (run.status !== RunStatus.Succeeded) return Outcome.Other;
  return activityOutcomes.get(run.outcome?.kind ?? '') ?? Outcome.Other;
}

const activityOutcomes = new Map<string, DashboardOutcome>([
  [ActivityOutcomeKind.Done, Outcome.Done],
  [ActivityOutcomeKind.Integrated, Outcome.Integrated],
  [ActivityOutcomeKind.Failed, Outcome.ActivityFailed],
  [ActivityOutcomeKind.Rejected, Outcome.Rejected],
  [ActivityOutcomeKind.Blocked, Outcome.Blocked],
  [ActivityOutcomeKind.Waiting, Outcome.Waiting],
]);

function observation(value: string | number | boolean | null | undefined): Observation {
  if (value === undefined || value === null) return 'missing';
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 'invalid';
}

function measurements(run: RunView, kind: ActivityExecutionKind | undefined) {
  const metadata = run.agent?.metadata;
  const tokens = tokenCounters(metadata);
  const nonAgent = kind !== undefined && kind !== ActivityExecutionKind.Agent;
  const values = categories.map((category) => tokens[category]);
  const valid = values.filter((value): value is number => typeof value === 'number');
  const tokenTotal = tokenObservation(valid, values, nonAgent);
  if (tokenTotal === 'not-applicable')
    for (const category of categories) tokens[category] = 'not-applicable';
  const cost = observation(metadata?.costUsd);
  const usd = cost === 'missing' && nonAgent ? 'not-applicable' : cost;
  return {
    tokens,
    tokenTotal,
    usd,
    duration: durationObservation(run),
    partial: valid.length > 0 && valid.length < 4,
  };
}

function tokenCounters(metadata: AgentRunResponse['metadata'] | undefined) {
  return {
    input: observation(metadata?.inputTokens),
    output: observation(metadata?.outputTokens),
    cacheRead: observation(metadata?.cacheReadTokens),
    cacheWrite: observation(metadata?.cacheWriteTokens),
  };
}

function tokenObservation(
  valid: readonly number[],
  values: readonly Observation[],
  nonAgent: boolean,
): Observation {
  if (valid.length > 0) return observation(valid.reduce((total, value) => total + value, 0));
  if (values.includes('invalid')) return 'invalid';
  return nonAgent ? 'not-applicable' : 'missing';
}

function durationObservation(run: RunView): Observation {
  if (isActiveRunStatus(run.status)) return 'not-applicable';
  return run.finishedAt === undefined
    ? 'missing'
    : observation(Date.parse(run.finishedAt) - Date.parse(run.startedAt));
}

class Measurement {
  private readonly values: number[] = [];
  private missingCount = 0;
  private invalidCount = 0;
  private notApplicableCount = 0;

  add(value: Observation) {
    if (typeof value === 'number') this.values.push(value);
    else if (value === 'missing') this.missingCount++;
    else if (value === 'invalid') this.invalidCount++;
    else this.notApplicableCount++;
  }

  result(): DashboardMeasurement {
    const values = this.values.sort((left, right) => left - right);
    const count = values.length;
    const total = count === 0 ? null : values.reduce((sum, value) => sum + value, 0);
    return {
      total,
      mean: total === null ? null : total / count,
      median:
        count === 0
          ? null
          : (values[Math.floor((count - 1) / 2)]! + values[Math.floor(count / 2)]!) / 2,
      p90: count === 0 ? null : values[Math.ceil(0.9 * count) - 1]!,
      contributingCount: count,
      eligibleCount: count + this.missingCount + this.invalidCount,
      missingCount: this.missingCount,
      invalidCount: this.invalidCount,
      notApplicableCount: this.notApplicableCount,
    };
  }
}

class Aggregate {
  runs = 0;
  private readonly outcomes: Record<DashboardOutcome, number> = {
    [Outcome.Done]: 0,
    [Outcome.Integrated]: 0,
    [Outcome.ExecutionFailed]: 0,
    [Outcome.ActivityFailed]: 0,
    [Outcome.Rejected]: 0,
    [Outcome.Blocked]: 0,
    [Outcome.Waiting]: 0,
    [Outcome.Active]: 0,
    [Outcome.Cancelled]: 0,
    [Outcome.Ambiguous]: 0,
    [Outcome.Other]: 0,
  };

  private readonly tokens = new Measurement();
  private readonly usd = new Measurement();
  private readonly duration = new Measurement();
  private readonly tokenCategories = {
    input: new Measurement(),
    output: new Measurement(),
    cacheRead: new Measurement(),
    cacheWrite: new Measurement(),
  };

  private partialCount = 0;

  addOutcome(outcome: DashboardOutcome) {
    this.runs++;
    this.outcomes[outcome]++;
  }

  addDuration(duration: Observation) {
    this.duration.add(duration);
  }

  addMeasurements(measured: ReturnType<typeof measurements>) {
    this.tokens.add(measured.tokenTotal);
    this.usd.add(measured.usd);
    this.duration.add(measured.duration);
    for (const category of categories)
      this.tokenCategories[category].add(measured.tokens[category]);
    if (measured.partial) this.partialCount++;
  }

  outcomeResult(): DashboardOutcomeStatistics {
    const counts = this.outcomes;
    const failures = counts[Outcome.ExecutionFailed] + counts[Outcome.ActivityFailed];
    const evaluated =
      counts[Outcome.Done] +
      counts[Outcome.Integrated] +
      failures +
      counts[Outcome.Rejected] +
      counts[Outcome.Blocked] +
      counts[Outcome.Waiting];
    const rate = (numerator: number) => (evaluated === 0 ? null : numerator / evaluated);
    return {
      runs: this.runs,
      outcomes: { ...counts },
      evaluated,
      excluded: this.runs - evaluated,
      failures,
      failureRate: rate(failures),
      successRate: rate(counts[Outcome.Done] + counts[Outcome.Integrated]),
      strictDoneRate: rate(counts[Outcome.Done]),
      rejectionRate: rejectionRate(
        counts[Outcome.Rejected],
        evaluated - counts[Outcome.ExecutionFailed],
      ),
    };
  }

  summaryResult() {
    return { ...this.outcomeResult(), duration: this.duration.result() };
  }

  result(): DashboardAggregate {
    return { ...this.outcomeResult(), ...this.resourceResult() };
  }

  resourceResult() {
    return {
      tokens: {
        ...this.tokens.result(),
        categories: {
          input: this.tokenCategories.input.result(),
          output: this.tokenCategories.output.result(),
          cacheRead: this.tokenCategories.cacheRead.result(),
          cacheWrite: this.tokenCategories.cacheWrite.result(),
        },
        partialCount: this.partialCount,
      },
      usd: this.usd.result(),
      duration: this.duration.result(),
    };
  }
}

function rejectionRate(rejected: number, recognizedSucceeded: number) {
  return recognizedSucceeded === 0 ? null : rejected / recognizedSucceeded;
}
