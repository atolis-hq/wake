import { z } from 'zod';
import {
  ApprovalAuthorityKind,
  ConversationSurfaceCapability,
  DelegationOutputKind,
  DeliveryCompletion,
  WorkflowArtifactOutputKind,
  WorkflowRole,
  WorkflowStatus,
} from './vocabulary.js';

import {
  ActivityEventType,
  ActivityOutcomeKind,
  PullRequestCheckState,
  PullRequestDenialCode,
  PullRequestMergeability,
  PullRequestState,
  type ActivityName,
} from '../../activities/index.js';
import { WorkspaceMode, type WorkspaceMode as WorkspaceModeType } from '../../execution/index.js';
import { MatchMode } from '../../kernel/index.js';
import type { CommandName, SignalName, StageName, WatchId, WorkflowName } from './identifiers.js';
import type { TransitionTargetKind, WorkflowRole as WorkflowRoleType } from './vocabulary.js';

export interface ActivityExecutionConfig {
  readonly workspace?: WorkspaceModeType | undefined;
  readonly runnerPool?: string | undefined;
}

const identifier = z.string().trim().min(1);
const hasCompletionDecision = (route: {
  then?: string | undefined;
  concludesWork?: boolean | undefined;
}) => route.then !== ActivityOutcomeKind.Done || route.concludesWork !== undefined;
const completionDecisionError = {
  message: 'then: done requires explicit concludesWork: true or false',
};
const bound = z.object({ max: z.number().int().positive() }).strict();
const approvalAuthorityKind = z.enum([
  ApprovalAuthorityKind.Human,
  ApprovalAuthorityKind.Auto,
  ApprovalAuthorityKind.Watch,
]);
// Shorthand: a bare `human`/`auto` string, or an explicit `{ kind: watch, id }` reference.
const approvalAuthorityConfigSchema = z.union([
  z.literal(ApprovalAuthorityKind.Human),
  z.literal(ApprovalAuthorityKind.Auto),
  z.object({ kind: z.literal(ApprovalAuthorityKind.Watch), id: identifier }).strict(),
]);

export const awaitConfigSchema = z
  .object({
    signal: identifier,
    from: z.array(approvalAuthorityConfigSchema).min(1).readonly(),
    timeoutMs: z.number().int().positive().optional(),
  })
  .strict();
const watchGateConfigSchema = z.union([
  identifier,
  z
    .object({
      watch: identifier,
      onReject: z
        .object({ then: identifier, concludesWork: z.boolean().optional() })
        .strict()
        .refine(hasCompletionDecision, completionDecisionError)
        .optional(),
    })
    .strict(),
]);
const resourceTransitionConfigSchema = z
  .union([
    z
      .object({
        events: z.tuple([z.literal(ActivityEventType.PrStateChanged)]),
        where: z.object({ mergeability: z.literal(PullRequestMergeability.Conflicting) }).strict(),
        then: identifier,
        concludesWork: z.boolean().optional(),
        retry: z.object({ max: z.number().int().min(1).max(2) }).strict(),
      })
      .strict(),
    z
      .object({
        events: z.tuple([z.literal(ActivityEventType.PrReviewAccepted)]),
        then: identifier.optional(),
        concludesWork: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        events: z.tuple([z.literal(ActivityEventType.PrStateChanged)]),
        where: z.object({ state: z.literal(PullRequestState.Merged) }).strict(),
        then: identifier.optional(),
        concludesWork: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        events: z.tuple([z.literal(ActivityEventType.PrChecksChanged)]),
        where: z.object({ checks: z.literal(PullRequestCheckState.Failing) }).strict(),
        retry: z
          .object({ max: z.number().int().min(1).max(2) })
          .strict()
          .optional(),
        then: identifier.optional(),
        concludesWork: z.boolean().optional(),
      })
      .strict(),
  ])
  .refine(hasCompletionDecision, completionDecisionError);
const commandName = z.string().regex(/^\/[a-z][a-z0-9-]*$/);

export const surfaceCapabilitySchema = z.enum([
  ConversationSurfaceCapability.Review,
  ConversationSurfaceCapability.Chat,
  ConversationSurfaceCapability.Operator,
]);

const canonicalEventName = z.string().regex(/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/);
const watchStatus = z.enum([WorkflowStatus.Active, WorkflowStatus.Waiting, WorkflowStatus.Blocked]);
const failingChecksWatchPredicateSchema = z
  .object({ checks: z.literal(PullRequestCheckState.Failing) })
  .strict();

