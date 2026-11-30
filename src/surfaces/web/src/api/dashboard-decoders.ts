import type {
  DashboardMeasurement,
  DashboardOutcome,
  DashboardOutcomeBucket,
  DashboardOutcomeStatistics,
  DashboardPanelId,
  DashboardResourceBucket,
  DashboardStageRow,
  DashboardSummary,
  DashboardTokenMeasurement,
  WorkflowDashboardContext,
  WorkflowDashboardPanelResponse,
} from '../../../api/contracts/analytics-dashboard.js';
import {
  DashboardOutcomeValue,
  DashboardResolutionValue,
  DashboardResourceValue,
  DashboardTokenCategoryValue,
  DashboardWindowValue,
} from '../../../api/contracts/transport-values.js';
import {
  array,
  boolean,
  child,
  invalid,
  nullableString,
  number,
  object,
  string,
  type Decoder,
} from './decoder-primitives.js';

/** Browser-safe transport vocabularies (value copies; Analytics itself is type-only here). */
export const dashboardWindows = Object.values(DashboardWindowValue);

export const dashboardResources = Object.values(DashboardResourceValue);

export const dashboardResolutions = Object.values(DashboardResolutionValue);

export const dashboardOutcomes = Object.values(DashboardOutcomeValue);
const tokenCategories = Object.values(DashboardTokenCategoryValue);

export function oneOf<Value extends string>(
  values: readonly Value[],
  value: unknown,
  path: string,
): Value {
  const found = values.find((candidate) => candidate === value);
  if (found === undefined) invalid(path);
  return found;
}

function count(value: unknown, path: string): number {
  const decoded = number(value, path);
  if (!Number.isInteger(decoded) || decoded < 0) invalid(path);
  return decoded;
}

/** A measured value: finite and nonnegative, or null (never coerced to zero). */
function nullableMeasure(value: unknown, path: string): number | null {
  if (value === null) return null;
  const decoded = number(value, path);
  if (decoded < 0) invalid(path);
  return decoded;
}

function nullableRate(value: unknown, path: string): number | null {
  if (value === null) return null;
  const decoded = number(value, path);
  if (decoded < 0 || decoded > 1) invalid(path);
  return decoded;
}

const decodeMeasurement: Decoder<DashboardMeasurement> = (value, path = '') => {
  const record = object(value, path);
  return {
    total: nullableMeasure(record.total, child(path, 'total')),
    mean: nullableMeasure(record.mean, child(path, 'mean')),
    median: nullableMeasure(record.median, child(path, 'median')),
    p90: nullableMeasure(record.p90, child(path, 'p90')),
    contributingCount: count(record.contributingCount, child(path, 'contributingCount')),
    eligibleCount: count(record.eligibleCount, child(path, 'eligibleCount')),
    missingCount: count(record.missingCount, child(path, 'missingCount')),
    invalidCount: count(record.invalidCount, child(path, 'invalidCount')),
    notApplicableCount: count(record.notApplicableCount, child(path, 'notApplicableCount')),
  };
};

const decodeTokens: Decoder<DashboardTokenMeasurement> = (value, path = '') => {
  const record = object(value, path);
  const categories = object(record.categories, `${path}.categories`);
  return {
    ...decodeMeasurement(value, path),
    categories: Object.fromEntries(
      tokenCategories.map((name) => [
        name,
        decodeMeasurement(categories[name], `${path}.categories.${name}`),
      ]),
    ) as DashboardTokenMeasurement['categories'],
    partialCount: count(record.partialCount, child(path, 'partialCount')),
  };
};

const decodeOutcomeStatistics: Decoder<DashboardOutcomeStatistics> = (value, path = '') => {
  const record = object(value, path);
  const outcomes = object(record.outcomes, child(path, 'outcomes'));
  return {
    runs: count(record.runs, child(path, 'runs')),
    outcomes: Object.fromEntries(
      dashboardOutcomes.map((name) => [
        name,
        count(outcomes[name], child(path, `outcomes.${name}`)),
      ]),
    ) as Record<DashboardOutcome, number>,
    evaluated: count(record.evaluated, child(path, 'evaluated')),
    excluded: count(record.excluded, child(path, 'excluded')),
    failures: count(record.failures, child(path, 'failures')),
    failureRate: nullableRate(record.failureRate, child(path, 'failureRate')),
    successRate: nullableRate(record.successRate, child(path, 'successRate')),
    strictDoneRate: nullableRate(record.strictDoneRate, child(path, 'strictDoneRate')),
    rejectionRate: nullableRate(record.rejectionRate, child(path, 'rejectionRate')),
  };
};

