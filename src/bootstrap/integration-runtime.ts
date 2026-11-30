import {
  EventActorKind,
  correlationId,
  type CheckpointStore,
  type EventJournal,
  type EventProcessor,
  type ProcessorRunSerialiser,
  type ProcessorStateStore,
  type ProjectionStore,
} from '@atolis-hq/eventing';
import { join } from 'node:path';
import { z } from 'zod';
import {
  ActivityExecutionKind,
  activityName,
  type ActivityRegistry,
  type createPullRequestService,
} from '../activities/index.js';
import {
  ControlEventType,
  ControlStreamKind,
  TriggerService,
  createDurableRunnerIneligibility,
  createIntakePipeline,
  createRunnerPipeline,
  createTriggerReactor,
  createWorkCancellationPolicy,
  hasOpenWorkCapacity,
  readOpenWorkItemIds,
  reconcileDelegatedWorkConclusions,
  selectControlEvent,
  triggerInvocationProjection,
  triggerInvocationStream,
  type IntakePipeline,
  type RunnerPipeline,
  type TriggerCheckpointStore,
  type TriggerConfig,
  type TriggerInvocationView,
  type createControlPlaneService,
} from '../control-plane/index.js';
import type { createConversationService } from '../conversations/index.js';
import { ConversationOriginKind, workItemIdForConversation } from '../conversations/index.js';
import {
  ExecutionStreamKind,
  NoEligibleRunnerError,
  RunRepository,
  createRuntimeMemoryProfile,
  decodeActivationExecutionEvent,
  isActiveRunStatus,
  isRunStream,
  runId,
  type RunnerRegistry,
  type RuntimeMemoryProfile,
  type createExecutionService,
} from '../execution/index.js';
import {
  AgentRunPublicationReactor,
  ArtifactRegistrationReactor,
  DeliveryOutcomeReactor,
  DeliveryService,
  IntegrationStreamKind,
  ProviderRegistry,
  createFailingCheckNamesReader,
  deliveryProjectionDefinitions,
  fakeProviderDefinition,
  publishConversationCommandFeedback,
  reconcileMergedDeliveries,
  type DeliveryIntentView,
  type DurableFakeDeliveryProvider,
  type ExternalDeliveryAdapter,
  type ProviderCompositionFailure,
  type ProviderDefinition,
  type ProviderInstance,
  type WorkflowRouter,
} from '../integrations/index.js';
import { type Clock, type UlidIdGenerator } from '../kernel/index.js';
import {
  compileWorkflowSelectors,
  createConversationCommandReactor,
  createObservedStateReactor,
  createPullRequestTransitionEvidence,
  createResourceTransitionReactor,
  createWatchReactor,
  createWatchReconciler,
  isWorkflowInstanceStream,
  selectWorkflow,
  workflowInstanceId,
  workflowName,
  type createOrchestrationService,
} from '../orchestration/index.js';
import {
  BuiltInResourceCapability,
  resourceId,
  type createResourceLookup,
  type createResourceService,
} from '../resources/index.js';
import { isWorkItemStream, workItemId, type createWorkService } from '../work/index.js';
import { decodeCanonicalEvent } from './canonical-events.js';
import type { ResolvedWakeModulesConfig } from './config/load-config.js';
import type { EventProcessorRuntime } from './event-processor-runtime.js';
import { hydrateFakeProviderEvidence } from './fake-provider-files.js';
import { createPollCoordinator, type PollCoordinator } from './poll-coordinator.js';
import {
  createRuntimeProjectionSubscriptions,
  type RuntimeProjectionSubscriptions,
} from './projection-runtime.js';
import { createCapabilityResourceTransitionEvidence } from './resource-transition-evidence.js';

// A pass delivers up to this many intents, or stops after this long, whichever
// comes first, so provider I/O cannot hold the runner loop indefinitely.
const maxDeliveriesPerPass = 10;
const maxDeliveryPassMs = 15_000;

