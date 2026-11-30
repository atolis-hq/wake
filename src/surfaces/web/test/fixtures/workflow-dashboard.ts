import type {
  DashboardMeasurement,
  DashboardOutcome,
  DashboardOutcomeBucket,
  DashboardOutcomeStatistics,
  DashboardPanelId,
  DashboardResolution,
  DashboardResourceBucket,
  DashboardResourceMetric,
  DashboardStageRow,
  DashboardTokenMeasurement,
  DashboardWindowId,
  WorkflowDashboardContext,
  WorkflowDashboardPanelResponse,
} from '../../../api/contracts/analytics-dashboard.js';
import {
  DashboardPanelValue,
  DashboardResolutionValue,
  DashboardResourceValue,
  DashboardWindowValue,
} from '../../../api/contracts/transport-values.js';
import {
  dashboardResolutions,
  dashboardResources,
  dashboardWindows,
} from '../../src/api/dashboard-decoders.js';
import { param } from '../../src/features/analytics-dashboard/dashboard-state.js';

/**
 * Deterministic DEMO data for tests and design review only. It is not production data and is
 * never imported by application code.
 */
export type DashboardScenario =
  /** Mixed outcomes, USD reported for only part of the eligible runs, one explicit zero bucket. */
  | 'partial-usd'
  /** A valid window in which no run started. */
  | 'no-data';

export const fixtureWorkflows = ['bug-fix', 'feature-delivery', 'release'] as const;

const windowHours: Record<DashboardWindowId, number> = {
  [DashboardWindowValue.Day]: 24,
  [DashboardWindowValue.Week]: 168,
  [DashboardWindowValue.Month]: 720,
};
const minute = 60_000;
const bucketMinutes: Record<DashboardResolution, Record<DashboardWindowId, number>> = {
  [DashboardResolutionValue.Auto]: {
    [DashboardWindowValue.Day]: 60,
    [DashboardWindowValue.Week]: 360,
    [DashboardWindowValue.Month]: 1440,
  },
  [DashboardResolutionValue.Detailed]: {
    [DashboardWindowValue.Day]: 15,
    [DashboardWindowValue.Week]: 60,
    [DashboardWindowValue.Month]: 360,
  },
};

export interface FixtureQuery {
  readonly window: DashboardWindowId;
  readonly to: string;
  readonly resolution?: DashboardResolution;
  readonly resource?: DashboardResourceMetric;
  readonly workflow?: string;
}

const allOutcomes: Readonly<Record<DashboardOutcome, number>> = {
  Done: 0,
  Integrated: 0,
  'Execution failed': 0,
  'Activity failed': 0,
  Rejected: 0,
  Blocked: 0,
  Waiting: 0,
  Active: 0,
  Cancelled: 0,
  Ambiguous: 0,
  Other: 0,
};

/** Derives every rate from the counts, using the approved evaluated-run definition. */
export function outcomeStatistics(
  counts: Partial<Record<DashboardOutcome, number>>,
): DashboardOutcomeStatistics {
  const outcomes = { ...allOutcomes, ...counts };
  const runs = Object.values(outcomes).reduce((a, b) => a + b, 0);
  const evaluated =
    outcomes.Done +
    outcomes.Integrated +
    outcomes['Execution failed'] +
    outcomes['Activity failed'] +
    outcomes.Rejected +
    outcomes.Blocked +
    outcomes.Waiting;
  const failures = outcomes['Execution failed'] + outcomes['Activity failed'];
  const rate = (numerator: number, denominator = evaluated) =>
    denominator === 0 ? null : numerator / denominator;
  // Rejection is measured among recognized activity outcomes, so an execution failure
  // (which never produced an activity outcome) is not in its denominator.
  const recognized = evaluated - outcomes['Execution failed'];
  return {
    runs,
    outcomes,
    evaluated,
    excluded: runs - evaluated,
    failures,
    failureRate: rate(failures),
    successRate: rate(outcomes.Done + outcomes.Integrated),
    strictDoneRate: rate(outcomes.Done),
    rejectionRate: rate(outcomes.Rejected, recognized),
  };
}

