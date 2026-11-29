import { EventActorKind, correlationId, type CommandContext } from '@atolis-hq/eventing';
import { ExecutionCancellationReason, type ActiveRunCancellation } from '../../execution/index.js';
import { type Clock, type IdGenerator } from '../../kernel/index.js';
import type { WorkflowInstanceView } from '../../orchestration/index.js';
import { WorkStatus, type WorkItemId, type WorkItemView } from '../../work/index.js';
import { ControlStreamKind } from '../contracts/streams.js';

interface WorkPort {
  list(): Promise<readonly WorkItemView[]>;
  get?(id: WorkItemId): Promise<WorkItemView | null>;
  close(workItemId: WorkItemId, reason: string, context: CommandContext): Promise<WorkItemView>;
  cancel(workItemId: WorkItemId, reason: string, context: CommandContext): Promise<WorkItemView>;
}

interface OrchestrationPort {
  concludeDeliveredWorkflow?(id: string, context: CommandContext): Promise<void>;
  listAll(): Promise<readonly WorkflowInstanceView[]>;
  block(
    workflowInstanceId: string,
    reason: string,
    context: CommandContext,
  ): Promise<WorkflowInstanceView | null>;
}

export interface WorkConclusionPolicy {
  cancelWork(workItemId: WorkItemId, reason: string): Promise<WorkItemView>;
  closeWork(workItemId: WorkItemId, reason: string): Promise<WorkItemView>;
}

/** Applies a Work conclusion (close or cancel) consistently to active workflows and their Runs. */
export function createWorkCancellationPolicy(
  work: WorkPort,
  orchestration: OrchestrationPort,
  execution: ActiveRunCancellation,
  clock: Clock,
  ids: IdGenerator,
): WorkConclusionPolicy {
  async function conclude(
    workItemId: WorkItemId,
    reason: string,
    workAction: (context: CommandContext) => Promise<WorkItemView>,
    executionReason: ExecutionCancellationReason,
    blockReasonPrefix: string,
  ): Promise<WorkItemView> {
    const context = commandContext(clock, ids, workItemId);
    const concluded = await workAction(context);
    const all = await orchestration.listAll();
    const descendants = await Promise.all(
      all.map(async (workflow) => ({ workflow, work: await work.get?.(workflow.workItemId) })),
    );
    const workflows = descendants
      .filter(
        (entry) =>
          entry.workflow.workItemId === workItemId ||
          entry.work?.delegation?.ancestors.includes(workItemId),
      )
      .map((entry) => entry.workflow);
    await execution.cancelActive(
      workflows.map((workflow) => workflow.workflowInstanceId),
      executionReason,
    );
    for (const workflow of workflows) {
      if (
        executionReason === ExecutionCancellationReason.WorkClosed &&
        workflow.workItemId === workItemId
      )
        await orchestration.concludeDeliveredWorkflow?.(workflow.workflowInstanceId, context);
      await orchestration.block(
        workflow.workflowInstanceId,
        `${blockReasonPrefix}: ${reason}`,
        context,
      );
    }
    for (const child of await openDelegatedChildren(work, workItemId)) {
      const childReason = `parent ${workItemId}: ${reason}`;
      await conclude(
        child.workItemId,
        childReason,
        (childContext) =>
          executionReason === ExecutionCancellationReason.WorkClosed
            ? work.close(child.workItemId, childReason, childContext)
            : work.cancel(child.workItemId, childReason, childContext),
        executionReason,
        blockReasonPrefix,
      );
    }
    return concluded;
  }

  return {
    cancelWork(workItemId, reason) {
      return conclude(
        workItemId,
        reason,
        (context) => work.cancel(workItemId, reason, context),
        ExecutionCancellationReason.WorkCancelled,
        'work cancelled',
      );
    },
    closeWork(workItemId, reason) {
      return conclude(
        workItemId,
        reason,
        (context) => work.close(workItemId, reason, context),
        ExecutionCancellationReason.WorkClosed,
        'work closed',
      );
    },
  };
}

/** Recover partial cascades without repeating a terminal parent's conclusion. */
export async function reconcileDelegatedWorkConclusions(
  work: Required<Pick<WorkPort, 'list' | 'get'>>,
  policy: WorkConclusionPolicy,
): Promise<void> {
  const candidates = (await work.list())
    .filter((item) => isConcludable(item) && item.delegation !== undefined)
    .sort((a, b) => a.delegation!.ancestors.length - b.delegation!.ancestors.length);
  const failures: unknown[] = [];
  let attempted = 0;
  for (const candidate of candidates) {
    if (attempted >= 100) break;
    try {
      const child = await work.get(candidate.workItemId);
      if (child === null || !isConcludable(child) || child.delegation === undefined) continue;
      const parent = await nearestLiveAncestor(work, child);
      if (parent === null || parent.state === WorkStatus.Open) continue;
      attempted++;
      const reason = `parent ${parent.workItemId} is ${parent.state} (recovered conclusion)`;
      if (parent.state === WorkStatus.Closed) await policy.closeWork(child.workItemId, reason);
      else await policy.cancelWork(child.workItemId, reason);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw new AggregateError(failures, 'Delegated work conclusions failed');
}

function commandContext(clock: Clock, ids: IdGenerator, cause: string): CommandContext {
  return {
    commandId: ids.next('command'),
    correlationId: correlationId(cause),
    occurredAt: clock.now().toISOString(),
    actor: { kind: EventActorKind.System, id: ControlStreamKind.Global },
  };
}

/** Deleted identities reject every mutation, so they are never conclusion targets. */
function isConcludable(item: WorkItemView): boolean {
  return !item.deleted && item.state === WorkStatus.Open;
}

/** Deleted ancestors that are still open are transparent: the nearest other ancestor decides. */
async function nearestLiveAncestor(
  work: Required<Pick<WorkPort, 'get'>>,
  child: WorkItemView,
): Promise<WorkItemView | null> {
  const seen = new Set<string>([child.workItemId]);
  let id = child.delegation?.parentWorkItemId;
  while (id !== undefined && !seen.has(id)) {
    seen.add(id);
    const ancestor = await work.get(id);
    if (ancestor === null) return null;
    // A concluded ancestor still decides the outcome even if deleted afterwards.
    if (!ancestor.deleted || ancestor.state !== WorkStatus.Open) return ancestor;
    id = ancestor.delegation?.parentWorkItemId;
  }
  return null;
}

/** Concludable descendants of `parent`, walking through deleted intermediates. */
async function openDelegatedChildren(work: WorkPort, parent: WorkItemId) {
  const all = await work.list();
  const result: WorkItemView[] = [];
  const seen = new Set<string>([parent]);
  const visit = (id: string): void => {
    for (const child of all) {
      if (child.delegation?.parentWorkItemId !== id || seen.has(child.workItemId)) continue;
      seen.add(child.workItemId);
      if (child.deleted) visit(child.workItemId);
      else if (child.state === WorkStatus.Open) result.push(child);
    }
  };
  visit(parent);
  return result;
}
