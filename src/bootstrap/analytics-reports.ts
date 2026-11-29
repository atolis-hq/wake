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

/** Events a needed model may trail the journal head and still be served as current. */
export const maxServedLagEvents = 1_000;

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

  /**
   * A model's records are written before its checkpoint advances, so its checkpoint is the exact
   * journal position its data is complete through. Freshness is therefore the lowest checkpoint
   * among the models a query uses, and lag is the distance from the newest position seen.
   */
  async function freshness(id?: string) {
    if (checkpoints === undefined) return undefined;
    const [required, analytics] = await Promise.all([
      Promise.all(
        requiredModels(id).map((definition) =>
          checkpoints.load(projectionConsumer<unknown>(definition)),
        ),
      ),
      checkpoints.load(projectionConsumer<unknown>(analyticsProjection)),
    ]);
    const position = Math.min(...required, analytics);
    const head = Math.max(knownPosition(), analytics, ...required);
    return { position, head, lag: head - position };
  }

  async function metadata(id?: string) {
    const sampled = await projections.read<AnalyticsProjectionView>(
      analyticsProjection.name,
      'global',
    );
    const known = await freshness(id);
    return {
      asOf: sampled?.value.asOf ?? now(),
      position: known?.position ?? sampled?.lastGlobalPosition ?? 0,
    };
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
     * Routine appends leave models a few events behind between background passes; those are
     * served with `meta.position` reporting how far each is complete. A model that is missing,
     * being rebuilt or backfilling is far behind the head (rebuilds checkpoint every batch, so
     * "has a checkpoint" does not mean complete) and is refused instead of showing partial counts.
     */
    async ready(id?: string) {
      const known = await freshness(id);
      if (known === undefined || known.head === 0) return true;
      // No checkpoint means never built or just cleared; small homes would otherwise look "close".
      return known.position > 0 && known.lag <= maxServedLagEvents;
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
        meta: await metadata(id),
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