export interface IntegrationRuntime {
  readonly triggers: TriggerService;
  readonly projectionSubscriptions: RuntimeProjectionSubscriptions;
  readonly processors: readonly EventProcessor[];
  readonly providers: readonly ProviderInstance[];
  readonly providerFailures: readonly ProviderCompositionFailure[];
  readonly delivery: DeliveryService;
  readonly intakePipeline: IntakePipeline;
  readonly runnerPipeline: RunnerPipeline;
  readonly closePolling: () => void;
  readonly requestImmediatePoll: (adapter: string) => void;
}

export interface IntegrationRuntimeInput {
  readonly activities: ActivityRegistry;
  readonly runners: RunnerRegistry;
  readonly config: ResolvedWakeModulesConfig;
  readonly journal: EventJournal;
  readonly projections: ProjectionStore;
  readonly checkpoints: CheckpointStore;
  readonly processorState: ProcessorStateStore;
  readonly resources: ReturnType<typeof createResourceService>;
  readonly lookup: ReturnType<typeof createResourceLookup>;
  readonly pullRequests: ReturnType<typeof createPullRequestService>;
  readonly work: ReturnType<typeof createWorkService>;
  readonly conversations: ReturnType<typeof createConversationService>;
  readonly orchestration: ReturnType<typeof createOrchestrationService>;
  readonly execution: ReturnType<typeof createExecutionService>;
  readonly controlPlane: ReturnType<typeof createControlPlaneService>;
  readonly isPaused: () => Promise<boolean>;
  readonly clock: Clock;
  readonly ids: UlidIdGenerator;
  readonly wakeRoot: string;
  readonly subscriptionRunSerialiser: ProcessorRunSerialiser;
  readonly processorRuntime: EventProcessorRuntime;
  readonly triggerCheckpoints: TriggerCheckpointStore;
  readonly reconcileArtifactContext?: () => Promise<void>;
  readonly triggerCoordinationKey?: (config: TriggerConfig) => string;
  readonly decorateDeliveryAdapter?: (
    adapter: ExternalDeliveryAdapter,
    provider: ProviderInstance,
  ) => ExternalDeliveryAdapter;
  readonly fakeDeliveryProvider?: DurableFakeDeliveryProvider;
  readonly providerDefinitions: readonly ProviderDefinition[];
}

