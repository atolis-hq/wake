/**
 * Journal-scanning analytics, retained only as an equivalence oracle and benchmark baseline for the
 * maintained read-model implementation. Production analytics requests never use these.
 */
import { scanJournal, yieldScan, type EventEnvelope, type EventJournal } from '@atolis-hq/eventing';
import { repositoryIdentitiesByWork } from '../../src/bootstrap/run-repository-lookup.js';
import {
  aggregateRunAnalytics,
  foldRunEvent,
  RunReportId,
  selectRunExecutionEvent,
  type RunRepositoryLookup,
  type RunSummary,
  type RunView,
} from '../../src/execution/index.js';
import type {
  BreakdownReport,
  DurationReport,
  ReportDefinition,
  ReportQuery,
  TimeSeriesReport,
} from '../../src/kernel/index.js';
import {
  acceptDeliveryFact,
  deliveryActivityFromFacts,
  DeliveryActivityReportId,
  OrchestrationEventType,
  selectWorkflowOrchestrationEvent,
  workCompletionSummaryFromFacts,
  WorkReportId,
  workThroughputFromFacts,
  type CompletionFacts,
  type DeliveryFacts,
} from '../../src/orchestration/index.js';
import {
  resourceCorrelationProjection,
  resourceProjection,
  selectResourceEvent,
  type ResourceCorrelationView,
  type ResourceRepositoryIdentityResolver,
  type ResourceView,
} from '../../src/resources/index.js';
import { selectWorkEvent, WorkEventType, type WorkItemId } from '../../src/work/index.js';

async function readRuns(journal: EventJournal, query: ReportQuery) {
  const grouped = new Map<string, RunView>();
  for await (const event of scanJournal(journal, query.signal)) {
    const owned = selectRunExecutionEvent(event);
    if (owned === null) continue;
    grouped.set(owned.stream.id, foldRunEvent(grouped.get(owned.stream.id) ?? null, owned));
  }
  return grouped;
}

export async function queryRunAnalytics(
  journal: EventJournal,
  query: ReportQuery,
  repositories?: RunRepositoryLookup,
): Promise<{
  duration: DurationReport;
  report: TimeSeriesReport;
  breakdown: BreakdownReport;
  usage: TimeSeriesReport;
  summary: RunSummary;
}> {
  return aggregateRunAnalytics((await readRuns(journal, query)).values(), query, repositories);
}

export function createRunDurationReport(journal: EventJournal): ReportDefinition {
  return {
    id: RunReportId.Duration,
    title: 'Run duration',
    query: async (query) => (await queryRunAnalytics(journal, query)).duration,
  };
}

export function createRunUsageReport(journal: EventJournal): ReportDefinition {
  return {
    id: RunReportId.Usage,
    title: 'Token and cost usage',
    query: async (query) => (await queryRunAnalytics(journal, query)).usage,
  };
}

export function createRunBreakdownReport(
  journal: EventJournal,
  repositories?: RunRepositoryLookup,
): ReportDefinition {
  return {
    id: RunReportId.Breakdown,
    title: 'Run breakdowns by dimension',
    query: async (query) => (await queryRunAnalytics(journal, query, repositories)).breakdown,
  };
}

export function createRunOutcomesReport(journal: EventJournal): ReportDefinition {
  return {
    id: RunReportId.Outcomes,
    title: 'Run outcomes over time',
    query: async (query) => (await queryRunAnalytics(journal, query)).report,
  };
}

function acceptFact(facts: CompletionFacts, event: EventEnvelope): void {
  const work = selectWorkEvent(event);
  if (work?.event.eventType === WorkEventType.ItemCreated) {
    facts.created.set(work.stream.id, Date.parse(work.event.occurredAt));
    facts.titles.set(work.stream.id, work.event.payload.objective);
    if (work.event.payload.delegation !== undefined) facts.delegated.add(work.stream.id);
  }
  const workflow = selectWorkflowOrchestrationEvent(event);
  if (workflow === null) return;
  switch (workflow.event.eventType) {
    case OrchestrationEventType.InstanceStarted:
      if (
        !('parentWorkflowInstanceId' in workflow.event.payload) &&
        !facts.delegated.has(workflow.event.payload.workItemId)
      )
        facts.instances.set(workflow.stream.id, workflow.event.payload.workItemId);
      return;
    case OrchestrationEventType.InstanceCompleted: {
      const id = facts.instances.get(workflow.stream.id);
      if (id !== undefined && !facts.completed.has(id))
        facts.completed.set(id, Date.parse(workflow.event.occurredAt));
      return;
    }
    default:
      return;
  }
}

export async function readCompletionFacts(journal: EventJournal, query: ReportQuery) {
  const facts: CompletionFacts = {
    created: new Map(),
    titles: new Map(),
    instances: new Map(),
    completed: new Map(),
    delegated: new Set(),
  };
  for await (const event of scanJournal(journal, query.signal)) acceptFact(facts, event);
  return facts;
}

export async function queryWorkCompletionSummary(
  journal: EventJournal,
  query: ReportQuery,
  shared?: CompletionFacts,
) {
  return workCompletionSummaryFromFacts(
    shared ?? (await readCompletionFacts(journal, query)),
    query,
  );
}

export async function queryWorkThroughput(journal: EventJournal, query: ReportQuery) {
  return workThroughputFromFacts(await readCompletionFacts(journal, query), query);
}

export function createWorkThroughputReport(journal: EventJournal): ReportDefinition {
  return {
    id: WorkReportId.Throughput,
    title: 'Work item throughput',
    query: (query) => queryWorkThroughput(journal, query),
  };
}

export async function queryDeliveryActivity(
  journal: EventJournal,
  query: ReportQuery,
  shared?: CompletionFacts,
) {
  const roots = shared ?? (await readCompletionFacts(journal, query));
  const facts: DeliveryFacts = {
    resultTimes: new Map(),
    correctiveInstances: new Set(),
    correctiveActivations: new Set(),
    runs: [],
  };
  for await (const event of scanJournal(journal, query.signal)) acceptDeliveryFact(facts, event);
  return deliveryActivityFromFacts(roots, facts, query);
}

export function createDeliveryActivityReport(journal: EventJournal): ReportDefinition {
  return {
    id: DeliveryActivityReportId.Activity,
    title: 'Delivery activity',
    query: (query) => queryDeliveryActivity(journal, query),
  };
}

export function createRunRepositoryLookup(
  journal: EventJournal,
  resolveIdentity?: ResourceRepositoryIdentityResolver,
): RunRepositoryLookup {
  return async (query) => {
    const workByWorkflow = new Map<string, WorkItemId>();
    const resources = new Map<string, ResourceView | null>();
    const correlations = new Map<string, readonly ResourceCorrelationView[]>();
    for await (const event of scanJournal(journal, query.signal)) {
      const workflow = selectWorkflowOrchestrationEvent(event);
      if (workflow?.event.eventType === OrchestrationEventType.InstanceStarted)
        workByWorkflow.set(workflow.stream.id, workflow.event.payload.workItemId);
      const resource = selectResourceEvent(event);
      if (resource === null) continue;
      const id = resource.stream.id;
      resources.set(id, resourceProjection.project(resources.get(id) ?? null, event));
      correlations.set(
        id,
        resourceCorrelationProjection.project(correlations.get(id) ?? [], event),
      );
    }
    await yieldScan(query.signal);
    const identities = await repositoryIdentitiesByWork(
      resources,
      correlations,
      resolveIdentity,
      query.signal,
    );
    return (run) => {
      const work = workByWorkflow.get(run.workflowInstanceId);
      return work === undefined ? undefined : identities.get(work);
    };
  };
}
