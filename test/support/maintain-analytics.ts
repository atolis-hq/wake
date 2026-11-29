import {
  applyProjectionBatch,
  scanJournal,
  type EventJournal,
  type ProjectionStore,
} from '@atolis-hq/eventing';
import { InMemoryProjectionStore } from '@atolis-hq/eventing/memory';
import { runtimeProjectionDefinitions } from '../../src/bootstrap/projection-runtime.js';

export async function maintainAnalytics(
  journal: EventJournal,
  projections: ProjectionStore = new InMemoryProjectionStore(),
) {
  const events = [];
  for await (const event of scanJournal(journal)) events.push(event);
  for (const definition of runtimeProjectionDefinitions)
    await applyProjectionBatch(definition, projections, events);
  return projections;
}
