import type { EventEnvelope, EventJournal } from '@atolis-hq/eventing';
import {
  ActivationSchedulerSubscriptionStatus,
  ControlStreamKind,
  type ActivationSchedulerSubscriptionHealthStatus,
} from '../control-plane/index.js';
import { type RunStatus } from '../execution/index.js';
import type { WorkflowInstanceView } from '../orchestration/index.js';
import type { ResourceView } from '../resources/index.js';
import {
  ApiCommandStatus,
  ApiHealthCheckKind,
  fromWorkItemKey,
  presentBoardCard,
  presentResource,
  presentStatus,
  presentWorkflowInstance,
  redactConfiguration,
  type ApiApplications,
  type ApiSystemApplications,
  type AuditEventResponse,
} from '../surfaces/index.js';
import { createAnalyticsDashboard } from './analytics-dashboard.js';
import { analyticsProjection, type AnalyticsProjectionView } from './analytics-projection.js';
import { createAnalyticsReports } from './analytics-reports.js';
import {
  boardConditionCounts,
  boardDelegationWait,
  boardFrozenAncestorLookup,
  boardProjection,
  normalizeBoardActiveRunPhase,
  type BoardProjectionView,
} from './board-projection.js';
import type { CompositionRoot } from './composition-root.js';
import { connectionSetup, runnerUsage } from './connection-setup.js';
import { primaryExternalRef, primaryRepository } from './external-ref.js';
import {
  createSelfUpdateFailureLog,
  describeSelfUpdateFailure,
} from './self-update-failure-log.js';
import { createExecutionApplications } from './surface-api-execution-applications.js';
import { projectionMeta, sampledMeta } from './surface-api-metadata.js';
import { projectionPage } from './surface-api-projection-pages.js';
import { createTriggerApplications } from './surface-api-trigger-applications.js';
import { createSurfaceWorkApplications } from './surface-api-work-applications.js';
import { createWorkflowCatalogueApplications } from './surface-api-workflow-catalogue.js';
import { createWorkflowDiagramApplications } from './surface-api-workflow-diagrams.js';
import { UpdateMaintenancePhase, type UpdateMaintenanceState } from './update-maintenance-lease.js';
import { wakeVersion } from './version.js';

export function createSurfaceApiApplications(
  root: CompositionRoot,
  now: () => string,
): ApiApplications {
  return {
    now,
    connections: connectionSetup(root),
    runnerUsage: runnerUsage(root),
    board: createBoardApplications(root, now),
    status: createStatusApplications(root, now),
    controlPlane: createControlPlaneApplications(root, now),
    triggers: createTriggerApplications(root, now),
    work: createSurfaceWorkApplications(root, now),
    resources: createResourceApplications(root, now),
    orchestration: createOrchestrationApplications(root, now),
    workflowDiagrams: createWorkflowDiagramApplications(root, now),
    workflows: createWorkflowCatalogueApplications(root, now),
    execution: createExecutionApplications(root, now),
    events: createEventApplications(root, now),
    observability: createObservabilityApplications(root, now),
    system: createSystemApplications(root, now),
  };
}

function createBoardApplications(root: CompositionRoot, now: () => string) {
  return {
    async list(query: Parameters<NonNullable<ApiApplications['board']>['list']>[0]) {
      const nowMs = Date.parse(now());
      const stored = await root.projections.read<BoardProjectionView>(
        boardProjection.name,
        'global',
      );
      const board = stored?.value ?? boardProjection.initial('global');
      const cards = Object.values(board.cards).sort((left, right) =>
        cardRecency(right).localeCompare(cardRecency(left)),
      );
      const offset = query.cursor?.position ?? 0;
      const page = cards.slice(offset, offset + query.limit);
      const frozenAncestor = boardFrozenAncestorLookup(board);
      const items = await Promise.all(
        page.map(async (card) => {
          const externalRef = await primaryExternalRef(root, card.workItemId);
          const repository = await primaryRepository(root, card.workItemId);
          const {
            activeRun: _legacyActiveRun,
            activeRuns: _activeRuns,
            delegatedCohort: _delegatedCohort,
            ...withoutActiveRuns
          } = card;
          const activeRuns = activeBoardRuns(board, card);
          const delegationWait = boardDelegationWait(card);
          const frozenAncestorWorkItemKey = frozenAncestor(card);
          return presentBoardCard({
            ...withoutActiveRuns,
            ...(delegationWait === undefined ? {} : { delegationWait }),
            ...(frozenAncestorWorkItemKey === undefined ? {} : { frozenAncestorWorkItemKey }),
            totalDurationMs: card.totalDurationMs ?? 0,
            activeRuns: Object.fromEntries(
              Object.entries(activeRuns).map(([runId, activeRun]) => [
                runId,
                { ...activeRun, elapsedMs: elapsedSince(activeRun.startedAt, nowMs) },
              ]),
            ),
            ...(externalRef === undefined ? {} : { externalRef }),
            ...(repository === undefined ? {} : { repository }),
            ...(card.lastRunAt === undefined
              ? {}
              : { lastRunAgeMs: elapsedSince(card.lastRunAt, nowMs) }),
          });
        }),
      );
      return {
        items,
        total: cards.length,
        ...(offset + query.limit < cards.length ? { nextPosition: offset + query.limit } : {}),
        conditionCounts: boardConditionCounts(board),
        meta: await projectionMeta(root.journal, stored === null ? [] : [stored], now()),
      };
    },
  };
}