const nearestRank = (sorted: readonly number[], p: number) =>
  sorted[Math.ceil(p * sorted.length) - 1]!;

/** Measurement from the contributing values; every unmeasured eligible run is `missing`. */
export function measurementOf(
  values: readonly number[],
  eligible: number,
  extra: { readonly invalid?: number; readonly notApplicable?: number } = {},
): DashboardMeasurement {
  const sorted = [...values].sort((a, b) => a - b);
  const total = values.reduce((a, b) => a + b, 0);
  const middle = sorted.length >> 1;
  const invalid = extra.invalid ?? 0;
  return {
    total: values.length === 0 ? null : total,
    mean: values.length === 0 ? null : total / values.length,
    median:
      values.length === 0
        ? null
        : sorted.length % 2 === 1
          ? sorted[middle]!
          : (sorted[middle - 1]! + sorted[middle]!) / 2,
    p90: values.length === 0 ? null : nearestRank(sorted, 0.9),
    contributingCount: values.length,
    eligibleCount: eligible,
    missingCount: eligible - values.length - invalid,
    invalidCount: invalid,
    notApplicableCount: extra.notApplicable ?? 0,
  };
}

function tokensOf(values: readonly number[], eligible: number): DashboardTokenMeasurement {
  const base = measurementOf(values, eligible);
  const share = (fraction: number, covered: number) =>
    measurementOf(
      values.slice(0, covered).map((value) => Math.round(value * fraction)),
      eligible,
    );
  return {
    ...base,
    categories: {
      input: share(0.6, values.length),
      output: share(0.3, values.length),
      cacheRead: share(0.1, Math.max(0, values.length - 1)),
      cacheWrite: share(0.05, 0),
    },
    partialCount: values.length > 0 ? 1 : 0,
  };
}

interface Cell {
  readonly counts: Partial<Record<DashboardOutcome, number>>;
  readonly tokens: readonly number[];
  readonly usd: readonly number[];
  readonly durations: readonly number[];
  readonly agentRuns: number;
}

function cellFor(index: number, scenario: DashboardScenario, scale: number): Cell {
  if (scenario === 'no-data' || index % 11 === 5)
    return { counts: {}, tokens: [], usd: [], durations: [], agentRuns: 0 };
  const runs = Math.max(2, Math.round((3 + ((index * 7) % 9)) * scale));
  const failed = index % 4 === 0 ? 1 : 0;
  const rejected = index % 5 === 0 ? 1 : 0;
  const blocked = index % 6 === 1 ? 1 : 0;
  const waiting = index % 7 === 2 ? 1 : 0;
  const active = index % 13 === 12 ? 1 : 0;
  const integrated = index % 3 === 0 ? 1 : 0;
  const rest = runs - failed - rejected - blocked - waiting - active - integrated;
  const done = Math.max(0, rest);
  const agentRuns = runs - 1;
  const tokenValues = Array.from(
    { length: agentRuns },
    (_, i) => 12_000 + ((index * 977 + i * 1_313) % 9_000),
  );
  // USD is reported for roughly half of the eligible agent runs; one bucket records zero.
  const usdValues =
    index % 9 === 4
      ? [0, 0]
      : tokenValues.slice(0, Math.ceil(agentRuns / 2)).map((tokens) => tokens / 100_000);
  const durationValues = Array.from(
    { length: runs - active },
    (_, i) => 90_000 + ((index * 3_731 + i * 17_017) % 480_000),
  );
  return {
    counts: {
      Done: done,
      Integrated: integrated,
      'Execution failed': failed,
      Rejected: rejected,
      Blocked: blocked,
      Waiting: waiting,
      Active: active,
    },
    tokens: tokenValues,
    usd: usdValues,
    durations: durationValues,
    agentRuns,
  };
}

const resourceMeasures = (cell: Cell) => ({
  tokens: tokensOf(cell.tokens, cell.agentRuns),
  usd: measurementOf(cell.usd, cell.agentRuns, { notApplicable: cell.counts.Done ? 1 : 0 }),
  duration: measurementOf(cell.durations, cell.durations.length),
});