export async function composeIntegrationRuntime(
  input: IntegrationRuntimeInput,
): Promise<IntegrationRuntime> {
  const memoryProfile =
    process.env.WAKE_MEMORY_PROFILE === 'runner'
      ? createRuntimeMemoryProfile({
          write: (line) => process.stderr.write(line),
          now: () => input.clock.now().toISOString(),
          memoryUsage: () => process.memoryUsage(),
        })
      : undefined;
  const { instances, failures: providerFailures } = await composeProviders(input);
  const composedProviders =
    input.fakeDeliveryProvider === undefined
      ? instances
      : instances.map((provider) =>
          provider.adapter === 'fake'
            ? { ...provider, delivery: input.fakeDeliveryProvider! }
            : provider,
        );
  const providers = input.decorateDeliveryAdapter
    ? composedProviders.map((provider) => ({
        ...provider,
        delivery: input.decorateDeliveryAdapter!(provider.delivery, provider),
      }))
    : composedProviders;
  const projectionSubscriptions = createRuntimeProjectionSubscriptions(
    input.journal,
    input.projections,
    input.checkpoints,
    input.processorRuntime,
    input.subscriptionRunSerialiser,
  );
  const delivery = new DeliveryService({
    journal: input.journal,
    intents: async () =>
      (await input.projections.list<DeliveryIntentView>(IntegrationStreamKind.Delivery)).map(
        ({ value }) => value,
      ),
    resource: async (id) => {
      const resource = await input.resources.get(resourceId(id));
      return resource === null
        ? null
        : { resourceId: resource.resourceId, adapter: resource.externalKey.adapter };
    },
    adapter: (name) => {
      const provider = providers.find((candidate) => candidate.adapter === name);
      return provider?.delivery ?? null;
    },
    now: () => input.clock.now().toISOString(),
  });
  const runnerIneligibility = createDurableRunnerIneligibility(input.journal, () =>
    input.clock.now().toISOString(),
  );
  const triggerRuns = new RunRepository(input.journal);
  const triggers = new TriggerService({
    state: input.processorState,
    history: async () => {
      await projectionSubscriptions.catchUp(triggerInvocationProjection);
      return (
        await input.projections.list<TriggerInvocationView | null>(triggerInvocationProjection.name)
      ).flatMap(({ value }) => (value === null ? [] : [value]));
    },
    invocationScope: async (item) => {
      const work = await input.work.get(workItemId(item));
      const origin = work?.delegation?.rootWorkItemId ?? item;
      const claim = (await input.journal.readStream(triggerInvocationStream(origin)))
        .map(selectControlEvent)
        .find((event) => event?.event.eventType === ControlEventType.TriggerInvocationClaimed);
      return claim?.event.eventType === ControlEventType.TriggerInvocationClaimed
        ? claim.event.payload.coordinationKey
        : null;
    },
    ...(input.triggerCoordinationKey === undefined
      ? {}
      : { coordinationKey: input.triggerCoordinationKey }),
    serialise: input.subscriptionRunSerialiser,
    configurations: () => input.config.controlPlane.triggers,
    isDispatchPaused: input.isPaused,
    sourceWorkItem: async (event) => {
      if (isWorkItemStream(event.stream)) return event.stream.id;
      let workflowId: string | undefined;
      if (isWorkflowInstanceStream(event.stream)) workflowId = event.stream.id;
      if (isRunStream(event.stream))
        workflowId = (await triggerRuns.load(runId(event.stream.id))).view?.workflowInstanceId;
      if (event.stream.kind === ExecutionStreamKind.Activation)
        workflowId = (
          await triggerRuns.load(runId(decodeActivationExecutionEvent(event).event.payload.runId))
        ).view?.workflowInstanceId;
      if (workflowId === undefined) return null;
      const seen = new Set<string>();
      while (!seen.has(workflowId)) {
        seen.add(workflowId);
        const instance = await input.orchestration.get(workflowInstanceId(workflowId));
        if (instance === null) return null;
        if (instance.parentWorkflowInstanceId === undefined) return instance.workItemId;
        workflowId = instance.parentWorkflowInstanceId;
      }
      throw new Error('Cyclic workflow provenance');
    },
    journal: input.journal,
    capacityAvailable: async (trigger) => {
      if (await input.isPaused()) return false;
      const active = (await input.execution.list()).filter((run) => isActiveRunStatus(run.status));
      if (active.length >= input.config.controlPlane.maxConcurrentRuns) return false;
      if (!(await openWorkCapacityAvailable())) return false;
      const workflow = input.config.orchestration.workflows[trigger.workflow]!;
      const stage = workflow.stages[workflow.entry ?? Object.keys(workflow.stages)[0]!]!;
      const pool = stage.execution?.runnerPool ?? input.config.execution.defaultRunnerPool;
      if (input.config.execution.runnerPools[pool] === undefined) return false;
      if (
        input.activities.describe(activityName(stage.activity)).executionKind !==
        ActivityExecutionKind.Agent
      )
        return true;
      try {
        input.runners.resolve(pool, await runnerIneligibility(), { ephemeralMcp: true });
        return true;
      } catch (error) {
        if (error instanceof NoEligibleRunnerError) return false;
        throw error;
      }
    },
    checkpoint: input.triggerCheckpoints,
    ids: input.ids,
    work: input.work,
    orchestration: input.orchestration,
    now: () => input.clock.now().toISOString(),
  });

  async function openWorkCapacityAvailable(): Promise<boolean> {
    const limit = input.config.controlPlane.maxOpenWorkItems ?? null;
    return (
      limit === null ||
      hasOpenWorkCapacity(
        readOpenWorkItemIds(
          await input.orchestration.listAll(),
          await input.work.deliverySnapshot(),
        ),
        limit,
      )
    );
  }

  const triggerReactors = input.config.controlPlane.triggers.map((config) =>
    createTriggerReactor(triggers, config, decodeCanonicalEvent),
  );
  // Registration starts at the current journal boundary; historical facts are not sources.
  const registrationSchema = z.object({ position: z.number().int().nonnegative() }).strict();
  for (const reactor of triggerReactors) {
    await input.subscriptionRunSerialiser(
      reactor.consumer,
      new AbortController().signal,
      async () => {
        const stored = await input.processorState.read(reactor.consumer, 'registration');
        const position =
          stored === null
            ? await input.journal.latestGlobalPosition()
            : registrationSchema.parse(stored.value).position;
        if (stored === null)
          await input.processorState.write({
            consumer: reactor.consumer,
            key: 'registration',
            value: { position },
          });
        // The registration boundary is written first so an interrupted checkpoint save
        // can recover that boundary without skipping sources observed in the meantime.
        if ((await input.checkpoints.load(reactor.consumer)) < position)
          await input.checkpoints.save(reactor.consumer, position);
      },
    );
  }
  const artifacts = new ArtifactRegistrationReactor({
    journal: input.journal,
    resources: input.resources,
    ids: input.ids,
    providers,
    runs: input.execution,
  });
  const runs = new RunRepository(input.journal);
  const replies = providers.find(
    (provider) => provider.replyPublication !== undefined,
  )?.replyPublication;
  const agentRunPublications = new AgentRunPublicationReactor({
    journal: input.journal,
    runs,
    resources: input.resources,
    orchestration: input.orchestration,
    work: input.work,
    conversations: input.conversations,
    ...(replies === undefined ? {} : { replies }),
  });
  const watch = createWatchReactor(
    input.orchestration,
    () => input.orchestration.watchEventTypes(),
    runs,
  );
  const watchReconciler = createWatchReconciler(
    input.orchestration,
    input.journal,
    input.checkpoints,
    runs,
  );
  const resourceTransitionEvidence = createCapabilityResourceTransitionEvidence({
    resources: input.resources,
    policies: [
      {
        capabilities: [
          BuiltInResourceCapability.Mergeable,
          BuiltInResourceCapability.Reviewable,
          BuiltInResourceCapability.Approvable,
        ],
        policy: createPullRequestTransitionEvidence(
          input.pullRequests,
          createFailingCheckNamesReader(input.journal, input.resources),
        ),
      },
    ],
  });
  const observedState = createObservedStateReactor(input.orchestration);
  const resourceTransitions = createResourceTransitionReactor(
    input.orchestration,
    resourceTransitionEvidence,
  );
  const recoverMergedWaits = () =>
    input.orchestration.recoverPolicyBlockedMerges(resourceTransitionEvidence, {
      commandId: input.ids.next('command'),
      correlationId: 'merge-recovery' as never,
      occurredAt: input.clock.now().toISOString(),
      actor: { kind: EventActorKind.System, id: 'merge-recovery' },
    });
  input.orchestration.setAcceptSignalOperationCoordinator(async (operation) => {
    await input.processorRuntime.catchUpThrough(
      'resource-transition signal',
      await input.journal.latestGlobalPosition(),
      [resourceTransitions.processor],
    );
    await recoverMergedWaits();
    return operation();
  });
  const outcomes = new DeliveryOutcomeReactor(
    input.journal,
    input.orchestration,
    input.projections,
    input.processorState,
    input.conversations,
    input.subscriptionRunSerialiser,
  );
  const conversationCommands = createConversationCommandReactor(input.orchestration, {
    conversations: input.conversations,
    publish: async (event, body, context) => {
      if (event.entry.origin.kind !== ConversationOriginKind.External) return;
      await publishConversationCommandFeedback({
        journal: input.journal,
        orchestration: input.orchestration,
        workItemId: workItemIdForConversation(event.conversationId),
        resourceId: event.entry.origin.resourceId,
        body,
        context,
      });
    },
  });
  // Only poll hits a rate-limited external API, so only this half of the
  // Tick needs a backing-off host; see bootstrap/surface-cli-applications.ts.
  // Inbound translation reads durable provider facts through its own services,
  // so it has no projection freshness dependency that could hold shutdown or
  // unrelated resident work behind a blocked projection consumer.
  const pollCoordinator = createPollCoordinator({
    journal: input.journal,
    wakeRoot: input.wakeRoot,
  });
  const intakePipeline = createIntakePipeline({
    isPaused: input.isPaused,
    poll: async (signal) => {
      return observeMemory(memoryProfile, 'intake.poll', async () => {
        let appended = 0;
        for (const provider of providers)
          appended += (await pollCoordinator.poll(provider, signal)).appended;
        return appended;
      });
    },
  });
  const runnerPipeline = createRunnerPipeline({
    isPaused: input.isPaused,
    runTriggers: () =>
      observeMemory(memoryProfile, 'runner.triggers', async () => {
        await observeMemory(memoryProfile, 'runner.triggers.artifact-context', async () =>
          input.reconcileArtifactContext?.(),
        );
        await observeMemory(memoryProfile, 'runner.triggers.reconcile', () =>
          triggers.reconcile({
            commandId: input.ids.next('command'),
            correlationId: correlationId('trigger-recovery'),
            occurredAt: input.clock.now().toISOString(),
            actor: { kind: EventActorKind.System, id: ControlStreamKind.Global },
          }),
        );
        for (const trigger of input.config.controlPlane.triggers)
          await observeMemory(memoryProfile, 'runner.triggers.run', () =>
            triggers.run(trigger, {
              commandId: input.ids.next('command'),
              correlationId: correlationId('trigger-tick'),
              occurredAt: input.clock.now().toISOString(),
              actor: { kind: EventActorKind.System, id: ControlStreamKind.Global },
            }),
          );
      }),
    maintain: () =>
      observeMemory(memoryProfile, 'runner.maintenance', async () => {
        const step = <T>(name: string, operation: () => Promise<T>) =>
          observeMemory(memoryProfile, `runner.maintenance.${name}`, operation);
        await step('delegated-conclusions', () =>
          reconcileDelegatedWorkConclusions(
            input.work,
            createWorkCancellationPolicy(
              input.work,
              input.orchestration,
              input.execution,
              input.clock,
              input.ids,
            ),
          ),
        );
        await step('merged-waits', recoverMergedWaits);
        await step('watches', () => watchReconciler.reconcileOnce());
        await step('artifacts', () => artifacts.reconcileOnce());
        await step('merged-deliveries', () =>
          reconcileMergedDeliveries({
            journal: input.journal,
            projections: input.projections,
            orchestration: input.orchestration,
            pullRequests: input.pullRequests,
          }),
        );
        await step('outcomes', () => outcomes.reconcileOnce());
        for (const provider of providers) {
          await step(`provider.${provider.adapter}.reconciler`, async () =>
            provider.reconciler?.reconcileOnce(),
          );
        }
      }),
    deliver: (signal) =>
      observeMemory(memoryProfile, 'runner.deliver', async () => {
        // Delivery reads its outbox from a projection. Projection writes do
        // not append journal facts, so catch up this one dependency directly
        // instead of waiting for unrelated resident projection consumers.
        // One intent per pass left a merge waiting behind every earlier comment
        // for as many whole runner cycles; drain a bounded batch, most urgent first.
        const attempted = new Set<string>();
        const startedAt = performance.now();
        while (
          attempted.size < maxDeliveriesPerPass &&
          performance.now() - startedAt < maxDeliveryPassMs &&
          !signal.aborted
        ) {
          for (const definition of deliveryProjectionDefinitions)
            await projectionSubscriptions.catchUp(definition, signal);
          const intent = await delivery.deliverNext(signal, { skip: attempted });
          if (intent === null) break;
          attempted.add(intent.intentEventId);
        }
      }),
    afterDelivery: () =>
      observeMemory(memoryProfile, 'runner.provider-maintenance', async () => {
        // Provider maintenance reconciles external state (e.g. GitHub labels) over
        // the network; it must never hold back a delivery that gates a workflow.
        for (const provider of providers)
          await observeMemory(
            memoryProfile,
            `runner.provider-maintenance.${provider.adapter}`,
            async () => provider.maintenance?.runOnce(),
          );
      }),
  });
  const requestImmediatePoll = createImmediatePollRequester(
    providers,
    input.journal,
    input.wakeRoot,
    pollCoordinator,
  );
  return {
    triggers,
    projectionSubscriptions,
    processors: [
      ...projectionSubscriptions.processors,
      ...triggerReactors,
      watch.processor,
      resourceTransitions.processor,
      observedState,
      artifacts.processor,
      outcomes.processor,
      agentRunPublications.processor,
      conversationCommands.processor,
      ...providers.map((provider) => provider.inbound.processor),
    ],
    providers,
    providerFailures,
    delivery,
    intakePipeline,
    runnerPipeline,
    requestImmediatePoll,
    closePolling: () => pollCoordinator.close(),
  };
}