function activeBoardRuns(
  board: BoardProjectionView,
  card: BoardProjectionView['cards'][string],
): Readonly<
  Record<
    string,
    {
      readonly action: string;
      readonly runnerName?: string;
      readonly startedAt: string;
      readonly phase: typeof RunStatus.Starting | typeof RunStatus.Started;
    }
  >
> {
  if (card.activeRuns !== undefined)
    return Object.fromEntries(
      Object.entries(card.activeRuns).map(([runId, activeRun]) => [
        runId,
        { ...activeRun, phase: normalizeBoardActiveRunPhase(activeRun.phase) },
      ]),
    );
  if (card.activeRun === undefined) return {};
  const legacyRunId = Object.entries(board.runs)
    .reverse()
    .find(([, workItemId]) => workItemId === card.workItemId)?.[0];
  return legacyRunId === undefined
    ? {}
    : {
        [legacyRunId]: {
          ...card.activeRun,
          phase: normalizeBoardActiveRunPhase(card.activeRun.phase),
        },
      };
}

function createStatusApplications(root: CompositionRoot, now: () => string) {
  return {
    async get() {
      const stored = await root.projections.read<BoardProjectionView>(
        boardProjection.name,
        'global',
      );
      return {
        data: presentStatus({
          conditionCounts: boardConditionCounts(stored?.value ?? boardProjection.initial('global')),
        }),
        meta: await projectionMeta(root.journal, stored === null ? [] : [stored], now()),
      };
    },
  };
}

function createResourceApplications(root: CompositionRoot, now: () => string) {
  return {
    async list(query: Parameters<ApiApplications['resources']['list']>[0]) {
      const stored = (await root.projections.list<ResourceView | null>('resources')).flatMap(
        (entry) => (entry.value === null ? [] : [{ ...entry, value: entry.value }]),
      );
      return projectionPage(
        root.journal,
        stored,
        query,
        presentResource(root.resolveResourceLink),
        {
          emptyAsOf: now(),
        },
      );
    },
  };
}

function createOrchestrationApplications(root: CompositionRoot, now: () => string) {
  return {
    async list(query: Parameters<ApiApplications['orchestration']['list']>[0]) {
      const stored = (
        await root.projections.list<WorkflowInstanceView | null>('orchestration')
      ).flatMap((entry) => (entry.value === null ? [] : [{ ...entry, value: entry.value }]));
      const filtered = stored.filter(
        (entry) => query.state === undefined || entry.value.status === query.state,
      );
      const workStates = new Map(
        await Promise.all(
          filtered.map(
            async ({ value }) =>
              [value.workItemId, (await root.work.get(value.workItemId))?.state] as const,
          ),
        ),
      );
      return projectionPage(
        root.journal,
        filtered,
        query,
        (value) => presentWorkflowInstance(value, workStates.get(value.workItemId)),
        {
          emptyAsOf: now(),
          provenance: stored,
        },
      );
    },
  };
}

function createEventApplications(root: CompositionRoot, now: () => string) {
  return {
    async list(query: Parameters<ApiApplications['events']['list']>[0]) {
      const workItemKey = query.workItemKey;
      const workItemId =
        workItemKey === undefined
          ? undefined
          : (() => {
              try {
                return fromWorkItemKey(workItemKey);
              } catch {
                return workItemKey;
              }
            })();
      const events = await filteredRecentEvents(
        root.journal,
        workItemId,
        query.cursor?.position,
        query.limit + 1,
      );
      const visible = events.slice(0, query.limit);
      const newest = visible[0];
      const oldest = visible.at(-1);
      const meta = await projectionMeta(
        root.journal,
        newest === undefined
          ? query.cursor === undefined
            ? []
            : [{ lastGlobalPosition: query.cursor.position }]
          : [{ lastGlobalPosition: newest.globalPosition }],
        now(),
      );
      return {
        items: presentEvents(visible),
        meta,
        ...(events.length > query.limit && oldest !== undefined
          ? { nextPosition: oldest.globalPosition }
          : {}),
        ...(newest === undefined && query.cursor === undefined
          ? {}
          : { continuationPosition: oldest?.globalPosition ?? query.cursor!.position }),
      };
    },
  };
}

