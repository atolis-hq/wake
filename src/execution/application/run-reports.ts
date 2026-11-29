import { scanJournal, type EventJournal } from '@atolis-hq/eventing';
import type {
  BreakdownReport,
  DurationReport,
  ReportDefinition,
  ReportQuery,
  TimeSeriesReport,
} from '../../kernel/index.js';
import { selectRunExecutionEvent } from '../contracts/events.js';
import type { RunView } from '../contracts/views.js';
import { foldRunEvent } from '../domain/run.js';
import {
  aggregateRunAnalytics,
  RunReportId,
  type RunRepositoryLookup,
  type RunSummary,
} from './run-report-aggregation.js';

import { durationDescriptor, usageDescriptor } from './run-report-definitions.js';

export * from './run-report-aggregation.js';

export function createRunDurationReport(journal: EventJournal): ReportDefinition {
  return {
    ...durationDescriptor,
    query: async (query) => (await queryRunAnalytics(journal, query)).duration,
  };
}

export function createRunUsageReport(journal: EventJournal): ReportDefinition {
  return {
    ...usageDescriptor,
    query: async (query) => (await queryRunAnalytics(journal, query)).usage,
  };
}

export function createRunBreakdownReport(
  journal: EventJournal,
  repositories?: RunRepositoryLookup,
): ReportDefinition {
  return {
    id: RunReportId.Breakdown,
    title: 'Run breakdowns by dimension',
    query: async (query) => (await queryRunAnalytics(journal, query, repositories)).breakdown,
  };
}

export function createRunOutcomesReport(journal: EventJournal): ReportDefinition {
  return {
    id: RunReportId.Outcomes,
    title: 'Run outcomes over time',
    query: async (query) => (await queryRunAnalytics(journal, query)).report,
  };
}

export async function queryRunAnalytics(
  journal: EventJournal,
  query: ReportQuery,
  repositories?: RunRepositoryLookup,
): Promise<{
  duration: DurationReport;
  report: TimeSeriesReport;
  breakdown: BreakdownReport;
  usage: TimeSeriesReport;
  summary: RunSummary;
}> {
  return aggregateRunAnalytics((await readRuns(journal, query)).values(), query, repositories);
}

async function readRuns(journal: EventJournal, query: ReportQuery) {
  const grouped = new Map<string, RunView>();
  for await (const event of scanJournal(journal, query.signal)) {
    const owned = selectRunExecutionEvent(event);
    if (owned === null) continue;
    grouped.set(owned.stream.id, foldRunEvent(grouped.get(owned.stream.id) ?? null, owned));
  }
  return grouped;
}
