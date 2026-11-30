import type { ConnectionSetupService } from '../../../connections/index.js';
import type { RunnerUsageService, RunStatus } from '../../../execution/index.js';
import type { AnalyticsReport, ReportDescriptor, ReportWindowId } from '../../../kernel/index.js';
import type {
  WorkflowDashboardPanelResponse,
  WorkflowDashboardQuery,
  WorkflowDashboardResponse,
} from '../contracts/analytics-dashboard.js';
import type {
  ApiCommandResult,
  AuditEventResponse,
  BoardCardResponse,
  BoardResponse,
  CommandsResponse,
  ConfigurationResponse,
  ControlPlaneStatusResponse,
  ConversationMessageRequest,
  HealthResponse,
  MetricsResponse,
  OrphanedInstructionsResponse,
  ResourceItemResponse,
  ResourceResponse,
  ResponseMeta,
  RunnerResponse,
  RunResponse,
  RunTranscriptResponse,
  StatusResponse,
  TriggerResponse,
  WebhookSetupResponse,
  WorkDetailResponse,
  WorkflowDetailResponse,
  WorkflowDiagramsResponse,
  WorkflowInstanceResponse,
  WorkflowSummariesResponse,
  WorkItemResponse,
  WorkItemTranscriptResponse,
} from '../contracts/index.js';
import type { AnalyticsSummaryResponse } from '../contracts/observability.js';

export interface CollectionQuery {
  readonly cursor?: { readonly position: number };
  readonly limit: number;
  readonly search?: string;
  readonly state?: string;
  readonly workItemKey?: string;
}

export interface ApiCollectionPage<T> {
  readonly items: readonly T[];
  readonly meta: ResponseMeta;
  readonly total?: number;
  readonly nextPosition?: number;
  readonly continuationPosition?: number;
}

export type ApiResourceResult<T> = ResourceResponse<T>;

export interface ApiCommandRequest {
  readonly idempotencyKey: string;
}

export interface ApiClearMaintenanceRequest extends ApiCommandRequest {
  readonly attemptId: string;
}

export type ApiRunResolutionRequest =
  | (ApiCommandRequest & { readonly status: typeof RunStatus.Succeeded; readonly outcome: unknown })
  | (ApiCommandRequest & { readonly status: typeof RunStatus.Failed; readonly reason: string });

export interface ApiSystemApplications {
  health(): Promise<ApiResourceResult<HealthResponse>>;
  configuration(): Promise<ApiResourceResult<ConfigurationResponse>>;
  commands(): Promise<ApiResourceResult<CommandsResponse>>;
  webhooks?(): Promise<ApiResourceResult<WebhookSetupResponse>>;
}