async function filteredRecentEvents(
  journal: EventJournal,
  workItemId: string | undefined,
  before: number | undefined,
  limit: number,
): Promise<readonly EventEnvelope[]> {
  if (workItemId !== undefined && journal.readLatestMatching !== undefined)
    return journal.readLatestMatching(
      { streamId: workItemId, payloadField: 'workItemId', payloadValue: workItemId },
      before,
      limit,
    );
  return recentEvents(
    journal,
    before,
    limit,
    (event) =>
      workItemId === undefined ||
      event.stream.id === workItemId ||
      (typeof event.event.payload === 'object' &&
        event.event.payload !== null &&
        'workItemId' in event.event.payload &&
        event.event.payload.workItemId === workItemId),
  );
}

async function recentEvents(
  journal: EventJournal,
  beforeGlobalPosition: number | undefined,
  limit: number,
  include: (event: EventEnvelope) => boolean,
): Promise<readonly EventEnvelope[]> {
  const batchSize = Math.max(limit, 200);
  const selected: EventEnvelope[] = [];
  let before = beforeGlobalPosition;
  while (selected.length < limit) {
    const batch =
      journal.readLatest === undefined
        ? (await journal.readAll(0))
            .filter((event) => before === undefined || event.globalPosition < before)
            .slice(-batchSize)
            .reverse()
        : await journal.readLatest(before, batchSize);
    if (batch.length === 0) return selected;
    for (const event of batch) {
      if (include(event)) selected.push(event);
      if (selected.length === limit) return selected;
    }
    const oldest = batch.at(-1);
    if (oldest === undefined || batch.length < batchSize) return selected;
    before = oldest.globalPosition;
  }
  return selected;
}

function createObservabilityApplications(root: CompositionRoot, now: () => string) {
  return {
    dashboards: createAnalyticsDashboard(root, now),
    reports: createAnalyticsReports(
      root.projections,
      now,
      root.resolveResourceRepositoryIdentity,
      root.checkpoints,
      root.knownJournalPosition,
    ),
    async metrics(query = { days: 7 }) {
      const collectedAt = now();
      const stored = await root.projections.read<AnalyticsProjectionView>(
        analyticsProjection.name,
        'global',
      );
      const analytics = stored?.value ?? analyticsProjection.initial('global');
      const window = analyticsWindow(analytics, collectedAt, query.days);
      return {
        data: { collectedAt, window: window.range, values: window.values },
        meta: await projectionMeta(root.journal, stored === null ? [] : [stored], collectedAt),
      };
    },
  };
}