export const watchConfigSchema = z
  .object({
    id: identifier,
    while: z
      .object({
        stages: z.array(identifier).min(1).readonly(),
        statuses: z.array(watchStatus).min(1).readonly(),
      })
      .strict(),
    on: z
      .object({ events: z.array(canonicalEventName).min(1).readonly() })
      .strict()
      .optional(),
    where: failingChecksWatchPredicateSchema.optional(),
    schedule: z.object({ cron: identifier }).strict().optional(),
    workflow: identifier,
    maxPerGroup: z.number().int().positive(),
  })
  .strict()
  .refine((value) => value.on !== undefined || value.schedule !== undefined, {
    message: 'Watch requires on or schedule',
  });

export const followOnActivityConfigSchema = z
  .object({
    use: identifier,
    with: z.unknown().optional(),
  })
  .strict();

export const outcomeRouteConfigSchema = z
  .object({
    activities: z.array(followOnActivityConfigSchema).readonly().optional(),
    then: identifier,
    /** Only valid with `then: done`: completing the primary instance also closes the WorkItem. */
    concludesWork: z.boolean().optional(),
    repeat: bound.optional(),
    retry: z
      .object({
        max: z.number().int().positive(),
        reasons: z
          .array(
            z.enum([PullRequestDenialCode.ChecksUnavailable, PullRequestDenialCode.ChecksPending]),
          )
          .min(1)
          .optional(),
        delaysMs: z.array(z.number().int().positive()).min(1).optional(),
      })
      .strict()
      .refine((value) => value.delaysMs === undefined || value.delaysMs.length === value.max, {
        message: 'retry.delaysMs must contain one delay per retry',
      })
      .optional(),
    await: awaitConfigSchema.optional(),
    watchGates: z.array(watchGateConfigSchema).optional(),
    resourceTransitions: z.array(resourceTransitionConfigSchema).min(1).optional(),
  })
  .strict()
  .refine(hasCompletionDecision, completionDecisionError);

export const stageConfigSchema = z
  .object({
    activity: identifier,
    with: z.unknown().optional(),
    execution: z
      .object({
        workspace: z
          .enum([WorkspaceMode.None, WorkspaceMode.ReadOnly, WorkspaceMode.Branch])
          .optional(),
        runnerPool: identifier.optional(),
      })
      .strict()
      .optional(),
    on: z
      .record(identifier, outcomeRouteConfigSchema)
      .refine((value) => Object.keys(value).length > 0),
    intentionallyUnroutedOutcomes: z.array(identifier).readonly().optional(),
    requiresApproval: z.boolean().optional(),
  })
  .strict();

export const supplementalCommandConfigSchema = z
  .object({
    activity: identifier,
    with: z.unknown().optional(),
    allowedActors: z.array(approvalAuthorityKind).min(1).readonly(),
  })
  .strict();

export const delegationPolicySchema = z
  .object({
    workflows: z.array(identifier).min(1),
    repositories: z.array(identifier).min(1).optional(),
    maxDepth: z.number().int().positive(),
    maxDescendants: z.number().int().positive(),
    maxConcurrentRuns: z.number().int().positive(),
    /** Final gate for the parent: QA approval alone (default) or QA plus governed integration. */
    completion: z.enum(DeliveryCompletion).optional(),
    qa: z
      .object({ stage: identifier, recipe: z.string().trim().min(1).optional() })
      .strict()
      .optional(),
    /**
     * The agent stage that retargets, rebases or repairs selected pull requests between planned
     * merges. Wake leases each target's recorded branch workspace for it; the agent chooses the
     * repair.
     */
    maintenance: z.object({ stage: identifier }).strict().optional(),
  })
  .strict();

export type DelegationPolicy = z.infer<typeof delegationPolicySchema>;

export const workflowOutputSchema = z
  .object({
    kind: z.enum([WorkflowArtifactOutputKind, DelegationOutputKind.Change]),
    required: z.boolean().optional(),
  })
  .strict();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const decideCompletion = (route: unknown): unknown =>
  isRecord(route) && route.then === ActivityOutcomeKind.Done && route.concludesWork === undefined
    ? { ...route, concludesWork: false }
    : route;

