import { yieldScan } from '@atolis-hq/eventing';
import {
  defineClosedVocabulary,
  median,
  type ReportQuery,
  type TimeSeriesReport,
} from '../../kernel/index.js';

export interface CompletionFacts {
  readonly created: Map<string, number>;
  readonly titles: Map<string, string>;
  readonly instances: Map<string, string>;
  readonly completed: Map<string, number>;
  /** Registered delegated descendants: their completion is a child result, not a delivered root. */
  readonly delegated: Set<string>;
}

export async function workCompletionSummaryFromFacts(facts: CompletionFacts, query: ReportQuery) {
  const from = Date.parse(query.window.from),
    to = Date.parse(query.window.to);
  let workItemsDone = 0,
    processed = 0;
  const durations: number[] = [];
  for (const [id, end] of facts.completed) {
    if (processed++ % 100 === 0) await yieldScan(query.signal);
    if (!(end >= from && end < to)) continue;
    workItemsDone++;
    const start = facts.created.get(id);
    if (start !== undefined && Number.isFinite(start) && end >= start) durations.push(end - start);
  }
  return {
    workItemsDone,
    medianEndToEndDurationMs: await median(durations, () => yieldScan(query.signal)),
  };
}

export const WorkReportId = defineClosedVocabulary({ Throughput: 'work-item-throughput' } as const);

export const WorkReportMeasure = defineClosedVocabulary({ Completed: 'work-items-done' } as const);
const descriptor = { id: WorkReportId.Throughput, title: 'Work item throughput' };

export async function workThroughputFromFacts(facts: CompletionFacts, query: ReportQuery) {
  const from = Date.parse(query.window.from),
    to = Date.parse(query.window.to);
  const first = Math.floor(from / query.window.bucketMs) * query.window.bucketMs;
  const key = WorkReportMeasure.Completed;
  const buckets: { from: string; to: string; values: Record<string, number> }[] = [];
  for (let start = first; start < to; start += query.window.bucketMs)
    buckets.push({
      from: new Date(start).toISOString(),
      to: new Date(start + query.window.bucketMs).toISOString(),
      values: { [key]: 0 },
    });
  const rows: {
    id: string;
    title: string;
    createdAt: string;
    completedAt: string;
    durationMs: number;
  }[] = [];
  let total = 0,
    processed = 0;
  for (const [id, end] of facts.completed) {
    if (processed++ % 100 === 0) await yieldScan(query.signal);
    if (!(end >= from && end < to)) continue;
    total++;
    buckets[Math.floor((end - first) / query.window.bucketMs)]!.values[key]!++;
    const start = facts.created.get(id);
    if (start === undefined || !Number.isFinite(start) || end < start) continue;
    rows.push({
      id,
      title: facts.titles.get(id) ?? id,
      createdAt: new Date(start).toISOString(),
      completedAt: new Date(end).toISOString(),
      durationMs: end - start,
    });
  }
  const sorted = await sortDurationRows(rows, query.signal);
  const report: TimeSeriesReport = {
    report: descriptor,
    window: query.window,
    series: [{ id: key, title: 'Work items done', unit: 'work items' }],
    totals: { [key]: total },
    buckets,
    durationRows: sorted,
    excludedDurationCount: total - rows.length,
  };
  return report;
}

type DurationRow = NonNullable<TimeSeriesReport['durationRows']>[number];

async function sortDurationRows(rows: DurationRow[], signal?: AbortSignal) {
  // Sort bounded batches and yield during merging to keep large reports cancellable.
  let sorted: typeof rows = [];
  const compare = (a: (typeof rows)[number], b: (typeof rows)[number]) =>
    b.completedAt.localeCompare(a.completedAt) || a.id.localeCompare(b.id);
  for (let offset = 0; offset < rows.length; offset += 1024) {
    await yieldScan(signal);
    sorted.push(...rows.slice(offset, offset + 1024).sort(compare));
  }
  for (let width = 1024; width < sorted.length; width *= 2) {
    const merged: typeof rows = [];
    for (let start = 0; start < sorted.length; start += width * 2) {
      const middle = Math.min(start + width, sorted.length),
        end = Math.min(start + width * 2, sorted.length);
      let left = start,
        right = middle;
      while (left < middle || right < end) {
        if (merged.length % 1024 === 0) await yieldScan(signal);
        merged.push(
          right === end || (left < middle && compare(sorted[left]!, sorted[right]!) <= 0)
            ? sorted[left++]!
            : sorted[right++]!,
        );
      }
    }
    sorted = merged;
  }
  return sorted;
}