function createSystemApplications(root: CompositionRoot, now: () => string): ApiSystemApplications {
  return {
    async health() {
      const checkedAt = now();
      const selfUpdateFailure = await createSelfUpdateFailureLog(root.paths.wakeRoot).read();
      const processorHealth = new Map(
        (await root.processorRuntime.health()).map((snapshot) => [snapshot.consumer, snapshot]),
      );
      const schedulerOverlay = root.activationSchedulerSubscriber.health();
      const checks = [
        { name: 'journal', status: 'ok' as const },
        { name: 'projections', status: 'ok' as const },
        { name: 'checkpoints', status: 'ok' as const },
        selfUpdateFailure === null
          ? { name: 'self-update', status: 'ok' as const }
          : {
              name: 'self-update',
              status: 'degraded' as const,
              detail: describeSelfUpdateFailure(selfUpdateFailure),
            },
        ...root.processorRuntime.processors.map(({ consumer }) => {
          const snapshot = processorHealth.get(consumer);
          return subscriptionHealthCheck(
            consumer === 'subscriber:control-plane.activation-scheduler'
              ? 'activation-scheduler'
              : consumer,
            consumer === 'subscriber:control-plane.activation-scheduler' &&
              schedulerOverlay !== undefined &&
              snapshot !== undefined
              ? { ...snapshot, ...schedulerOverlay, checkpoint: snapshot.checkpoint }
              : snapshot,
          );
        }),
      ];
      const adapters = root.providers.flatMap((instance) =>
        (instance.health?.() ?? []).map((check) => ({
          adapter: instance.adapter,
          provider: instance.provider,
          ...check,
        })),
      );
      const failedAdapters = (root.providerFailures ?? []).map((failure) => ({
        adapter: failure.adapter,
        provider: failure.provider,
        scope: 'configuration',
        channel: 'initialization',
        status: 'degraded' as const,
        detail: sanitizeHealthErrorText(failure.error, maximumHealthErrorMessageLength),
        successCount: 0,
        failureCount: 1,
      }));
      return {
        data: {
          status:
            checks.some((check) => check.status === 'degraded') ||
            [...adapters, ...failedAdapters].some((check) => check.status === 'degraded')
              ? 'degraded'
              : 'ok',
          version: wakeVersion,
          checkedAt,
          checks,
          adapters: [...adapters, ...failedAdapters],
        },
        meta: sampledMeta(checkedAt),
      };
    },
    async configuration() {
      const sampledAt = now();
      return {
        data: { configuration: redactConfiguration(root.config) },
        meta: sampledMeta(sampledAt),
      };
    },
    async commands() {
      const sampledAt = now();
      return {
        data: {
          adapters: root.providers
            .filter((instance) => instance.commands !== undefined)
            .map((instance) => ({
              adapter: instance.adapter,
              provider: instance.provider,
              commands: instance.commands!(),
            })),
        },
        meta: sampledMeta(sampledAt),
      };
    },
    async webhooks() {
      const sampledAt = now();
      const adapters = await Promise.all(
        root.providers.flatMap((instance) =>
          instance.webhook === undefined
            ? []
            : [
                instance.webhook.setupInstructions().then((hooks) => ({
                  adapter: instance.adapter,
                  provider: instance.provider,
                  hooks,
                })),
              ],
        ),
      );
      return { data: { adapters }, meta: sampledMeta(sampledAt) };
    },
  };
}

function commandAccepted(command: { readonly idempotencyKey: string }, acceptedAt: string) {
  return {
    commandId: 'control:' + command.idempotencyKey,
    idempotencyKey: command.idempotencyKey,
    acceptedAt,
    status: ApiCommandStatus.Accepted,
  };
}

function subscriptionHealthCheck(
  name: string,
  snapshot:
    | {
        readonly status: ActivationSchedulerSubscriptionHealthStatus;
        readonly checkpoint: number;
        readonly consecutiveFailures: number;
        readonly lastError?: unknown;
      }
    | undefined,
) {
  const status = snapshot?.status ?? ActivationSchedulerSubscriptionStatus.Starting;
  const checkpoint = snapshot?.checkpoint ?? 0;
  const consecutiveFailures = snapshot?.consecutiveFailures ?? 0;
  return {
    name,
    kind: ApiHealthCheckKind.Processor,
    status:
      status === ActivationSchedulerSubscriptionStatus.Healthy
        ? ('ok' as const)
        : ('degraded' as const),
    detail: `${status} at checkpoint ${checkpoint} after ${consecutiveFailures} failures${describeHealthError(snapshot?.lastError)}`,
  };
}

const maximumHealthErrorNameLength = 120;
const maximumHealthErrorMessageLength = 500;
const assignedCredential =
  /((?:access_token|authorization|token|secret|password|key|signature|sig|x-amz-signature|x-amz-credential|x-goog-signature)=)[^\s&]+/gi;
const authorizationCredential = /\b(?:bearer|basic|token)\s+\S+/gi;
const providerCredential = /\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)\b/g;

function describeHealthError(error: unknown): string {
  if (error === undefined) return '';

  let name = 'Error';
  let message: unknown;
  try {
    if (error instanceof Error) {
      name = typeof error.name === 'string' ? error.name : String(error.name);
      message = error.message;
    } else if (typeof error === 'string') {
      message = error;
    } else if (typeof error === 'object' && error !== null) {
      const candidate = error as { readonly name?: unknown; readonly message?: unknown };
      if (typeof candidate.name === 'string') name = candidate.name;
      if (typeof candidate.message === 'string') message = candidate.message;
      else message = String(error);
    } else {
      message = String(error);
    }
  } catch {
    message = 'Unknown failure';
  }

  return `; last error ${sanitizeHealthErrorText(name, maximumHealthErrorNameLength)}: ${sanitizeHealthErrorText(toHealthErrorText(message), maximumHealthErrorMessageLength)}`;
}

