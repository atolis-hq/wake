import { applyProjectionBatch, scanJournal, type EventJournal } from '@atolis-hq/eventing';
import { InMemoryProjectionStore } from '@atolis-hq/eventing/memory';
import { executionProjection } from '../../src/execution/index.js';
import {
  deliveryFactsProjection,
  workCreationFactProjection,
  workflowCompletionFactProjection,
} from '../../src/orchestration/index.js';

export async function projectAnalyticsFacts(journal: EventJournal) {
  const store = new InMemoryProjectionStore();
  const events = [];
  for await (const event of scanJournal(journal)) events.push(event);
  for (const definition of [
    executionProjection,
    workCreationFactProjection,
    workflowCompletionFactProjection,
    deliveryFactsProjection,
  ])
    await applyProjectionBatch<unknown>(definition, store, events);
  return store;
}
