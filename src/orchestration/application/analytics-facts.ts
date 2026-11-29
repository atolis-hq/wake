import type { ProjectionDefinition, ProjectionStore } from '@atolis-hq/eventing';
import { selectWorkEvent, WorkEventType } from '../../work/index.js';
import { selectWorkflowOrchestrationEvent } from '../contracts/event-decoder.js';
import { OrchestrationEventType } from '../contracts/events.js';
import type { CompletionFacts } from './work-completion-summary.js';

interface CreationFact {
  readonly at: number;
  readonly title: string;
  readonly delegated: boolean;
  readonly position: number;
}

interface CompletionFact {
  readonly workItemId: string;
  readonly primary: boolean;
  readonly startedPosition: number;
  readonly completed?: { readonly at: number; readonly position: number };
}

// Current work/workflow views do not retain original creation or first completion.
export const workCreationFactProjection: ProjectionDefinition<CreationFact | null> = {
  name: 'work-creation-facts',
  select(event) {
    const owned = selectWorkEvent(event);
    return owned?.event.eventType === WorkEventType.ItemCreated ? { key: owned.stream.id } : null;
  },
  initial: () => null,
  project(previous, event) {
    const owned = selectWorkEvent(event);
    return owned?.event.eventType === WorkEventType.ItemCreated
      ? {
          at: Date.parse(owned.event.occurredAt),
          title: owned.event.payload.objective,
          delegated: owned.event.payload.delegation !== undefined,
          position: event.globalPosition,
        }
      : previous;
  },
};

export const workflowCompletionFactProjection: ProjectionDefinition<CompletionFact | null> = {
  name: 'workflow-completion-facts',
  select(event) {
    const owned = selectWorkflowOrchestrationEvent(event);
    return owned?.event.eventType === OrchestrationEventType.InstanceStarted ||
      owned?.event.eventType === OrchestrationEventType.InstanceCompleted
      ? { key: owned.stream.id }
      : null;
  },
  initial: () => null,
  project(previous, event) {
    const owned = selectWorkflowOrchestrationEvent(event);
    if (owned?.event.eventType === OrchestrationEventType.InstanceStarted)
      return {
        workItemId: owned.event.payload.workItemId,
        primary: !('parentWorkflowInstanceId' in owned.event.payload),
        startedPosition: event.globalPosition,
      };
    if (
      owned?.event.eventType === OrchestrationEventType.InstanceCompleted &&
      previous !== null &&
      previous.completed === undefined
    )
      return {
        ...previous,
        completed: { at: Date.parse(owned.event.occurredAt), position: event.globalPosition },
      };
    return previous;
  },
};

export async function readMaintainedCompletionFacts(
  store: ProjectionStore,
): Promise<CompletionFacts> {
  const [creations, completions] = await Promise.all([
    store.list<CreationFact | null>(workCreationFactProjection.name),
    store.list<CompletionFact | null>(workflowCompletionFactProjection.name),
  ]);
  const facts: CompletionFacts = {
    created: new Map(),
    titles: new Map(),
    instances: new Map(),
    completed: new Map(),
    delegated: new Set(),
  };
  const creationByWork = new Map(creations.map(({ key, value }) => [key, value]));
  for (const { key, value } of creations) {
    if (value === null) continue;
    facts.created.set(key, value.at);
    facts.titles.set(key, value.title);
    if (value.delegated) facts.delegated.add(key);
  }
  const ordered = completions
    .filter(({ value }) => value !== null)
    .sort(
      (a, b) =>
        (a.value!.completed?.position ?? Infinity) - (b.value!.completed?.position ?? Infinity),
    );
  for (const { key, value } of ordered) {
    if (value === null || !value.primary) continue;
    const creation = creationByWork.get(value.workItemId);
    if (creation?.delegated && creation.position < value.startedPosition) continue;
    facts.instances.set(key, value.workItemId);
    if (value.completed !== undefined && !facts.completed.has(value.workItemId))
      facts.completed.set(value.workItemId, value.completed.at);
  }
  return facts;
}
