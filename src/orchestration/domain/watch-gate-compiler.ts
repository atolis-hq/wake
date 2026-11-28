import type {
  CompiledWatchGate,
  WatchGateConfig,
  WorkflowDefinitionConfig,
} from '../contracts/config.js';
import { watchId, type workflowName } from '../contracts/identifiers.js';
import {
  assertConcludesWorkRoute,
  compileTarget,
  isReservedTerminalTarget,
} from './transition-target.js';

export function compileWatchGates(
  workflow: ReturnType<typeof workflowName>,
  rawStageName: string,
  outcomeKind: string,
  entries: readonly WatchGateConfig[],
  declaredWatchIds: ReadonlySet<string>,
  allStages: WorkflowDefinitionConfig['stages'],
): readonly CompiledWatchGate[] {
  if (entries.length !== 1)
    throw new Error(
      `Route ${workflow}:${rawStageName}:${outcomeKind} configures ${entries.length} watchGates; exactly 1 is supported`,
    );
  return Object.freeze(
    entries.map((entry) => {
      const normalized = typeof entry === 'string' ? { watch: entry } : entry;
      if (!declaredWatchIds.has(normalized.watch))
        throw new Error(
          `Unknown watch reference in workflow "${workflow}" stage "${rawStageName}": "${normalized.watch}"`,
        );
      const onRejectThen = normalized.onReject?.then ?? rawStageName;
      if (!isReservedTerminalTarget(onRejectThen) && !(onRejectThen in allStages))
        throw new Error(`Unknown watchGates onReject target: ${onRejectThen}`);
      if (normalized.onReject !== undefined)
        assertConcludesWorkRoute(
          normalized.onReject,
          `${workflow}:${rawStageName}:watch:${normalized.watch}`,
        );
      return Object.freeze({
        watch: watchId(normalized.watch),
        onRejectTarget: compileTarget(
          onRejectThen,
          outcomeKind,
          normalized.onReject?.concludesWork === true,
        ),
      });
    }),
  );
}
