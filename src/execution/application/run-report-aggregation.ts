import { yieldScan } from '@atolis-hq/eventing';
import {
  median,
  type BreakdownReport,
  type DurationReport,
  type ReportQuery,
  type ValueOf,
} from '../../kernel/index.js';
import { RunReportValue } from '../contracts/run-report-value.js';
import type { RunView } from '../contracts/views.js';
import { collectDurations, runDuration } from './run-duration.js';
import { runBreakdownMetrics } from './run-metrics.js';

import {
  RunReportDimension,
  RunReportId,
  RunReportOutcome,
  RunUsageMeasure,
  dimensions,
  durationDescriptor,
  runReportOutcome,
  series,
  usageDescriptor,
  usageSeries,
  type RunRepositoryLookup,
} from './run-report-definitions.js';

export {
  RunReportDimension,
  RunReportId,
  RunReportOutcome,
  RunReportValue,
  RunUsageMeasure,
  runReportOutcome,
  type RunRepositoryLookup,
  type RunSummary,
} from './run-report-definitions.js';

/** Undefined selects all products for journal-reader compatibility; null selects summary only. */
export async function aggregateRunAnalytics(
  records: Iterable<RunView>,
  query: ReportQuery,
  repositories?: RunRepositoryLookup,
  product?: ValueOf<typeof RunReportId> | null,
) {
  const repositoryForRun =
    product === undefined || product === RunReportId.Breakdown
      ? await repositories?.(query)
      : undefined;
  const accumulator = new RunAnalyticsAccumulator(query, product, repositoryForRun);
  let processed = 0;
  for (const run of records) {
    if (processed++ % 100 === 0) await yieldScan(query.signal);
    accumulator.add(run);
  }
  return accumulator.result();
}

class RunAnalyticsAccumulator {
  private readonly from: number;
  private readonly to: number;
  private readonly first: number;
  private readonly buckets: ReturnType<typeof outcomeBuckets>;
  private readonly usageBuckets: { from: string; to: string; values: Record<string, number> }[];
  private readonly totals = Object.fromEntries(series.map(({ id }) => [id, 0]));
  private readonly counts = dimensions.map(() => new Map<string, BreakdownTotals>());
  private readonly durationData: ReturnType<typeof collectDurations>;
  private readonly summaryDurations: number[] = [];
  private readonly summary: boolean;
  private readonly outcomes: boolean;
  private readonly usage: boolean;
  private readonly breakdown: boolean;
  private readonly durationReport: boolean;
  private runs = 0;
  private totalTokens = 0;
  private totalCostUsd = 0;

  constructor(
    private readonly query: ReportQuery,
    product: ValueOf<typeof RunReportId> | null | undefined,
    private readonly repositoryForRun?: (run: RunView) => string | undefined,
  ) {
    const all = product === undefined;
    this.summary = all || product === null;
    this.outcomes = this.summary || product === RunReportId.Outcomes;
    this.usage = this.summary || product === RunReportId.Usage;
    this.breakdown = all || product === RunReportId.Breakdown;
    this.durationReport = all || product === RunReportId.Duration;
    this.from = Date.parse(query.window.from);
    this.to = Date.parse(query.window.to);
    this.first = Math.floor(this.from / query.window.bucketMs) * query.window.bucketMs;
    this.buckets = outcomeBuckets(this.first, this.to, query.window.bucketMs);
    this.usageBuckets = this.buckets.map(({ from, to }) => ({
      from,
      to,
      values: { [RunUsageMeasure.Tokens]: 0, [RunUsageMeasure.CostUsd]: 0 },
    }));
    this.durationData = collectDurations(query, this.buckets, dimensions, durationDescriptor);
  }

  add(run: RunView) {
    const start = Date.parse(run.startedAt);
    if (!(start >= this.from && start < this.to)) return;
    const index = Math.floor((start - this.first) / this.query.window.bucketMs);
    if (this.outcomes) {
      const outcome = runReportOutcome(run);
      this.totals[outcome]!++;
      this.buckets[index]!.values[outcome]!++;
    }
    this.runs++;
    if (this.usage || this.breakdown) this.addMetrics(run, index);
    if (this.durationReport) this.durationData.add(run, index);
    else if (this.summary) {
      const duration = runDuration(run);
      if (duration !== null) this.summaryDurations.push(duration);
    }
  }