export interface ApiApplications {
  readonly connections?: Pick<
    ConnectionSetupService,
    'list' | 'check' | 'start' | 'get' | 'cancel' | 'submitInput'
  >;
  readonly runnerUsage?: RunnerUsageService;
  readonly now: () => string;
  readonly board?: {
    list(query: CollectionQuery): Promise<
      ApiCollectionPage<BoardCardResponse> & {
        readonly conditionCounts: BoardResponse['conditionCounts'];
      }
    >;
  };
  readonly status?: { get(): Promise<ApiResourceResult<StatusResponse>> };
  readonly controlPlane: {
    status(): Promise<ApiResourceResult<ControlPlaneStatusResponse>>;
    pauseDispatch?(command: ApiCommandRequest): Promise<ApiCommandResult>;
    resumeDispatch?(command: ApiCommandRequest): Promise<ApiCommandResult>;
    clearMaintenance?(command: ApiClearMaintenanceRequest): Promise<ApiCommandResult>;
  };
  readonly triggers?: {
    list(): Promise<
      ApiResourceResult<readonly TriggerResponse[]> & {
        readonly orphanedInstructions?: readonly OrphanedInstructionsResponse[];
      }
    >;
    detail(id: string): Promise<ApiResourceResult<TriggerResponse> | undefined>;
    saveInstructions?(
      id: string,
      command: ApiCommandRequest & {
        readonly content: string;
        readonly expectedRevisionId: string | null;
      },
    ): Promise<ApiCommandResult>;
    run?(id: string, command: ApiCommandRequest): Promise<ApiCommandResult>;
    pause(id: string, command: ApiCommandRequest): Promise<ApiCommandResult>;
    resume(id: string, command: ApiCommandRequest): Promise<ApiCommandResult>;
  };
  readonly work: {
    list(query: CollectionQuery): Promise<ApiCollectionPage<WorkItemResponse>>;
    detail(key: string): Promise<ApiResourceResult<WorkDetailResponse> | undefined>;
    transcript?(
      key: string,
      groupId: string,
    ): Promise<ApiResourceResult<WorkItemTranscriptResponse> | undefined>;
    artifact?(
      key: string,
      revisionId: string,
    ): Promise<
      | {
          readonly bytes: Uint8Array;
          readonly mediaType: string;
          readonly filename: string;
        }
      | undefined
    >;
    freeze?(key: string, command: ApiCommandRequest): Promise<ApiCommandResult>;
    unfreeze?(key: string, command: ApiCommandRequest): Promise<ApiCommandResult>;
    delete?(key: string, command: ApiCommandRequest): Promise<ApiCommandResult>;
    retry?(key: string, command: ApiCommandRequest): Promise<ApiCommandResult>;
    extend?(key: string, command: ApiCommandRequest): Promise<ApiCommandResult>;
    message?(key: string, command: ConversationMessageRequest): Promise<ApiCommandResult>;
  };
  readonly resources: {
    list(query: CollectionQuery): Promise<ApiCollectionPage<ResourceItemResponse>>;
  };
  readonly orchestration: {
    list(query: CollectionQuery): Promise<ApiCollectionPage<WorkflowInstanceResponse>>;
  };
  readonly workflows?: {
    list(): Promise<ApiResourceResult<WorkflowSummariesResponse>>;
    get(name: string): Promise<ApiResourceResult<WorkflowDetailResponse> | undefined>;
  };
  readonly workflowDiagrams?: {
    get(workItemKey?: string): Promise<ApiResourceResult<WorkflowDiagramsResponse>>;
  };
  readonly execution: {
    list(query: CollectionQuery): Promise<ApiCollectionPage<RunResponse>>;
    get?(runId: string): Promise<ApiResourceResult<RunResponse> | undefined>;
    transcript?(runId: string): Promise<ApiResourceResult<RunTranscriptResponse> | undefined>;
    runners?(query: CollectionQuery): Promise<ApiCollectionPage<RunnerResponse>>;
    pauseRunner?(runnerId: string, command: ApiCommandRequest): Promise<ApiCommandResult>;
    unpauseRunner?(runnerId: string, command: ApiCommandRequest): Promise<ApiCommandResult>;
    resolveAmbiguousRun?(
      runId: string,
      command: ApiRunResolutionRequest,
    ): Promise<ApiCommandResult>;
  };
  readonly events: {
    list(query: CollectionQuery): Promise<ApiCollectionPage<AuditEventResponse>>;
  };
  readonly observability: {
    readonly dashboards?: {
      ready(): Promise<boolean>;
      workflows(
        query: WorkflowDashboardQuery,
      ): Promise<ApiResourceResult<WorkflowDashboardResponse | WorkflowDashboardPanelResponse>>;
    };
    readonly reports?: {
      ready?(id?: string): Promise<boolean>;
      catalogue(): readonly ReportDescriptor[];
      report(
        id: string,
        window: ReportWindowId,
        signal?: AbortSignal,
      ): Promise<ApiResourceResult<AnalyticsReport>>;
      summary(
        window: ReportWindowId,
        signal?: AbortSignal,
      ): Promise<ApiResourceResult<AnalyticsSummaryResponse>>;
    };
    metrics(query?: { readonly days: number }): Promise<ApiResourceResult<MetricsResponse>>;
  };
  readonly system: ApiSystemApplications;
}
