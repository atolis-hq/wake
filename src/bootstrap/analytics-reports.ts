import {
  projectionConsumer,
  type CheckpointStore,
  type ProjectionStore,
} from '@atolis-hq/eventing';
import {
  RunReportId,
  aggregateRunAnalytics,
  executionProjection,
  type RunView,
} from '../execution/index.js';
import { reportWindow, type ReportDescriptor, type ReportWindowId } from '../kernel/index.js';
import {
  DeliveryActivityMeasure,
  DeliveryActivityReportId,
  WorkReportId,
  deliveryActivityFromFacts,
  deliveryFactsProjection,
  orchestrationProjection,
  readMaintainedCompletionFacts,
  readMaintainedDeliveryFacts,
  workCompletionSummaryFromFacts,
  workCreationFactProjection,
  workThroughputFromFacts,
  workflowCompletionFactProjection,
} from '../orchestration/index.js';
import type { ResourceRepositoryIdentityResolver } from '../resources/index.js';
import { resourceCorrelationProjection, resourceProjection } from '../resources/index.js';
import { analyticsProjection, type AnalyticsProjectionView } from './analytics-projection.js';
import { createMaintainedRunRepositoryLookup } from './run-repository-lookup.js';

export function createAnalyticsReports(
  projections: ProjectionStore,
  now: () => string,
  resolveIdentity?: ResourceRepositoryIdentityResolver,
  checkpoints?: CheckpointStore,
  knownPosition: () => number = () => 0,
) {
  const definitions: readonly ReportDescriptor[] = [
    { id: RunReportId.Outcomes, title: 'Run outcomes over time' },
    { id: RunReportId.Breakdown, title: 'Run breakdowns by dimension' },
    { id: RunReportId.Usage, title: 'Token and cost usage' },
    { id: WorkReportId.Throughput, title: 'Work item throughput' },
    { id: DeliveryActivityReportId.Activity, title: 'Delivery activity' },
    { id: RunReportId.Duration, title: 'Run duration' },
  ];
  const repositories = createMaintainedRunRepositoryLookup(projections, resolveIdentity);
  const completionModels = [workCreationFactProjection, workflowCompletionFactProjection];

  function requiredModels(id?: string) {
    switch (id) {
      case WorkReportId.Throughput:
        return completionModels;
      case RunReportId.Outcomes:
      case RunReportId.Usage:
      case RunReportId.Duration:
        return [executionProjection];
      case RunReportId.Breakdown:
        return [
          executionProjection,
          orchestrationProjection,
          resourceProjection,
          resourceCorrelationProjection,
        ];
      default:
        return [executionProjection, ...completionModels, deliveryFactsProjection];
    }
  }

  async function metadata() {
    const sampled = await projections.read<AnalyticsProjectionView>(
      analyticsProjection.name,
      'global',
    );
    return { asOf: sampled?.value.asOf ?? now(), position: sampled?.lastGlobalPosition ?? 0 };
  }

  async function readRuns() {
    const records = await projections.list<{ view: RunView | null }>(executionProjection.name);
    return records.flatMap(({ value }) => (value.view === null ? [] : [value.view]));
  }

  async function runs(
    query: Parameters<typeof aggregateRunAnalytics>[1],
    product: Parameters<typeof aggregateRunAnalytics>[3] = null,
    records?: readonly RunView[],
  ) {
    return aggregateRunAnalytics(
      records ?? (await readRuns()),
      query,
      product === RunReportId.Breakdown ? repositories : undefined,
      product,
    );
  }

  return {
    /**
     * A model is unusable only while it has no checkpoint (never built, or cleared for rebuild).
     * One that merely trails the journal is served as-is; `meta.position` reports its freshness,
     * so routine appends never turn Analytics into an error between background passes.
     */
    async ready(id?: string) {
      if (checkpoints === undefined || knownPosition() === 0) return true;
      const positions = await Promise.all(
        [...requiredModels(id), analyticsProjection].map((definition) =>
          checkpoints.load(projectionConsumer<unknown>(definition)),
        ),
      );
      return Math.min(...positions) > 0;
    },
    catalogue: () => definitions.map(({ id, title }) => ({ id, title })),
    async report(id: string, windowId: ReportWindowId, signal?: AbortSignal) {
      const definition = definitions.find((report) => report.id === id);
      if (definition === undefined) throw new Error('Unknown report');
      const collectedAt = now();
      return {
        data: await (async () => {
          const query = {
            window: reportWindow(windowId, collectedAt),
            ...(signal === undefined ? {} : { signal }),
          };
          if (id === WorkReportId.Throughput)
            return workThroughputFromFacts(await readMaintainedCompletionFacts(projections), query);
          if (id === DeliveryActivityReportId.Activity)
            return deliveryActivityFromFacts(
              await readMaintainedCompletionFacts(projections),
              await readMaintainedDeliveryFacts(projections),
              query,
            );
          const result = await runs(
            query,
            Object.values(RunReportId).find((value) => value === id),
          );
          switch (id) {
            case RunReportId.Outcomes:
              return result.report;
            case RunReportId.Duration:
              return result.duration;
            case RunReportId.Usage:
              return result.usage;
            default:
              return result.breakdown;
          }
        })(),
        meta: await metadata(),
      };
    },
    async summary(windowId: ReportWindowId, signal?: AbortSignal) {
      const collectedAt = now();
      const query = {
        window: reportWindow(windowId, collectedAt),
        ...(signal === undefined ? {} : { signal }),
      };
      // Root completion facts are read once and shared by both work-derived summaries.
      const [completion, records] = await Promise.all([
        readMaintainedCompletionFacts(projections),
        readRuns(),
      ]);
      const [runMetrics, work, delivery] = await Promise.all([
        runs(query, null, records),
        workCompletionSummaryFromFacts(completion, query),
        readMaintainedDeliveryFacts(projections, records).then((facts) =>
          deliveryActivityFromFacts(completion, facts, query),
        ),
      ]);
      return {
        data: {
          window: query.window,
          ...runMetrics.summary,
          ...work,
          acceptedChildResults: delivery.totals[DeliveryActivityMeasure.AcceptedChildResults] ?? 0,
          correctiveActivations:
            delivery.totals[DeliveryActivityMeasure.CorrectiveActivations] ?? 0,
        },
        meta: await metadata(),
      };
    },
  };
}
