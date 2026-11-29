import { ActivityOutcomeKind } from '../../activities/index.js';
import { defineClosedVocabulary, type ReportQuery, type ValueOf } from '../../kernel/index.js';
import type { RunView } from '../contracts/views.js';
import { RunStatus } from '../contracts/vocabulary.js';

export const RunReportId = defineClosedVocabulary({
  Duration: 'run-duration',
  Outcomes: 'run-outcomes-over-time',
  Usage: 'token-and-cost-usage',
  Breakdown: 'run-breakdowns-by-dimension',
} as const);

const durationDescriptor = { id: RunReportId.Duration, title: 'Run duration' };

export const RunUsageMeasure = defineClosedVocabulary({
  Tokens: 'total-tokens',
  CostUsd: 'total-cost-usd',
} as const);
const usageSeries = [
  { id: RunUsageMeasure.Tokens, title: 'Total tokens', unit: 'tokens' },
  { id: RunUsageMeasure.CostUsd, title: 'Total cost (USD)', unit: 'USD' },
];
const usageDescriptor = { id: RunReportId.Usage, title: 'Token and cost usage' };

export const RunReportDimension = defineClosedVocabulary({
  Action: 'run-action',
  Stage: 'run-stage',
  Runner: 'run-runner',
  Model: 'run-model',
  Repository: 'run-repository',
  RunnerPool: 'run-runner-pool',
} as const);

export { RunReportValue } from '../contracts/run-report-value.js';
const dimensions = [
  { id: RunReportDimension.Action, title: 'Action', value: (run: RunView) => run.activity },
  { id: RunReportDimension.Stage, title: 'Stage', value: (run: RunView) => run.stage },
  { id: RunReportDimension.Runner, title: 'Runner', value: (run: RunView) => run.runner?.name },
  { id: RunReportDimension.Model, title: 'Model', value: (run: RunView) => run.runner?.model },
  {
    id: RunReportDimension.Repository,
    title: 'Repository',
    value: (_run: RunView): string | undefined => undefined,
  },
  {
    id: RunReportDimension.RunnerPool,
    title: 'Runner pool',
    value: (run: RunView) => run.runner?.pool,
  },
];

export type RunRepositoryLookup = (
  query: ReportQuery,
) => Promise<(run: RunView) => string | undefined>;

export const RunReportOutcome = defineClosedVocabulary({
  Completed: 'completed',
  Blocked: 'blocked',
  AwaitingApproval: 'awaiting-approval',
  Failed: 'failed',
  Other: 'other',
} as const);

export type RunReportOutcome = ValueOf<typeof RunReportOutcome>;
const series = [
  { id: RunReportOutcome.Completed, title: 'Completed' },
  { id: RunReportOutcome.Blocked, title: 'Blocked' },
  { id: RunReportOutcome.AwaitingApproval, title: 'Awaiting approval' },
  { id: RunReportOutcome.Failed, title: 'Failed' },
  { id: RunReportOutcome.Other, title: 'Other' },
];

export interface RunSummary {
  readonly runs: number;
  readonly completed: number;
  readonly blockedOrAwaitingApproval: number;
  readonly failed: number;
  readonly totalTokens: number;
  readonly totalCostUsd: number;
  readonly medianRunDurationMs: number | null;
}

export function runReportOutcome(run: RunView): RunReportOutcome {
  if (run.status === RunStatus.Failed) return RunReportOutcome.Failed;
  if (run.status !== RunStatus.Succeeded) return RunReportOutcome.Other;
  switch (run.outcome?.kind) {
    case ActivityOutcomeKind.Done:
      return RunReportOutcome.Completed;
    case ActivityOutcomeKind.Blocked:
      return RunReportOutcome.Blocked;
    case ActivityOutcomeKind.Waiting:
      return RunReportOutcome.AwaitingApproval;
    case ActivityOutcomeKind.Failed:
    case ActivityOutcomeKind.Rejected:
      return RunReportOutcome.Failed;
    default:
      return RunReportOutcome.Other;
  }
}

export { dimensions, durationDescriptor, series, usageDescriptor, usageSeries };