function defaultRouteDecisions(route: unknown): unknown {
  const decided = decideCompletion(route);
  if (!isRecord(decided)) return decided;
  return {
    ...decided,
    ...(Array.isArray(decided.watchGates)
      ? {
          watchGates: decided.watchGates.map((gate: unknown) =>
            isRecord(gate) && gate.onReject !== undefined
              ? { ...gate, onReject: decideCompletion(gate.onReject) }
              : gate,
          ),
        }
      : {}),
    ...(Array.isArray(decided.resourceTransitions)
      ? { resourceTransitions: decided.resourceTransitions.map(decideCompletion) }
      : {}),
  };
}

/**
 * A child workflow may omit the completion decision, which means "do not close the WorkItem".
 * Defaulting happens before route validation so the root rule stays a single schema rule.
 */
export function defaultChildCompletionDecisions(input: unknown): unknown {
  if (!isRecord(input) || input.role !== WorkflowRole.Child || !isRecord(input.stages))
    return input;
  const stages = Object.fromEntries(
    Object.entries(input.stages).map(([stageId, stage]) => [
      stageId,
      isRecord(stage) && isRecord(stage.on)
        ? {
            ...stage,
            on: Object.fromEntries(
              Object.entries(stage.on).map(([outcome, route]) => [
                outcome,
                defaultRouteDecisions(route),
              ]),
            ),
          }
        : stage,
    ]),
  );
  return { ...input, stages };
}

type ParsedStageConfig = z.infer<typeof stageConfigSchema>;

/** Lists every explicit `concludesWork: true` declaration in a parsed workflow's routes. */
function concludingDeclarations(stages: Readonly<Record<string, ParsedStageConfig>>): string[] {
  const found: string[] = [];
  for (const [stageId, stage] of Object.entries(stages)) {
    for (const [outcome, route] of Object.entries(stage.on)) {
      const base = `${stageId}:${outcome}`;
      if (route.concludesWork === true) found.push(base);
      for (const gate of route.watchGates ?? [])
        if (typeof gate !== 'string' && gate.onReject?.concludesWork === true)
          found.push(`${base}:watch:${gate.watch}`);
      for (const entry of route.resourceTransitions ?? [])
        if (entry.concludesWork === true) found.push(`${base}:resourceTransitions`);
    }
  }
  return found;
}

export const workflowDefinitionConfigSchema = z.preprocess(
  defaultChildCompletionDecisions,
  z
    .object({
      /** `root` (default) is started directly; `child` is only launched by another workflow. */
      role: z.enum([WorkflowRole.Root, WorkflowRole.Child]).optional(),
      entry: identifier.optional(),
      delegation: delegationPolicySchema.optional(),
      outputs: z.record(identifier, workflowOutputSchema).optional(),
      commands: z.record(commandName, supplementalCommandConfigSchema).optional(),
      watches: z.array(watchConfigSchema).readonly().optional(),
      stages: z
        .record(identifier, stageConfigSchema)
        .refine((value) => Object.keys(value).length > 0),
    })
    .strict()
    .superRefine((value, context) => {
      if (value.role !== WorkflowRole.Child) return;
      for (const route of concludingDeclarations(value.stages))
        context.addIssue({
          code: 'custom',
          path: ['stages'],
          message: `child workflow route ${route} must not declare concludesWork: true; the parent concludes the work`,
        });
    }),
);

// A single identifier is shorthand for a one-entry list, so every facet is matched the same way.
const selectorValues = z
  .union([identifier, z.array(identifier).min(1)])
  .transform((value): readonly string[] => (typeof value === 'string' ? [value] : value));

export const workflowSelectorConfigSchema = z
  .object({
    match: z
      .object({
        tags: selectorValues.optional(),
        kind: selectorValues.optional(),
        adapter: selectorValues.optional(),
      })
      .strict()
      .refine((value) => Object.values(value).some((facet) => facet !== undefined), {
        message: 'Workflow selector match requires at least one of tags, kind, or adapter',
      }),
    matchMode: z.enum([MatchMode.Any, MatchMode.All]).default(MatchMode.Any),
    workflow: identifier,
  })
  .strict();

export type WorkflowSelectorConfig = z.infer<typeof workflowSelectorConfigSchema>;

export type FollowOnActivityConfig = z.infer<typeof followOnActivityConfigSchema>;

export type AwaitConfig = z.infer<typeof awaitConfigSchema>;

export type WatchGateConfig = z.infer<typeof watchGateConfigSchema>;