function context(query: FixtureQuery, scenario: DashboardScenario): WorkflowDashboardContext {
  const to = Date.parse(query.to);
  const resolution = query.resolution ?? DashboardResolutionValue.Auto;
  return {
    window: {
      id: query.window,
      from: new Date(to - windowHours[query.window] * 60 * minute).toISOString(),
      to: query.to,
      bucketMs: bucketMinutes[resolution][query.window] * minute,
    },
    filters: {
      workflow: query.workflow ?? null,
      resource: query.resource ?? DashboardResourceValue.Duration,
      resolution,
    },
    // The unfiltered start cohort: a real window with no runs has no workflow names.
    workflows: scenario === 'no-data' ? [] : [...fixtureWorkflows],
  };
}

function cells(query: FixtureQuery, scenario: DashboardScenario) {
  const base = context(query, scenario);
  const from = Date.parse(base.window.from);
  const to = Date.parse(base.window.to);
  const length = Math.round((to - from) / base.window.bucketMs);
  const scale = query.workflow === undefined ? 1 : 0.5;
  return Array.from({ length }, (_, index) => ({
    from: new Date(from + index * base.window.bucketMs).toISOString(),
    to: new Date(from + (index + 1) * base.window.bucketMs).toISOString(),
    partial: false,
    cell: cellFor(index, scenario, scale),
  }));
}

function sumCells(items: readonly Cell[]): Cell {
  const counts: Partial<Record<DashboardOutcome, number>> = {};
  for (const item of items)
    for (const [name, value] of Object.entries(item.counts))
      counts[name as DashboardOutcome] = (counts[name as DashboardOutcome] ?? 0) + value;
  return {
    counts,
    tokens: items.flatMap((item) => item.tokens),
    usd: items.flatMap((item) => item.usd),
    durations: items.flatMap((item) => item.durations),
    agentRuns: items.reduce((a, item) => a + item.agentRuns, 0),
  };
}

/** [workflow, stage, activity, runs an agent, share weight]. Deterministic activities report no tokens or USD. */
const stageDefinitions = [
  ['feature-delivery', 'Implement', 'implement-change', true, 5],
  ['feature-delivery', 'Review', 'review-change', true, 4],
  ['feature-delivery', 'Verify', 'run-checks', false, 3],
  ['bug-fix', 'Implement', 'implement-change', true, 4],
  ['release', 'Publish', 'publish-release', false, 2],
] as const;

/** Splits a whole number by weights with the largest-remainder method, so the parts sum exactly. */
export function apportion(total: number, weights: readonly number[]): readonly number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  const exact = weights.map((weight) => (total * weight) / sum);
  const parts = exact.map(Math.floor);
  const order = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  const remaining = total - parts.reduce((a, b) => a + b, 0);
  for (let i = 0; i < remaining; i += 1) parts[order[i]!.index]! += 1;
  return parts;
}

/**
 * Stage rows are the same cohort as the summary and outcome buckets, split across the visible
 * stages: every outcome count, run count, share and duration observation reconciles exactly.
 * (Token and USD values are illustrative per stage and do not reconcile to the resource trend.)
 */
