import { projectionConsumer, type EventJournal } from '@atolis-hq/eventing';
import { FileEventJournal } from '@atolis-hq/eventing-filesystem';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createCompositionRoot } from '../../../src/bootstrap/index.js';
import { createSurfaceApiApplications } from '../../../src/bootstrap/surface-api-applications.js';
import { ReportWindowId, reportWindow } from '../../../src/kernel/index.js';
import { workflowCompletionFactProjection } from '../../../src/orchestration/index.js';
import { createApiDispatcher } from '../../../src/surfaces/index.js';
import {
  analyticsNow,
  configureAnalyticsHome,
  seedAnalytics,
  seedAnalyticsDelivery,
} from '../../support/analytics-home.js';
import {
  createDeliveryActivityReport,
  createRunBreakdownReport,
  createRunDurationReport,
  createRunOutcomesReport,
  createRunRepositoryLookup,
  createRunUsageReport,
  createWorkThroughputReport,
} from '../../support/journal-analytics-baseline.js';

it('serves persisted models through production composition, never reads the journal on requests, and advances only in background', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wake-maintained-analytics-'));
  let forbidReads = false;
  const reads: string[] = [];
  const decorateJournal = (journal: EventJournal): EventJournal =>
    new Proxy(journal, {
      get(target, property, receiver) {
        const value: unknown = Reflect.get(target, property, receiver);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          if (
            String(property).startsWith('read') ||
            property === 'scanAll' ||
            property === 'latestGlobalPosition'
          ) {
            if (forbidReads) {
              reads.push(String(property));
              throw new Error(`Analytics accessed ${String(property)}`);
            }
          }
          return Reflect.apply(value, target, args);
        };
      },
    });
  try {
    await configureAnalyticsHome(home);
    let root = await createCompositionRoot(home, { decorateJournal });
    await seedAnalytics(root.journal, 5);
    await seedAnalyticsDelivery(root.journal);
    root = await createCompositionRoot(home, { decorateJournal });
    let dispatcher = createApiDispatcher(createSurfaceApiApplications(root, () => analyticsNow));
    const summary = () =>
      dispatcher.dispatch('GET', '/api/v1/observability/summary?window=1d', undefined);
    const report = (id: string, window = '1d') =>
      dispatcher.dispatch(
        'GET',
        `/api/v1/observability/reports?window=${window}&report=${id}`,
        undefined,
      );
    forbidReads = true;
    // No request-time replay even when all models are absent.
    expect(await summary()).toMatchObject({
      status: 503,
      body: { code: 'analytics-not-ready', retryable: true },
    });
    expect(await report('unknown')).toMatchObject({ status: 422, body: { code: 'invalid-query' } });
    forbidReads = false;
    await root.projectionSubscriptions.catchUpOnce();
    const baselineJournal = new FileEventJournal(root.paths.dataRoot, {
      now: () => new Date(analyticsNow),
    });
    const definitions = [
      createRunOutcomesReport(baselineJournal),
      createRunBreakdownReport(baselineJournal, createRunRepositoryLookup(baselineJournal)),
      createRunUsageReport(baselineJournal),
      createWorkThroughputReport(baselineJournal),
      createDeliveryActivityReport(baselineJournal),
      createRunDurationReport(baselineJournal),
    ];
    const expected = new Map();
    for (const window of Object.values(ReportWindowId))
      for (const definition of definitions)
        expected.set(
          `${window}/${definition.id}`,
          await definition.query({ window: reportWindow(window, analyticsNow) }),
        );
    forbidReads = true;
    for (const window of Object.values(ReportWindowId))
      for (const definition of definitions)
        expect(await report(definition.id, window)).toMatchObject({
          status: 200,
          body: { data: expected.get(`${window}/${definition.id}`) },
        });
    expect(await summary()).toMatchObject({
      status: 200,
      body: {
        data: {
          runs: 5,
          completed: 5,
          acceptedChildResults: 1,
          correctiveActivations: 1,
          workItemsDone: 5,
          medianRunDurationMs: 3_600_000,
          medianEndToEndDurationMs: 86_400_000,
        },
      },
    });
    forbidReads = false;
    // A rebuild clears the checkpoint before its records; requests must not replay it.
    await root.checkpoints.reset(projectionConsumer(workflowCompletionFactProjection));
    await root.projections.clear(workflowCompletionFactProjection.name);
    forbidReads = true;
    expect(await summary()).toMatchObject({ status: 503, body: { code: 'analytics-not-ready' } });
    expect(await report('work-item-throughput')).toMatchObject({ status: 503 });
    expect(await report('run-outcomes-over-time')).toMatchObject({ status: 200 });
    forbidReads = false;
    // Mid-rebuild a model has a non-zero checkpoint after each batch. It must not look current:
    // the response reports the model's own position, which is behind the journal head.
    await root.checkpoints.save(projectionConsumer(workflowCompletionFactProjection), 10);
    forbidReads = true;
    const partial = (await report('work-item-throughput')) as {
      body: { meta?: { position: number } };
    };
    expect(partial.body.meta?.position ?? 0).toBe(10);
    forbidReads = false;
    await root.checkpoints.reset(projectionConsumer(workflowCompletionFactProjection));
    await root.projectionSubscriptions.catchUp(workflowCompletionFactProjection);
    // Restore a new filesystem store/cache; do not catch up on restart.
    root = await createCompositionRoot(home, { decorateJournal });
    dispatcher = createApiDispatcher(createSurfaceApiApplications(root, () => analyticsNow));
    forbidReads = true;
    expect(await summary()).toMatchObject({
      status: 200,
      body: { data: { runs: 5, acceptedChildResults: 1, correctiveActivations: 1 } },
    });
    forbidReads = false;
    await seedAnalytics(root.journal, 1, 5);
    forbidReads = true;
    // Models briefly behind the head (routine appends between background passes) are served as
    // they are, never as an error; meta.position reports how fresh they are.
    const lagging = (await summary()) as { body: { meta: { position: number } } };
    expect(lagging).toMatchObject({ status: 200, body: { data: { runs: 5, workItemsDone: 5 } } });
    for (const id of ['run-outcomes-over-time', 'work-item-throughput', 'delivery-activity'])
      expect(await report(id)).toMatchObject({ status: 200 });
    forbidReads = false;
    await root.projectionSubscriptions.catchUpOnce();
    forbidReads = true;
    const caughtUp = (await summary()) as { body: { meta: { position: number } } };
    expect(caughtUp).toMatchObject({ status: 200, body: { data: { runs: 6, workItemsDone: 6 } } });
    expect(caughtUp.body.meta.position).toBeGreaterThan(lagging.body.meta.position);
    expect(reads).toEqual([]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
