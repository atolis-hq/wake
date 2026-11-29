import { projectionConsumer } from '@atolis-hq/eventing';
import { InMemoryCheckpointStore, InMemoryEventJournal } from '@atolis-hq/eventing/memory';
import { expect, it } from 'vitest';
import { analyticsProjection } from '../../../src/bootstrap/analytics-projection.js';
import {
  createAnalyticsReports,
  maxServedLagEvents,
} from '../../../src/bootstrap/analytics-reports.js';
import { executionProjection } from '../../../src/execution/index.js';
import {
  deliveryFactsProjection,
  workCreationFactProjection,
  workflowCompletionFactProjection,
} from '../../../src/orchestration/index.js';
import { analyticsNow } from '../../support/analytics-home.js';
import { maintainAnalytics } from '../../support/maintain-analytics.js';

const head = 130_000;

async function reportsAt(positions: Map<{ name: string }, number>, known = head) {
  const checkpoints = new InMemoryCheckpointStore();
  for (const [definition, position] of positions)
    await checkpoints.save(projectionConsumer(definition as never), position);
  const projections = await maintainAnalytics(new InMemoryEventJournal({ now: () => new Date() }));
  return createAnalyticsReports(
    projections,
    () => analyticsNow,
    undefined,
    checkpoints,
    () => known,
  );
}

function caughtUp(overrides: [{ name: string }, number][] = []) {
  const positions = new Map<{ name: string }, number>(
    [
      analyticsProjection,
      executionProjection,
      workCreationFactProjection,
      workflowCompletionFactProjection,
      deliveryFactsProjection,
    ].map((definition) => [definition, head]),
  );
  for (const [definition, position] of overrides) positions.set(definition, position);
  return positions;
}

it('refuses models that are mid-backfill or mid-rebuild even though they have a checkpoint', async () => {
  // A rebuild/backfill saves its checkpoint after every 100-event batch, so a model that has
  // processed only its first batches is non-zero yet far from complete.
  const reports = await reportsAt(caughtUp([[workflowCompletionFactProjection, 200]]));
  expect(await reports.ready('work-item-throughput')).toBe(false);
  expect(await reports.ready()).toBe(false);
  // Reports that do not use the partial model stay available, and report their own position.
  expect(await reports.ready('run-outcomes-over-time')).toBe(true);
  expect((await reports.report('run-outcomes-over-time', '1d')).meta.position).toBe(head);
});

it('serves models that trail by routine appends and reports the lowest position they are complete through', async () => {
  const lag = maxServedLagEvents;
  const reports = await reportsAt(
    caughtUp([
      [executionProjection, head - lag],
      [workCreationFactProjection, head - 3],
    ]),
  );
  expect(await reports.ready()).toBe(true);
  expect((await reports.summary('1d')).meta.position).toBe(head - lag);
  // The throughput report does not use the execution model, so its position is not held back by it.
  expect((await reports.report('work-item-throughput', '1d')).meta.position).toBe(head - 3);
});

it('refuses a model once it trails by more than the served-lag bound, and models with no checkpoint', async () => {
  expect(
    await (
      await reportsAt(caughtUp([[executionProjection, head - maxServedLagEvents - 1]]))
    ).ready('run-outcomes-over-time'),
  ).toBe(false);
  expect(
    await (
      await reportsAt(caughtUp([[workCreationFactProjection, 0]]))
    ).ready('work-item-throughput'),
  ).toBe(false);
});

it('is ready on an empty home with nothing to maintain', async () => {
  expect(await (await reportsAt(new Map(), 0)).ready()).toBe(true);
});
