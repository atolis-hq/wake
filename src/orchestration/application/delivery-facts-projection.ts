import type { ProjectionDefinition, ProjectionStore } from '@atolis-hq/eventing';
import { executionProjection, type RunView } from '../../execution/index.js';
import { selectOrchestrationEvent } from '../contracts/event-decoder.js';
import { OrchestrationEventType } from '../contracts/events.js';
import { acceptDeliveryFact, type DeliveryFacts } from './delivery-activity-report.js';

interface StoredDeliveryFacts {
  readonly resultPositions: readonly (readonly [string, number])[];
  readonly resultTimes: readonly (readonly [string, number])[];
  readonly correctiveInstances: readonly string[];
  readonly correctiveActivations: readonly string[];
}

export const deliveryFactsProjection: ProjectionDefinition<StoredDeliveryFacts> = {
  name: 'delivery-activity-facts',
  select(event) {
    const owned = selectOrchestrationEvent(event);
    return owned?.event.eventType === OrchestrationEventType.DelegationReserved ||
      owned?.event.eventType === OrchestrationEventType.DeliveryMaintenanceRecorded ||
      owned?.event.eventType === OrchestrationEventType.DelegationResultSelected
      ? { key: `workflow:${owned.stream.id}` }
      : null;
  },
  initial: () => ({
    resultPositions: [],
    resultTimes: [],
    correctiveInstances: [],
    correctiveActivations: [],
  }),
  project(previous, event) {
    const facts = restore(previous);
    acceptDeliveryFact(facts, event);
    const resultPositions = new Map(previous.resultPositions);
    for (const key of facts.resultTimes.keys())
      if (!resultPositions.has(key)) resultPositions.set(key, event.globalPosition);
    return {
      resultPositions: [...resultPositions],
      resultTimes: [...facts.resultTimes],
      correctiveInstances: [...facts.correctiveInstances],
      correctiveActivations: [...facts.correctiveActivations],
    };
  },
};

function restore(value: StoredDeliveryFacts): DeliveryFacts {
  return {
    resultTimes: new Map(value.resultTimes),
    correctiveInstances: new Set(value.correctiveInstances),
    correctiveActivations: new Set(value.correctiveActivations),
    runs: [],
  };
}

export async function readMaintainedDeliveryFacts(
  store: ProjectionStore,
  runs?: Iterable<RunView>,
): Promise<DeliveryFacts> {
  const facts = restore(deliveryFactsProjection.initial(''));
  const positions = new Map<string, number>();
  for (const { value } of await store.list<StoredDeliveryFacts>(deliveryFactsProjection.name)) {
    const localPositions = new Map(value.resultPositions);
    for (const [key, at] of value.resultTimes) {
      const position = localPositions.get(key)!;
      if (position >= (positions.get(key) ?? Infinity)) continue;
      positions.set(key, position);
      facts.resultTimes.set(key, at);
    }
    for (const id of value.correctiveInstances) facts.correctiveInstances.add(id);
    for (const id of value.correctiveActivations) facts.correctiveActivations.add(id);
  }
  const records =
    runs ??
    (await store.list<{ view: RunView | null }>(executionProjection.name)).flatMap(({ value }) =>
      value.view === null ? [] : [value.view],
    );
  for (const run of records)
    facts.runs.push({
      activationId: run.activationId,
      workflowInstanceId: run.workflowInstanceId,
      startedAt: Math.min(
        Date.parse(run.startedAt),
        Date.parse(run.executionStartedAt ?? run.startedAt),
      ),
    });
  return facts;
}