export type ResourceTransitionConfig = z.infer<typeof resourceTransitionConfigSchema>;

export type OutcomeRouteConfig = z.infer<typeof outcomeRouteConfigSchema>;

export type StageConfig = z.infer<typeof stageConfigSchema>;

export type SupplementalCommandConfig = z.infer<typeof supplementalCommandConfigSchema>;

export type WatchConfig = z.infer<typeof watchConfigSchema>;

export type WorkflowDefinitionConfig = z.infer<typeof workflowDefinitionConfigSchema>;

export type TransitionTarget =
  | { readonly kind: typeof TransitionTargetKind.Stage; readonly stage: StageName }
  | { readonly kind: typeof TransitionTargetKind.Complete; readonly concludesWork?: true }
  | { readonly kind: typeof TransitionTargetKind.AwaitSignal; readonly signal: SignalName }
  | { readonly kind: typeof TransitionTargetKind.ResourceTransitionWait };

// A discriminated union, not `{ kind, id? }`: a flat optional id would let
// `{ kind: 'human', id: x }` and `{ kind: 'watch' }` both type-check.
export type ApprovalAuthority =
  | { readonly kind: typeof ApprovalAuthorityKind.Human }
  | { readonly kind: typeof ApprovalAuthorityKind.Auto }
  | { readonly kind: typeof ApprovalAuthorityKind.Watch; readonly watch: WatchId };

export interface CompiledAwait {
  readonly signal: SignalName;
  readonly from: readonly ApprovalAuthority[];
  readonly resume: TransitionTarget;
  /** Opt-in bound for this explicit await; omitted waits indefinitely. */
  readonly timeoutMs?: number;
}

export interface CompiledWatchGate {
  readonly watch: WatchId;
  readonly onRejectTarget: TransitionTarget;
}

export interface CompiledFollowOnActivity {
  readonly use: ActivityName;
  readonly with: unknown;
}

export interface CompiledOutcomeRoute extends Omit<
  OutcomeRouteConfig,
  'activities' | 'then' | 'concludesWork' | 'await' | 'watchGates' | 'resourceTransitions'
> {
  readonly id: string;
  readonly target: TransitionTarget;
  readonly reentryTarget: TransitionTarget;
  readonly activities?: readonly CompiledFollowOnActivity[];
  readonly await?: CompiledAwait;
  readonly watchGates?: readonly CompiledWatchGate[];
  readonly resourceTransitions?: readonly CompiledResourceTransition[];
}

export interface CompiledResourceTransition {
  readonly event:
    | typeof ActivityEventType.PrReviewAccepted
    | typeof ActivityEventType.PrStateChanged
    | typeof ActivityEventType.PrChecksChanged;
  readonly retry?: { readonly max: number };
  readonly where?:
    | { readonly mergeability: typeof PullRequestMergeability.Conflicting }
    | { readonly state: typeof PullRequestState.Merged }
    | { readonly checks: typeof PullRequestCheckState.Failing };
  readonly target: TransitionTarget;
}

export interface CompiledStage extends Omit<StageConfig, 'activity' | 'execution' | 'on'> {
  readonly activity: ActivityName;
  readonly execution?: ActivityExecutionConfig;
  readonly on: Readonly<Record<string, CompiledOutcomeRoute>>;
}

export interface CompiledSupplementalCommand extends Omit<SupplementalCommandConfig, 'activity'> {
  readonly activity: ActivityName;
  readonly allowedActors: SupplementalCommandConfig['allowedActors'];
}

export interface CompiledWatch extends Omit<WatchConfig, 'workflow' | 'while' | 'id'> {
  readonly id: WatchId;
  readonly workflow: WorkflowName;
  readonly while: Omit<WatchConfig['while'], 'stages'> & {
    readonly stages: readonly StageName[];
  };
}

export interface CompiledWorkflow {
  readonly role: WorkflowRoleType;
  readonly delegation?: DelegationPolicy;
  readonly outputs?: Readonly<Record<string, z.infer<typeof workflowOutputSchema>>>;
  readonly remainingAgentSteps?: Readonly<Record<StageName, number>>;
  readonly name: WorkflowName;
  readonly entry: StageName;
  readonly commands: Readonly<Record<CommandName, CompiledSupplementalCommand>>;
  readonly watches: readonly Readonly<CompiledWatch>[];
  readonly stages: Readonly<Record<StageName, CompiledStage>>;
}
