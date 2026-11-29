import { ActivityOutcomeKind } from '../activities/index.js';
import {
  analyseWorkflowReferences,
  TransitionTargetKind,
  WorkflowRole,
  type CompiledWorkflow,
  type TransitionTarget,
  type WorkflowInstanceView,
} from '../orchestration/index.js';
import {
  toWorkItemKey,
  type ApiApplications,
  type WorkflowDetailResponse,
  type WorkflowStageDefinitionResponse,
  type WorkflowStartedByResponse,
} from '../surfaces/index.js';
import type { CompositionRoot } from './composition-root.js';
import { projectionMeta } from './surface-api-metadata.js';
import { presentWorkflowDiagram } from './surface-api-workflow-diagrams.js';

const RECENT_INSTANCE_LIMIT = 10;

export function createWorkflowCatalogueApplications(
  root: CompositionRoot,
  now: () => string,
): NonNullable<ApiApplications['workflows']> {
  const analyse = () =>
    analyseWorkflowReferences({
      workflows: root.config.orchestration.workflows,
      selectors: root.config.orchestration.workflowSelectors,
      triggers: root.config.controlPlane.triggers,
      defaultWorkflow: root.config.orchestration.default,
    });
  return {
    async list() {
      return {
        data: {
          workflows: Object.entries(root.config.orchestration.workflows).map(
            ([name, definition]) => ({ name, role: definition.role ?? WorkflowRole.Root }),
          ),
        },
        meta: await projectionMeta(root.journal, [], now()),
      };
    },
    async get(name) {
      const config = root.config.orchestration.workflows[name];
      const definition = root.orchestration
        .listCurrentDefinitions()
        .map((entry) => entry.definition)
        .find((candidate) => candidate.name === name);
      if (config === undefined || definition === undefined) return undefined;
      const references = analyse();
      const started = references.startedBy[name]!;
      const flags = references.diagnostics
        .filter((diagnostic) => diagnostic.workflow === name)
        .map((diagnostic) => diagnostic.message);
      const instances = (await root.projections.list<WorkflowInstanceView | null>('orchestration'))
        // Most recently updated first, by the journal position that last touched the instance.
        .flatMap((entry) => (entry.value === null ? [] : [entry]))
        .filter((entry) => entry.value?.workflowName === name)
        .sort((left, right) => right.lastGlobalPosition - left.lastGlobalPosition)
        .slice(0, RECENT_INSTANCE_LIMIT)
        .flatMap((entry) => (entry.value === null ? [] : [entry.value]));
      const data: WorkflowDetailResponse = {
        name,
        role: definition.role,
        definition: {
          entry: definition.entry,
          diagram: presentWorkflowDiagram(definition),
          stages: presentStages(definition),
          children: [
            ...new Set([
              ...definition.watches.map((watch) => watch.workflow as string),
              ...(definition.delegation?.workflows ?? []),
            ]),
          ],
          warnings: root.workflowDiagnostics
            .filter((diagnostic) => diagnostic.workflow === name)
            .map((diagnostic) => diagnostic.message),
          recentInstances: instances.map((instance) => ({
            workflowInstanceId: instance.workflowInstanceId,
            workItemKey: toWorkItemKey(instance.workItemId),
            status: instance.status,
          })),
        },
        startedBy: presentStartedBy(root, started, flags),
      };
      return { data, meta: await projectionMeta(root.journal, [], now()) };
    },
  };
}

function presentStartedBy(
  root: CompositionRoot,
  started: ReturnType<typeof analyseWorkflowReferences>['startedBy'][string],
  flags: readonly string[],
): WorkflowStartedByResponse {
  const triggers = root.config.controlPlane.triggers;
  return {
    selectors: started.selectors.map(({ index, selector, shadowedBy }) => ({
      position: index + 1,
      match: Object.fromEntries(
        Object.entries(selector.match).flatMap(([facet, values]) =>
          values === undefined ? [] : [[facet, values as readonly string[]]],
        ),
      ),
      matchMode: selector.matchMode,
      shadowedBy: shadowedBy.map((position) => position + 1),
    })),
    triggers: started.triggers.flatMap((id) => {
      const trigger = triggers.find((candidate) => candidate.id === id);
      return trigger === undefined
        ? []
        : [
            {
              id,
              ...(trigger.on.cron === undefined ? {} : { cron: trigger.on.cron }),
              ...(trigger.on.events === undefined ? {} : { events: trigger.on.events }),
              ...(trigger.when === undefined ? {} : { capacityAvailable: true }),
              ...(trigger.contextScope === undefined ? {} : { contextScope: trigger.contextScope }),
            },
          ];
    }),
    isDefault: started.isDefault,
    parents: started.parents,
    flags,
  };
}

const describeTarget = (target: TransitionTarget): string => {
  switch (target.kind) {
    case TransitionTargetKind.Stage:
      return target.stage;
    case TransitionTargetKind.Complete:
      return ActivityOutcomeKind.Done;
    case TransitionTargetKind.AwaitSignal:
      return `await ${target.signal}`;
    default:
      return 'wait';
  }
};

function presentStages(definition: CompiledWorkflow): WorkflowStageDefinitionResponse[] {
  return Object.entries(definition.stages).map(([id, stage]) => ({
    id,
    activity: stage.activity,
    ...(stage.execution?.workspace === undefined ? {} : { workspace: stage.execution.workspace }),
    ...(stage.execution?.runnerPool === undefined
      ? {}
      : { runnerPool: stage.execution.runnerPool }),
    routes: Object.entries(stage.on).map(([outcome, route]) => ({
      outcome,
      target: describeTarget(route.target),
      concludesWork:
        route.target.kind === TransitionTargetKind.Complete && route.target.concludesWork === true,
    })),
  }));
}