function sanitizeHealthErrorText(value: string, maximumLength: number): string {
  const sanitized = value
    .replace(assignedCredential, '$1[REDACTED]')
    .replace(authorizationCredential, '[REDACTED]')
    .replace(providerCredential, '[REDACTED]')
    .replaceAll('\n', ' ')
    .replaceAll('\r', ' ')
    .replaceAll('\t', ' ')
    .trim();
  return sanitized.slice(0, maximumLength) || 'Unknown failure';
}

function toHealthErrorText(value: unknown): string {
  try {
    return typeof value === 'string' ? value : String(value);
  } catch {
    return 'Unknown failure';
  }
}

function createControlPlaneApplications(root: CompositionRoot, now: () => string) {
  return {
    status: () => readControlPlaneStatus(root, now),
    async pauseDispatch(command: { readonly idempotencyKey: string }) {
      await root.controlPlane.pauseDispatch(command.idempotencyKey);
      return commandAccepted(command, now());
    },
    async resumeDispatch(command: { readonly idempotencyKey: string }) {
      await root.controlPlane.resumeDispatch(command.idempotencyKey);
      return commandAccepted(command, now());
    },
    async clearMaintenance(command: {
      readonly idempotencyKey: string;
      readonly attemptId: string;
    }) {
      const lease = await root.maintenance.read();
      if (
        lease === null ||
        lease.attemptId !== command.attemptId ||
        lease.phase !== UpdateMaintenancePhase.Failed
      )
        return maintenanceClearConflict(lease);
      try {
        await root.maintenance.clearFailed(command.attemptId);
      } catch {
        return maintenanceClearConflict(await root.maintenance.read());
      }
      return commandAccepted(command, now());
    },
  };
}

function maintenanceClearConflict(lease: UpdateMaintenanceState | null) {
  return {
    conflict: true as const,
    code: 'maintenance-not-clearable',
    detail: 'The failed maintenance lease is no longer available to clear',
    retryable: false,
    ...(lease === null
      ? {}
      : {
          current: { attemptId: lease.attemptId, phase: lease.phase, startedAt: lease.startedAt },
        }),
  };
}

export async function readControlPlaneStatus(root: CompositionRoot, now: () => string) {
  const stored = await root.projections.read<{
    readonly dispatchPausedUntil: string | null;
    readonly dispatchPauseReason?: string;
  }>(ControlStreamKind.Global, 'global');
  const meta = await projectionMeta(root.journal, stored === null ? [] : [stored], now());
  const lease = await root.maintenance.read();
  return {
    data: {
      dispatchPaused:
        stored?.value.dispatchPausedUntil !== null &&
        stored?.value.dispatchPausedUntil !== undefined,
      ...(stored?.value.dispatchPausedUntil == null
        ? {}
        : { dispatchPausedUntil: stored.value.dispatchPausedUntil }),
      ...(stored?.value.dispatchPauseReason === undefined
        ? {}
        : { dispatchPauseReason: stored.value.dispatchPauseReason }),
      updatedAt: meta.asOf,
      ...(lease === null
        ? {}
        : {
            maintenanceLease: {
              attemptId: lease.attemptId,
              phase: lease.phase,
              startedAt: lease.startedAt,
              ...(lease.failure === undefined ? {} : { failure: lease.failure }),
            },
          }),
    },
    meta,
  };
}

function cardRecency(card: { readonly dwellSince: string; readonly lastRunAt?: string }): string {
  return card.lastRunAt ?? card.dwellSince;
}

export function elapsedSince(timestamp: string, nowMs: number): number {
  return nowMs - Date.parse(timestamp);
}

function presentEvents(events: readonly EventEnvelope[]): readonly AuditEventResponse[] {
  return events.map((event) => ({
    id: event.event.eventId,
    type: event.event.eventType,
    occurredAt: event.event.occurredAt,
    position: event.globalPosition,
    stream: event.stream,
    causationId: event.event.causationId,
    correlationId: event.event.correlationId,
    payload: event.event.payload,
  }));
}

function analyticsWindow(analytics: AnalyticsProjectionView, collectedAt: string, days: number) {
  const end = collectedAt.slice(0, 10);
  const endDate = new Date(`${end}T00:00:00.000Z`);
  const startDate = new Date(endDate);
  startDate.setUTCDate(startDate.getUTCDate() - (days - 1));
  const from = startDate.toISOString().slice(0, 10);
  const values = Object.entries(analytics.days)
    .filter(([day]) => day >= from && day <= end)
    .reduce(
      (totals, [, bucket]) => ({
        events: totals.events + bucket.events,
        workItems: totals.workItems + bucket.workItems,
        runs: totals.runs + bucket.runs,
      }),
      { events: 0, workItems: 0, runs: 0 },
    );
  return { range: { days, from, to: end }, values };
}
