import { applyProjectionBatch, projectionConsumer } from '@atolis-hq/eventing';
import { FileCheckpointStore, FileProjectionStore } from '@atolis-hq/eventing-filesystem';
import { InMemoryEventJournal, InMemoryProjectionStore } from '@atolis-hq/eventing/memory';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { analyticsProjection } from '../../src/bootstrap/analytics-projection.js';
import { executionProjection } from '../../src/execution/index.js';
import {
  deliveryFactsProjection,
  orchestrationProjection,
  workCreationFactProjection,
  workflowCompletionFactProjection,
} from '../../src/orchestration/index.js';
import { resourceCorrelationProjection, resourceProjection } from '../../src/resources/index.js';
import { analyticsEvent, analyticsNow, seedAnalytics } from './analytics-home.js';

/** Generate a bulk filesystem fixture without timing thousands of fsyncs during setup. */
export async function analyticsFilesystemFixture(
  dataRoot: string,
  runs: number,
  historicalRuns: number,
  noise: number,
) {
  const journal = new InMemoryEventJournal({ now: () => new Date(analyticsNow) });
  await seedAnalytics(journal, runs);
  await seedAnalytics(journal, historicalRuns, runs, true);
  await journal.appendToStream(
    { kind: 'benchmark', id: 'historical' },
    0,
    Array.from({ length: noise }, () =>
      analyticsEvent(
        'benchmark.ignored',
        { text: 'deterministic unrelated historical event '.repeat(4) },
        '2025-01-01T00:00:00.000Z',
      ),
    ),
  );
  const events = await journal.readAll(0);
  await mkdir(join(dataRoot, 'events'), { recursive: true });
  // The journal's authoritative flat JSONL format; FileEventJournal rebuilds and validates its index.
  await writeFile(
    join(dataRoot, 'events', '2026-08-01.jsonl'),
    events.map(({ event, ...envelope }) => JSON.stringify({ ...event, ...envelope })).join('\n') +
      '\n',
  );
  const memory = new InMemoryProjectionStore();
  const persisted = new FileProjectionStore(dataRoot);
  const checkpoints = new FileCheckpointStore(dataRoot);
  for (const definition of [
    executionProjection,
    workCreationFactProjection,
    workflowCompletionFactProjection,
    deliveryFactsProjection,
    orchestrationProjection,
    resourceProjection,
    resourceCorrelationProjection,
    analyticsProjection,
  ]) {
    await applyProjectionBatch<unknown>(definition, memory, events);
    for (const value of await memory.list(definition.name)) await persisted.write(value);
    await checkpoints.save(projectionConsumer<unknown>(definition), events.at(-1)!.globalPosition);
    await memory.clear(definition.name);
  }
}
