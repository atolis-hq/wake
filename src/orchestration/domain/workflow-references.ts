import { defineClosedVocabulary, type ValueOf } from '../../kernel/index.js';
import type { WorkflowDefinitionConfig, WorkflowSelectorConfig } from '../contracts/config.js';
import { WorkflowRole } from '../contracts/vocabulary.js';

export const WorkflowReferenceSeverity = defineClosedVocabulary({
  Error: 'error',
  Warning: 'warning',
} as const);

export type WorkflowReferenceSeverity = ValueOf<typeof WorkflowReferenceSeverity>;

export interface WorkflowReferenceDiagnostic {
  readonly severity: WorkflowReferenceSeverity;
  readonly workflow: string;
  readonly message: string;
}

export interface WorkflowSelectorStart {
  /** Zero-based position in `orchestration.workflowSelectors`; first match wins. */
  readonly index: number;
  readonly selector: WorkflowSelectorConfig;
  /** Earlier selectors with an identical match, which always win over this one. */
  readonly shadowedBy: readonly number[];
}

export interface WorkflowStartedBy {
  readonly selectors: readonly WorkflowSelectorStart[];
  readonly triggers: readonly string[];
  readonly isDefault: boolean;
  /** Workflows that launch this one through `watches` or delegation. */
  readonly parents: readonly string[];
}

export interface WorkflowReferenceAnalysis {
  readonly startedBy: Readonly<Record<string, WorkflowStartedBy>>;
  readonly diagnostics: readonly WorkflowReferenceDiagnostic[];
}

export interface WorkflowReferenceInput {
  readonly workflows: Readonly<Record<string, WorkflowDefinitionConfig>>;
  readonly selectors: readonly WorkflowSelectorConfig[];
  readonly triggers: readonly { readonly id: string; readonly workflow: string }[];
  readonly defaultWorkflow: string;
}

const sameMatch = (left: WorkflowSelectorConfig, right: WorkflowSelectorConfig) =>
  left.matchMode === right.matchMode && JSON.stringify(left.match) === JSON.stringify(right.match);

const diagnostic = (
  severity: WorkflowReferenceSeverity,
  workflow: string,
  message: string,
): WorkflowReferenceDiagnostic => ({ severity, workflow, message });

function parentsByWorkflow(
  workflows: Readonly<Record<string, WorkflowDefinitionConfig>>,
): Map<string, Set<string>> {
  const parents = new Map<string, Set<string>>(
    Object.keys(workflows).map((name) => [name, new Set()]),
  );
  for (const [name, definition] of Object.entries(workflows)) {
    for (const watch of definition.watches ?? []) parents.get(watch.workflow)?.add(name);
    for (const child of definition.delegation?.workflows ?? []) parents.get(child)?.add(name);
  }
  return parents;
}

function startsFor(
  name: string,
  input: WorkflowReferenceInput,
  parents: ReadonlySet<string>,
): WorkflowStartedBy {
  return {
    selectors: input.selectors.flatMap((selector, index) =>
      selector.workflow === name
        ? [
            {
              index,
              selector,
              shadowedBy: input.selectors.flatMap((earlier, earlierIndex) =>
                earlierIndex < index && sameMatch(earlier, selector) ? [earlierIndex] : [],
              ),
            },
          ]
        : [],
    ),
    triggers: input.triggers.filter((trigger) => trigger.workflow === name).map(({ id }) => id),
    isDefault: input.defaultWorkflow === name,
    parents: [...parents],
  };
}

function childDiagnostics(name: string, started: WorkflowStartedBy) {
  return [
    ...started.selectors.map(({ index }) =>
      diagnostic(
        WorkflowReferenceSeverity.Error,
        name,
        `workflowSelectors[${index}] starts child workflow "${name}" directly; only a root workflow can be selected`,
      ),
    ),
    // Work no selector matches falls back to the default workflow, so it is a direct start too.
    ...(started.isDefault
      ? [
          diagnostic(
            WorkflowReferenceSeverity.Error,
            name,
            `orchestration.default names child workflow "${name}"; the default workflow starts work directly and must be a root workflow`,
          ),
        ]
      : []),
    ...started.triggers.map((id) =>
      diagnostic(
        WorkflowReferenceSeverity.Error,
        name,
        `trigger "${id}" starts child workflow "${name}" directly; only a root workflow can be triggered`,
      ),
    ),
    ...(started.parents.length === 0
      ? [
          diagnostic(
            WorkflowReferenceSeverity.Warning,
            name,
            `child workflow "${name}" is never launched by another workflow's watches or delegation (orphan)`,
          ),
        ]
      : []),
  ];
}

function rootDiagnostics(name: string, started: WorkflowStartedBy) {
  const startedDirectly =
    started.selectors.length > 0 || started.triggers.length > 0 || started.isDefault;
  return [
    ...started.parents.map((parent) =>
      diagnostic(
        WorkflowReferenceSeverity.Warning,
        name,
        `workflow "${name}" is launched by "${parent}" but is not marked role: child`,
      ),
    ),
    ...(!startedDirectly && started.parents.length === 0
      ? [
          diagnostic(
            WorkflowReferenceSeverity.Warning,
            name,
            `root workflow "${name}" is never selected, triggered, or launched by another workflow (orphan)`,
          ),
        ]
      : []),
  ];
}

/**
 * Cross-checks workflow roles against what starts and launches each workflow. It needs the whole
 * root configuration, so it cannot live in the per-workflow compiler.
 */
export function analyseWorkflowReferences(
  input: WorkflowReferenceInput,
): WorkflowReferenceAnalysis {
  const parents = parentsByWorkflow(input.workflows);
  const startedBy: Record<string, WorkflowStartedBy> = {};
  const diagnostics: WorkflowReferenceDiagnostic[] = [];
  for (const [name, definition] of Object.entries(input.workflows)) {
    const started = startsFor(name, input, parents.get(name) ?? new Set());
    startedBy[name] = started;
    diagnostics.push(
      ...((definition.role ?? WorkflowRole.Root) === WorkflowRole.Child
        ? childDiagnostics(name, started)
        : rootDiagnostics(name, started)),
    );
  }
  return { startedBy, diagnostics };
}
