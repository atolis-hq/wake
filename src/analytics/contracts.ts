import { defineClosedVocabulary, type ValueOf } from '../kernel/index.js';

export const DashboardWindowId = defineClosedVocabulary({
  Day: '1d',
  Week: '7d',
  Month: '30d',
} as const);

export type DashboardWindowId = ValueOf<typeof DashboardWindowId>;

export const DashboardResourceMetric = {
  Tokens: 'tokens',
  Usd: 'usd',
  Duration: 'duration',
} as const;

export type DashboardResourceMetric = ValueOf<typeof DashboardResourceMetric>;

export const DashboardResolution = defineClosedVocabulary({
  Auto: 'auto',
  Detailed: 'detailed',
} as const);

export type DashboardResolution = ValueOf<typeof DashboardResolution>;

const dashboardOutputCategoryShape = { output: true };

export const DashboardTokenCategory = {
  Input: 'input',
  Output: Object.keys(
    dashboardOutputCategoryShape,
  )[0]! as keyof typeof dashboardOutputCategoryShape,
  CacheRead: 'cacheRead',
  CacheWrite: 'cacheWrite',
} as const;

export type DashboardTokenCategory = ValueOf<typeof DashboardTokenCategory>;

export const DashboardPanelId = {
  Summary: 'summary',
  Outcomes: 'outcomes',
  Resources: 'resources',
  Stages: 'stages',
} as const;

export type DashboardPanelId = ValueOf<typeof DashboardPanelId>;

export interface WorkflowDashboardQuery {
  readonly panel?: DashboardPanelId;
  readonly window: DashboardWindowId;
  /** Absolute UTC RFC 3339 instant. Omitted means the application's current time. */
  readonly to?: string;
  readonly resolution: DashboardResolution;
  /** Executing workflow name; omitted means all workflows, null associations are Unknown. */
  readonly workflow?: string;
  readonly resource: DashboardResourceMetric;
  readonly signal?: AbortSignal;
}

export const DashboardOutcome = {
  Done: 'Done',
  Integrated: 'Integrated',
  ExecutionFailed: 'Execution failed',
  ActivityFailed: 'Activity failed',
  Rejected: 'Rejected',
  Blocked: 'Blocked',
  Waiting: 'Waiting',
  Active: 'Active',
  Cancelled: 'Cancelled',
  Ambiguous: 'Ambiguous',
  Other: 'Other',
} as const;

export type DashboardOutcome = ValueOf<typeof DashboardOutcome>;

export interface DashboardMeasurement {
  readonly total: number | null;
  readonly mean: number | null;
  readonly median: number | null;
  readonly p90: number | null;
  readonly contributingCount: number;
  readonly eligibleCount: number;
  readonly missingCount: number;
  readonly invalidCount: number;
  readonly notApplicableCount: number;
}

export interface DashboardTokenMeasurement extends DashboardMeasurement {
  /** Coverage of retained normalized counters, not original provider field presence. */
  readonly categories: Readonly<Record<DashboardTokenCategory, DashboardMeasurement>>;
  readonly partialCount: number;
}

export interface DashboardAggregate {
  readonly runs: number;
  readonly outcomes: Readonly<Record<DashboardOutcome, number>>;
  readonly evaluated: number;
  readonly excluded: number;
  readonly failures: number;
  /** Rates are fractions in [0, 1], null when their own denominator is zero. */
  readonly failureRate: number | null;
  readonly successRate: number | null;
  readonly strictDoneRate: number | null;
  /** Rejected / recognized succeeded-transport outcomes; execution failures are excluded. */
  readonly rejectionRate: number | null;
  readonly tokens: DashboardTokenMeasurement;
  readonly usd: DashboardMeasurement;
  readonly duration: DashboardMeasurement;
}

export interface DashboardBucket extends DashboardAggregate {
  readonly from: string;
  readonly to: string;
  readonly partial: boolean;
}

export interface DashboardStageRow extends DashboardAggregate {
  /** Collision-safe grouping by executing workflow, stage, and activity. */
  readonly key: string;
  readonly workflow: string | null;
  readonly stage: string | null;
  readonly activity: string;
  readonly runShare: number;
}

/** The endpoint uses the standard { data: WorkflowDashboardResponse, meta } envelope. */
export interface WorkflowDashboardResponse {
  readonly window: {
    readonly id: DashboardWindowId;
    readonly from: string;
    readonly to: string;
    readonly bucketMs: number;
  };
  readonly filters: {
    readonly workflow: string | null;
    readonly resource: DashboardResourceMetric;
    readonly resolution: DashboardResolution;
  };
  /** Names available in the unfiltered start cohort, sorted lexically. */
  readonly workflows: readonly string[];
  readonly summary: DashboardAggregate;
  readonly buckets: readonly DashboardBucket[];
  readonly stages: readonly DashboardStageRow[];
}

export type DashboardOutcomeStatistics = Pick<
  DashboardAggregate,
  | 'runs'
  | 'outcomes'
  | 'evaluated'
  | 'excluded'
  | 'failures'
  | 'failureRate'
  | 'successRate'
  | 'strictDoneRate'
  | 'rejectionRate'
>;

export type DashboardSummary = DashboardOutcomeStatistics & {
  readonly duration: DashboardMeasurement;
};

export type DashboardOutcomeBucket = DashboardOutcomeStatistics &
  Pick<DashboardBucket, 'from' | 'to' | 'partial'>;

export type DashboardResourceBucket = Pick<
  DashboardBucket,
  'from' | 'to' | 'partial' | 'tokens' | 'usd' | 'duration'
>;

export type WorkflowDashboardContext = Pick<
  WorkflowDashboardResponse,
  'window' | 'filters' | 'workflows'
>;

/** Independent panel products; absent products are omitted, never filled with zeros. */
export type WorkflowDashboardPanelResponse = WorkflowDashboardContext &
  (
    | { readonly panel: typeof DashboardPanelId.Summary; readonly summary: DashboardSummary }
    | {
        readonly panel: typeof DashboardPanelId.Outcomes;
        readonly buckets: readonly DashboardOutcomeBucket[];
      }
    | {
        readonly panel: typeof DashboardPanelId.Resources;
        readonly buckets: readonly DashboardResourceBucket[];
      }
    | {
        readonly panel: typeof DashboardPanelId.Stages;
        readonly stages: readonly DashboardStageRow[];
      }
  );