  private addMetrics(run: RunView, index: number) {
    const metrics = runBreakdownMetrics(run);
    if (this.breakdown) countDimensions(run, this.counts, metrics, this.repositoryForRun);
    this.totalTokens += metrics.tokens;
    this.totalCostUsd += metrics.costUsd;
    if (this.usage) {
      this.usageBuckets[index]!.values[RunUsageMeasure.Tokens]! += metrics.tokens;
      this.usageBuckets[index]!.values[RunUsageMeasure.CostUsd]! += metrics.costUsd;
    }
  }

  async result() {
    const duration: DurationReport = this.durationReport
      ? await this.durationData.report()
      : {
          report: durationDescriptor,
          window: this.query.window,
          statistics: { count: 0, medianMs: null, averageMs: null },
          groups: [],
          buckets: [],
        };
    this.query.signal?.throwIfAborted();
    return {
      duration,
      report: {
        report: { id: RunReportId.Outcomes, title: 'Run outcomes over time' },
        window: this.query.window,
        series,
        totals: this.totals,
        buckets: this.buckets,
      },
      usage: {
        report: usageDescriptor,
        window: this.query.window,
        series: usageSeries,
        totals: {
          [RunUsageMeasure.Tokens]: this.totalTokens,
          [RunUsageMeasure.CostUsd]: this.totalCostUsd,
        },
        buckets: this.usageBuckets,
      },
      breakdown: runBreakdown(this.query, this.runs, this.counts),
      summary: {
        runs: this.runs,
        completed: this.totals[RunReportOutcome.Completed]!,
        blockedOrAwaitingApproval:
          this.totals[RunReportOutcome.Blocked]! + this.totals[RunReportOutcome.AwaitingApproval]!,
        failed: this.totals[RunReportOutcome.Failed]!,
        totalTokens: this.totalTokens,
        totalCostUsd: this.totalCostUsd,
        medianRunDurationMs: this.durationReport
          ? duration.statistics.medianMs
          : await median(this.summaryDurations, () => yieldScan(this.query.signal)),
      },
    };
  }
}

function runBreakdown(
  query: ReportQuery,
  runs: number,
  counts: readonly Map<string, BreakdownTotals>[],
): BreakdownReport {
  return {
    report: { id: RunReportId.Breakdown, title: 'Run breakdowns by dimension' },
    window: query.window,
    total: runs,
    dimensions: dimensions.map(({ id, title }, index) => ({
      id,
      title,
      rows: [...counts[index]!.entries()]
        .sort(([a, ac], [b, bc]) => bc.count - ac.count || (a < b ? -1 : a > b ? 1 : 0))
        .map(([value, metrics]) => ({ value, ...metrics, share: metrics.count / runs })),
    })),
  };
}

function outcomeBuckets(first: number, to: number, bucketMs: number) {
  const buckets = [];
  for (let start = first; start < to; start += bucketMs)
    buckets.push({
      from: new Date(start).toISOString(),
      to: new Date(start + bucketMs).toISOString(),
      values: Object.fromEntries(series.map(({ id }) => [id, 0])),
    });
  return buckets;
}

type BreakdownTotals = Omit<
  BreakdownReport['dimensions'][number]['rows'][number],
  'value' | 'share'
>;

function countDimensions(
  run: RunView,
  counts: readonly Map<string, BreakdownTotals>[],
  metrics: BreakdownTotals,
  repositoryForRun?: (run: RunView) => string | undefined,
) {
  dimensions.forEach((dimension, index) => {
    const value =
      (dimension.id === RunReportDimension.Repository
        ? repositoryForRun?.(run)
        : dimension.value(run)) ?? RunReportValue.Unknown;
    const groups = counts[index]!;
    const previous = groups.get(value);
    groups.set(
      value,
      previous === undefined
        ? { ...metrics }
        : {
            count: previous.count + metrics.count,
            tokens: previous.tokens + metrics.tokens,
            costUsd: previous.costUsd + metrics.costUsd,
            durationMs: previous.durationMs + metrics.durationMs,
            tokenRuns: previous.tokenRuns + metrics.tokenRuns,
            costRuns: previous.costRuns + metrics.costRuns,
            durationRuns: previous.durationRuns + metrics.durationRuns,
          },
    );
  });
}
