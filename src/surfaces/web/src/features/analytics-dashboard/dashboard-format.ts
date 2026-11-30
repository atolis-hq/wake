import type {
  DashboardMeasurement,
  DashboardResourceMetric,
  DashboardWindowId,
} from '../../../../api/contracts/analytics-dashboard.js';
import { DashboardWindowValue } from '../../../../api/contracts/transport-values.js';

export const noData = 'No data';

export const resourceLabels: Readonly<Record<DashboardResourceMetric, string>> = {
  tokens: 'Tokens',
  usd: 'Reported USD',
  duration: 'Duration',
};

export const windowLabels: Readonly<Record<DashboardWindowId, string>> = {
  [DashboardWindowValue.Day]: '24 hours',
  [DashboardWindowValue.Week]: '7 days',
  [DashboardWindowValue.Month]: '30 days',
};

export function formatCount(value: number): string {
  return value.toLocaleString();
}

export function formatPercent(rate: number | null): string {
  return rate === null
    ? noData
    : `${(rate * 100).toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
}

export function formatDuration(ms: number | null): string {
  if (ms === null) return noData;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 59_950) {
    return `${(ms / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} s`;
  }
  // Round to whole seconds first so 119.9 s reads 2m 00s, never 1m 60s.
  const whole = Math.round(ms / 1000);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const seconds = whole % 60;
  return hours > 0
    ? `${hours}h ${String(minutes).padStart(2, '0')}m`
    : `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

export function formatUsd(value: number | null): string {
  if (value === null) return noData;
  // A positive amount never reads as zero.
  if (value > 0 && value < 0.0001) return '<$0.0001';
  return `$${value.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: value < 1 ? 4 : 2,
  })}`;
}

export function formatTokens(value: number | null): string {
  return value === null ? noData : Math.round(value).toLocaleString();
}

export function formatResource(metric: DashboardResourceMetric, value: number | null): string {
  return metric === 'usd'
    ? formatUsd(value)
    : metric === 'tokens'
      ? formatTokens(value)
      : formatDuration(value);
}

/** Compact axis label; null never reaches here (gaps are not plotted as zero). */
export function formatAxis(metric: DashboardResourceMetric, value: number): string {
  if (metric === 'duration') return formatDuration(value);
  if (metric === 'usd') return `$${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  return value.toLocaleString(undefined, { notation: 'compact', maximumFractionDigits: 1 });
}

const noun: Readonly<Record<DashboardResourceMetric, string>> = {
  tokens: 'tokens',
  usd: 'USD',
  duration: 'duration',
};

/** "USD reported for 18 of 30 eligible runs" with only the nonzero exclusions appended. */
export function describeCoverage(metric: DashboardResourceMetric, m: DashboardMeasurement): string {
  const parts = [
    `${noun[metric]} reported for ${formatCount(m.contributingCount)} of ${formatCount(m.eligibleCount)} eligible runs`,
  ];
  if (m.missingCount > 0) parts.push(`${formatCount(m.missingCount)} missing`);
  if (m.invalidCount > 0) parts.push(`${formatCount(m.invalidCount)} invalid`);
  if (m.notApplicableCount > 0) parts.push(`${formatCount(m.notApplicableCount)} not applicable`);
  return parts.join(', ');
}

export const isPartial = (m: DashboardMeasurement): boolean =>
  m.contributingCount < m.eligibleCount || m.missingCount > 0 || m.invalidCount > 0;

/** Counts of ranges a person can read: "6 hours", "15 minutes". */
export function describeBucket(bucketMs: number): string {
  const minutes = bucketMs / 60_000;
  if (minutes % 1440 === 0) return minutes === 1440 ? '1 day' : `${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? '1 hour' : `${minutes / 60} hours`;
  return `${minutes} minutes`;
}

export const browserZone = (): string =>
  new Intl.DateTimeFormat().resolvedOptions().timeZone || 'local time';

export function formatInstant(iso: string, withDate = true): string {
  return new Date(iso).toLocaleString(undefined, {
    ...(withDate ? { month: 'short', day: 'numeric' } : {}),
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const allWorkflowsLabel = 'All workflows — mixed work';

/** What a response really covers, so previous results are never read as the new selection. */
export function describeCohort(context: {
  readonly window: { readonly from: string; readonly to: string };
  readonly filters: { readonly workflow: string | null };
}): string {
  return `${context.filters.workflow ?? allWorkflowsLabel} · ${formatInstant(context.window.from)} – ${formatInstant(context.window.to)}`;
}

/** Rejection rate denominator: evaluated runs that produced an activity outcome. */
export const recognizedOutcomes = (stats: {
  readonly evaluated: number;
  readonly outcomes: { readonly 'Execution failed': number };
}): number => stats.evaluated - stats.outcomes['Execution failed'];

/** Shared wording: some runs reported only part of the token counters. */
export const partialCountersLabel = 'partial counters';

/** "every 6 hours", "every hour", "every day": the bucket size as a quiet chart caption. */
export const everyBucket = (bucketMs: number): string =>
  `every ${describeBucket(bucketMs).replace(/^1 /, '')}`;