/** Coalesces provider webhook requests while retaining the source's durable poll semantics. */
export function createImmediatePollRequester(
  providers: readonly ProviderInstance[],
  journal: EventJournal,
  wakeRoot: string,
  coordinator: PollCoordinator = createPollCoordinator({ journal, wakeRoot }),
): (adapter: string) => void {
  return (adapter: string) => {
    const provider = providers.find((candidate) => candidate.adapter === adapter);
    if (provider === undefined) return;
    // Immediate joins retain one coalesced follow-up behind the current attempt.
    coordinator
      .poll(provider, new AbortController().signal, { bypassInterval: true })
      .catch((error) => console.error(`Webhook polling ${adapter} failed`, error));
  };
}

async function observeMemory<T>(
  profile: RuntimeMemoryProfile | undefined,
  phase: string,
  operation: () => Promise<T>,
): Promise<T> {
  profile?.sample(`${phase}.before`);
  try {
    return await operation();
  } finally {
    profile?.sample(`${phase}.settled`);
  }
}

// Configuration is the only routing authority: adapters ask, they never propose.
function createWorkflowRouter(
  orchestration: ResolvedWakeModulesConfig['orchestration'],
): WorkflowRouter {
  const selectors = compileWorkflowSelectors(orchestration.workflowSelectors);
  const fallback = workflowName(orchestration.default);
  return { select: (candidate) => selectWorkflow(candidate, selectors, fallback) };
}

