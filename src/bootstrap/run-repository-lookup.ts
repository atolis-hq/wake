import { yieldScan, type ProjectionStore } from '@atolis-hq/eventing';
import type { RunRepositoryLookup } from '../execution/index.js';
import {
  orchestrationProjection,
  type WorkflowInstanceProjectionValue,
} from '../orchestration/index.js';
import {
  BuiltInResourceKind,
  repositoryCandidate,
  resourceCorrelationProjection,
  resourceProjection,
  type ResourceCorrelationView,
  type ResourceRepositoryIdentityResolver,
  type ResourceView,
} from '../resources/index.js';
import type { WorkItemId } from '../work/index.js';

export function createMaintainedRunRepositoryLookup(
  store: ProjectionStore,
  resolveIdentity?: ResourceRepositoryIdentityResolver,
): RunRepositoryLookup {
  return async (query) => {
    const [workflows, resources, correlations] = await Promise.all([
      store.list<WorkflowInstanceProjectionValue>(orchestrationProjection.name),
      store.list<ResourceView | null>(resourceProjection.name),
      store.list<readonly ResourceCorrelationView[]>(resourceCorrelationProjection.name),
    ]);
    const workByWorkflow = new Map(
      workflows.flatMap(({ key, value }) =>
        value === null ? [] : [[key, value.workItemId] as const],
      ),
    );
    const identities = await repositoryIdentitiesByWork(
      new Map(resources.map(({ key, value }) => [key, value])),
      new Map(correlations.map(({ key, value }) => [key, value])),
      resolveIdentity,
      query.signal,
    );
    return (run) => {
      const work = workByWorkflow.get(run.workflowInstanceId);
      return work === undefined ? undefined : identities.get(work);
    };
  };
}

/** Shared with the journal baseline so both derive repository identity by the same rules. */
export async function repositoryIdentitiesByWork(
  resources: ReadonlyMap<string, ResourceView | null>,
  correlations: ReadonlyMap<string, readonly ResourceCorrelationView[]>,
  resolveIdentity: ResourceRepositoryIdentityResolver | undefined,
  signal?: AbortSignal,
) {
  const byWork = await groupCandidates(resources, correlations, signal);
  const identities = new Map<WorkItemId, string | undefined>();
  let processed = 0;
  for (const [work, candidates] of byWork) {
    if (processed++ % 100 === 0) await yieldScan(signal);
    identities.set(work, candidateIdentity(candidates, resolveIdentity));
  }
  return identities;
}

async function groupCandidates(
  resources: ReadonlyMap<string, ResourceView | null>,
  correlations: ReadonlyMap<string, readonly ResourceCorrelationView[]>,
  signal?: AbortSignal,
) {
  const byWork = new Map<WorkItemId, ResourceView[]>();
  let processed = 0;
  for (const [id, links] of correlations) {
    if (processed++ % 100 === 0) await yieldScan(signal);
    signal?.throwIfAborted();
    const resource = resources.get(id);
    if (resource == null) continue;
    for (const link of links) {
      const candidates = byWork.get(link.workItemId) ?? [];
      candidates.push(resource);
      byWork.set(link.workItemId, candidates);
    }
  }

  return byWork;
}

function candidateIdentity(
  candidates: readonly ResourceView[],
  resolveIdentity?: ResourceRepositoryIdentityResolver,
): string | undefined {
  const resource = repositoryCandidate(candidates);
  if (resource === undefined) return undefined;
  if (resource.kind === BuiltInResourceKind.Repository)
    return resource.externalKey.key || undefined;
  return resolveIdentity?.(resource.externalKey);
}