const decodeBucketBounds = (record: Record<string, unknown>, path: string) => ({
  from: string(record.from, child(path, 'from')),
  to: string(record.to, child(path, 'to')),
  partial: boolean(record.partial, child(path, 'partial')),
});

const decodeSummaryProduct: Decoder<DashboardSummary> = (value, path = '') => {
  const record = object(value, path);
  return {
    ...decodeOutcomeStatistics(value, path),
    duration: decodeMeasurement(record.duration, child(path, 'duration')),
  };
};

const decodeOutcomeBucket: Decoder<DashboardOutcomeBucket> = (value, path = '') => ({
  ...decodeOutcomeStatistics(value, path),
  ...decodeBucketBounds(object(value, path), path),
});

const decodeResourceBucket: Decoder<DashboardResourceBucket> = (value, path = '') => {
  const record = object(value, path);
  return {
    ...decodeBucketBounds(record, path),
    tokens: decodeTokens(record.tokens, child(path, 'tokens')),
    usd: decodeMeasurement(record.usd, child(path, 'usd')),
    duration: decodeMeasurement(record.duration, child(path, 'duration')),
  };
};

const decodeStage: Decoder<DashboardStageRow> = (value, path = '') => {
  const record = object(value, path);
  const share = number(record.runShare, child(path, 'runShare'));
  if (share < 0 || share > 1) invalid(child(path, 'runShare'));
  return {
    ...decodeOutcomeStatistics(value, path),
    tokens: decodeTokens(record.tokens, child(path, 'tokens')),
    usd: decodeMeasurement(record.usd, child(path, 'usd')),
    duration: decodeMeasurement(record.duration, child(path, 'duration')),
    key: string(record.key, child(path, 'key')),
    workflow: nullableString(record.workflow, child(path, 'workflow')),
    stage: nullableString(record.stage, `${path}.stage`),
    activity: string(record.activity, child(path, 'activity')),
    runShare: share,
  };
};

const decodeContext = (record: Record<string, unknown>, path: string): WorkflowDashboardContext => {
  const window = object(record.window, child(path, 'window'));
  const filters = object(record.filters, child(path, 'filters'));
  return {
    window: {
      id: oneOf(dashboardWindows, window.id, child(path, 'window.id')),
      from: string(window.from, child(path, 'window.from')),
      to: string(window.to, child(path, 'window.to')),
      bucketMs: count(window.bucketMs, child(path, 'window.bucketMs')),
    },
    filters: {
      workflow: nullableString(filters.workflow, child(path, 'filters.workflow')),
      resource: oneOf(dashboardResources, filters.resource, child(path, 'filters.resource')),
      resolution: oneOf(
        dashboardResolutions,
        filters.resolution,
        child(path, 'filters.resolution'),
      ),
    },
    workflows: array(record.workflows, child(path, 'workflows'), string),
  };
};

export type DashboardPanelResponse<Panel extends DashboardPanelId> = Extract<
  WorkflowDashboardPanelResponse,
  { readonly panel: Panel }
>;

/** Decodes one panel's product and rejects a response for any other panel. */
export function decodeDashboardPanel<Panel extends DashboardPanelId>(
  panel: Panel,
): Decoder<DashboardPanelResponse<Panel>> {
  return (value, path = '') => {
    const record = object(value, path);
    if (record.panel !== panel) invalid(child(path, 'panel'));
    const context = decodeContext(record, path);
    const product = (): Record<string, unknown> => {
      switch (panel as DashboardPanelId) {
        case 'summary':
          return { summary: decodeSummaryProduct(record.summary, child(path, 'summary')) };
        case 'outcomes':
          return { buckets: array(record.buckets, child(path, 'buckets'), decodeOutcomeBucket) };
        case 'resources':
          return { buckets: array(record.buckets, child(path, 'buckets'), decodeResourceBucket) };
        case 'stages':
          return { stages: array(record.stages, child(path, 'stages'), decodeStage) };
      }
    };
    return { panel, ...context, ...product() } as DashboardPanelResponse<Panel>;
  };
}