export async function composeProviders(
  input: Pick<
    IntegrationRuntimeInput,
    | 'wakeRoot'
    | 'config'
    | 'work'
    | 'conversations'
    | 'resources'
    | 'lookup'
    | 'pullRequests'
    | 'journal'
    | 'orchestration'
    | 'ids'
    | 'clock'
    | 'checkpoints'
    | 'execution'
    | 'providerDefinitions'
  >,
) {
  const registry = new ProviderRegistry();
  registry.register(fakeProviderDefinition);
  for (const definition of input.providerDefinitions) registry.register(definition);
  return registry.compose(
    await hydrateFakeProviderEvidence(input.wakeRoot, input.config.integrations),
    {
      publicUiUrl: input.config.surfaces.web.publicUrl,
      providerStateRoot: join(input.wakeRoot, '.wake'),
      work: input.work,
      conversations: input.conversations,
      resources: input.resources,
      resourceLookup: input.lookup,
      pullRequests: input.pullRequests,
      runs: new RunRepository(input.journal),
      orchestration: input.orchestration,
      ids: input.ids,
      clock: input.clock,
      journal: input.journal,
      checkpoints: input.checkpoints,
      routing: createWorkflowRouter(input.config.orchestration),
      conclusion: createWorkCancellationPolicy(
        input.work,
        input.orchestration,
        input.execution,
        input.clock,
        input.ids,
      ),
    },
  );
}
