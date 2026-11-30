import { projectionConsumer, yieldScan } from '@atolis-hq/eventing';
import { queryWorkflowDashboard, type WorkflowDashboardQuery } from '../analytics/index.js';
import { executionProjection, type RunView } from '../execution/index.js';
import { orchestrationProjection, type WorkflowInstanceView } from '../orchestration/index.js';
import { analyticsProjection, type AnalyticsProjectionView } from './analytics-projection.js';
import { maxServedLagEvents } from './analytics-reports.js';
import type { CompositionRoot } from './composition-root.js';

/** Composition only: dashboard interpretation belongs to Analytics. */
export function createAnalyticsDashboard(root: CompositionRoot, now: () => string) {
  const models = [executionProjection, orchestrationProjection, analyticsProjection];

  async function freshness() {
    if (root.checkpoints === undefined) return undefined;
    const positions = await Promise.all(
      models.map((model) => root.checkpoints.load(projectionConsumer<unknown>(model))),
    );
    const position = Math.min(...positions);
    const head = Math.max(root.knownJournalPosition(), ...positions);
    return { position, head, lag: head - position };
  }

  // A tab refresh shares one absolute `to`. Keep at most two short-lived snapshots per API instance.
  const snapshots = new Map<
    string,
    { expires: number; population: ReturnType<typeof materialize> }
  >();

  async function materialize() {
    const [runs, workflows, sampled, known] = await Promise.all([
      root.projections.list<{ readonly view: RunView | null }>(executionProjection.name),
      root.projections.list<WorkflowInstanceView | null>(orchestrationProjection.name),
      root.projections.read<AnalyticsProjectionView>(analyticsProjection.name, 'global'),
      freshness(),
    ]);
    const views: RunView[] = [];
    const instances: WorkflowInstanceView[] = [];
    let processed = 0;
    for (const { value } of runs) {
      if (processed++ % 100 === 0) await yieldScan();
      if (value.view !== null) views.push(value.view);
    }
    for (const { value } of workflows) {
      if (processed++ % 100 === 0) await yieldScan();
      if (value !== null) instances.push(value);
    }
    return {
      runs: views,
      workflows: instances,
      sampled,
      known,
      activities: root.activities.list(),
    };
  }

  function population(to: string) {
    const time = Date.now();
    for (const [key, snapshot] of snapshots) if (snapshot.expires <= time) snapshots.delete(key);
    const existing = snapshots.get(to);
    if (existing !== undefined) return existing.population;
    while (snapshots.size >= 2) snapshots.delete(snapshots.keys().next().value!);
    const pending = materialize();
    snapshots.set(to, { expires: time + 5_000, population: pending });
    // No consumer signal is attached to shared IO; failed/aborted IO cannot poison retries.
    void pending.catch(() => {
      if (snapshots.get(to)?.population === pending) snapshots.delete(to);
    });
    return pending;
  }

  return {
    async ready() {
      const known = await freshness();
      return (
        known === undefined ||
        known.head === 0 ||
        (known.position > 0 && known.lag <= maxServedLagEvents)
      );
    },
    async workflows(query: WorkflowDashboardQuery) {
      query.signal?.throwIfAborted();
      const collectedAt = now();
      const to = new Date(query.to ?? collectedAt).toISOString();
      const { runs, workflows, sampled, known, activities } = await waitForPopulation(
        population(to),
        query.signal,
      );
      query.signal?.throwIfAborted();
      return {
        data: await queryWorkflowDashboard(
          runs,
          workflows,
          activities,
          { ...query, to },
          collectedAt,
        ),
        meta: {
          asOf: sampled?.value.asOf ?? collectedAt,
          position: known?.position ?? sampled?.lastGlobalPosition ?? 0,
        },
      };
    },
  };
}

/** Cancellation releases this waiter without cancelling another panel's shared read. */
async function waitForPopulation<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return pending;
  signal.throwIfAborted();
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
      }),
    ]);
  } finally {
    if (abort !== undefined) signal.removeEventListener('abort', abort);
  }
}
