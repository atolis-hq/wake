import type { WorkflowDiagramResponse } from './workflow-diagram.js';

/** The orchestration `WorkflowRole` value; transported as an opaque string. */
export type WorkflowRoleResponse = string;

/** Summary row for the Workflows list: deliberately name and role only. */
export interface WorkflowSummaryResponse {
  readonly name: string;
  readonly role: WorkflowRoleResponse;
}

export interface WorkflowSummariesResponse {
  readonly workflows: readonly WorkflowSummaryResponse[];
}

export interface WorkflowRouteResponse {
  readonly outcome: string;
  readonly target: string;
  /** True when this route completes the workflow and closes the WorkItem. */
  readonly concludesWork: boolean;
}

export interface WorkflowStageDefinitionResponse {
  readonly id: string;
  readonly activity: string;
  readonly workspace?: string;
  readonly runnerPool?: string;
  readonly routes: readonly WorkflowRouteResponse[];
}

export interface WorkflowSelectorStartResponse {
  /** One-based position; the first matching selector wins. */
  readonly position: number;
  readonly match: Readonly<Record<string, readonly string[]>>;
  readonly matchMode: string;
  /** Positions of earlier selectors with an identical match, which always win. */
  readonly shadowedBy: readonly number[];
}

export interface WorkflowTriggerStartResponse {
  readonly id: string;
  readonly cron?: string;
  readonly events?: readonly string[];
  readonly capacityAvailable?: boolean;
  readonly contextScope?: string;
}

export interface WorkflowStartedByResponse {
  readonly selectors: readonly WorkflowSelectorStartResponse[];
  readonly triggers: readonly WorkflowTriggerStartResponse[];
  readonly isDefault: boolean;
  readonly parents: readonly string[];
  /** Orphan and role-mismatch diagnostics, the same ones `wake doctor` reports. */
  readonly flags: readonly string[];
}

export interface WorkflowRecentInstanceResponse {
  readonly workflowInstanceId: string;
  readonly workItemKey: string;
  readonly status: string;
}

export interface WorkflowDetailResponse {
  readonly name: string;
  readonly role: WorkflowRoleResponse;
  readonly definition: {
    readonly entry: string;
    readonly diagram: WorkflowDiagramResponse;
    readonly stages: readonly WorkflowStageDefinitionResponse[];
    /** Child workflows launched through watches or delegation. */
    readonly children: readonly string[];
    readonly warnings: readonly string[];
    readonly recentInstances: readonly WorkflowRecentInstanceResponse[];
  };
  readonly startedBy: WorkflowStartedByResponse;
}
