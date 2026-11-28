import { ActivityOutcomeKind } from '../../activities/index.js';
import type {
  CompiledOutcomeRoute,
  CompiledResourceTransition,
  ResourceTransitionConfig,
  WorkflowDefinitionConfig,
} from '../contracts/config.js';
import { assertConcludesWorkRoute } from './transition-target.js';

export function compileResourceTransitions(
  entries: readonly ResourceTransitionConfig[],
  context: ResourceTransitionCompilerContext,
  allStages: WorkflowDefinitionConfig['stages'],
  isReservedTarget: (target: string) => boolean,
  compileTarget: (
    target: string,
    outcome: string,
    concludesWork?: boolean,
  ) => CompiledOutcomeRoute['target'],
): readonly CompiledResourceTransition[] {
  return Object.freeze(
    entries.map((entry) => {
      const then = entry.then ?? context.inheritedThen;
      if (context.requiresExplicitTarget && entry.then === undefined)
        throw new Error('resourceTransitions under then: wait require then');
      if (then === 'wait') throw new Error('resourceTransitions cannot target wait');
      if (!isReservedTarget(then) && !(then in allStages))
        throw new Error(`Unknown resourceTransitions target: ${then}`);
      const concludesWork = entryConcludesWork(entry, then, context.concludesWork);
      return Object.freeze({
        event: entry.events[0],
        ...(!('retry' in entry) || entry.retry === undefined ? {} : { retry: entry.retry }),
        ...(!('where' in entry) || entry.where === undefined ? {} : { where: entry.where }),
        target: compileTarget(then, context.outcomeKind, concludesWork),
      });
    }),
  );
}

// An entry concludes when it declares so, or inherits then: done from a concluding route.
function entryConcludesWork(
  entry: ResourceTransitionConfig,
  then: string,
  routeConcludesWork: boolean,
): boolean {
  const decision =
    entry.then === undefined && then === ActivityOutcomeKind.Done
      ? entry.concludesWork === true || routeConcludesWork
      : entry.concludesWork;
  assertConcludesWorkRoute({ then, concludesWork: decision }, 'resourceTransitions');
  return decision === true;
}

interface ResourceTransitionCompilerContext {
  readonly inheritedThen: string;
  readonly outcomeKind: string;
  readonly requiresExplicitTarget: boolean;
  readonly concludesWork: boolean;
}