function stageRows(query: FixtureQuery, scenario: DashboardScenario): readonly DashboardStageRow[] {
  const all = sumCells(cells(query, scenario).map((bucket) => bucket.cell));
  const totalRuns = outcomeStatistics(all.counts).runs;
  if (totalRuns === 0) return [];
  const defined = stageDefinitions.filter(
    ([workflow]) => query.workflow === undefined || workflow === query.workflow,
  );
  // A workflow the fixture has no stages for still gets one row, so the cohort is never lost.
  const visible =
    defined.length > 0 || query.workflow === undefined
      ? defined
      : ([[query.workflow, 'Run', 'run-activity', true, 1]] as const);
  const weights = visible.map(([, , , , weight]) => weight);
  const byOutcome = Object.fromEntries(
    Object.entries(outcomeStatistics(all.counts).outcomes).map(([name, count]) => [
      name,
      apportion(count, weights),
    ]),
  ) as Record<DashboardOutcome, readonly number[]>;
  const stats = visible.map((_, index) =>
    outcomeStatistics(
      Object.fromEntries(
        Object.entries(byOutcome).map(([name, parts]) => [name, parts[index]!]),
      ) as Record<DashboardOutcome, number>,
    ),
  );
  // Duration observations belong to every non-active run, so they split exactly with the rows.
  const eligibleDurations = stats.map((row) => row.runs - row.outcomes.Active);
  let offset = 0;
  return visible
    .map(([workflow, stage, activity, agent], index) => {
      const row = stats[index]!;
      const durations = all.durations.slice(offset, offset + eligibleDurations[index]!);
      offset += eligibleDurations[index]!;
      const eligibleAgent = agent ? row.runs - row.outcomes.Active : 0;
      const tokenValues = Array.from(
        { length: Math.max(0, eligibleAgent - 1) },
        (_, i) => 10_000 + i * 700 + index * 900,
      );
      const usdValues = tokenValues
        .slice(0, Math.floor(tokenValues.length / 2))
        .map((t) => t / 100_000);
      return {
        ...row,
        tokens: tokensOf(tokenValues, eligibleAgent),
        usd: measurementOf(usdValues, eligibleAgent, { notApplicable: agent ? 0 : row.runs }),
        duration: measurementOf(durations, eligibleDurations[index]!),
        key: `${workflow}\u0000${stage}\u0000${activity}`,
        workflow,
        stage,
        activity,
        runShare: row.runs / totalRuns,
      };
    })
    .filter((row) => row.runs > 0);
}

/** The typed response for one panel, exactly as the maintained API publishes it. */
export function panelFixture<Panel extends DashboardPanelId>(
  panel: Panel,
  query: FixtureQuery,
  scenario: DashboardScenario = 'partial-usd',
): Extract<WorkflowDashboardPanelResponse, { panel: Panel }> {
  const base = context(query, scenario);
  const buckets = cells(query, scenario);
  let response: WorkflowDashboardPanelResponse;
  switch (panel as DashboardPanelId) {
    case 'summary': {
      const all = sumCells(buckets.map((bucket) => bucket.cell));
      response = {
        panel: 'summary',
        ...base,
        summary: {
          ...outcomeStatistics(all.counts),
          duration: measurementOf(all.durations, all.durations.length),
        },
      };
      break;
    }
    case 'outcomes':
      response = {
        panel: 'outcomes',
        ...base,
        buckets: buckets.map((bucket): DashboardOutcomeBucket => ({
          from: bucket.from,
          to: bucket.to,
          partial: bucket.partial,
          ...outcomeStatistics(bucket.cell.counts),
        })),
      };
      break;
    case 'resources':
      response = {
        panel: 'resources',
        ...base,
        buckets: buckets.map((bucket): DashboardResourceBucket => ({
          from: bucket.from,
          to: bucket.to,
          partial: bucket.partial,
          ...resourceMeasures(bucket.cell),
        })),
      };
      break;
    case 'stages':
      response = { panel: 'stages', ...base, stages: stageRows(query, scenario) };
      break;
  }
  return response as Extract<WorkflowDashboardPanelResponse, { panel: Panel }>;
}

/** Parses the request's query string the way the API does, for route interception. */
export function fixtureQueryFromUrl(url: URL): { panel: DashboardPanelId; query: FixtureQuery } {
  const get = (name: string) => url.searchParams.get(name) ?? undefined;
  const pick = <Value extends string>(values: readonly Value[], name: string) =>
    values.find((value) => value === get(name));
  const resolution = pick(dashboardResolutions, param.resolution);
  const resource = pick(dashboardResources, param.resource);
  const workflow = get(param.workflow);
  return {
    panel: pick(Object.values(DashboardPanelValue), 'panel') ?? DashboardPanelValue.Summary,
    query: {
      window: pick(dashboardWindows, param.window) ?? DashboardWindowValue.Week,
      to: get('to') ?? '2026-11-29T12:00:00.000Z',
      ...(resolution === undefined ? {} : { resolution }),
      ...(resource === undefined ? {} : { resource }),
      ...(workflow === undefined ? {} : { workflow }),
    },
  };
}

export const fixtureEnvelope = <Data>(data: Data, asOf = '2026-11-29T12:00:00.000Z') => ({
  data,
  meta: { asOf },
});
