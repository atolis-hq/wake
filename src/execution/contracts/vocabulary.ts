import { defineClosedVocabulary, type ValueOf } from '../../kernel/index.js';

export const RunStatus = defineClosedVocabulary({
  Starting: 'starting',
  Started: 'started',
  Succeeded: 'succeeded',
  Failed: 'failed',
  Cancelled: 'cancelled',
  Ambiguous: 'ambiguous',
} as const);

export type RunStatus = ValueOf<typeof RunStatus>;

export type FinishedRunStatus = Exclude<
  RunStatus,
  typeof RunStatus.Starting | typeof RunStatus.Started
>;

export function isActiveRunStatus(
  status: RunStatus,
): status is typeof RunStatus.Starting | typeof RunStatus.Started {
  return status === RunStatus.Starting || status === RunStatus.Started;
}

export const ExecutionFailureCode = defineClosedVocabulary({
  Unexpected: 'unexpected-execution-failure',
  Interrupted: 'interrupted-execution',
} as const);

export type ExecutionFailureCode = ValueOf<typeof ExecutionFailureCode>;

export const ExecutionCancellationReason = defineClosedVocabulary({
  Operator: 'operator',
  WorkCancelled: 'work-cancelled',
  WorkClosed: 'work-closed',
  WorkflowSuperseded: 'workflow-superseded',
  IdleTimeout: 'idle-timeout',
  Timeout: 'timeout',
  Shutdown: 'shutdown',
  Maintenance: 'maintenance',
} as const);

export type ExecutionCancellationReason = ValueOf<typeof ExecutionCancellationReason>;

export const ExternalExecutionState = defineClosedVocabulary({
  Running: 'running',
  Completed: 'completed',
  Absent: 'absent',
  Unknown: 'unknown',
} as const);

export type ExternalExecutionState = ValueOf<typeof ExternalExecutionState>;

export const WorkspaceMode = defineClosedVocabulary({
  None: 'none',
  ReadOnly: 'read-only',
  Branch: 'branch',
} as const);

export type WorkspaceMode = ValueOf<typeof WorkspaceMode>;

const transcriptChannelShape = { input: true, agent: true };
const transcriptChannels = Object.keys(transcriptChannelShape);

export const TranscriptChannel = {
  Input: transcriptChannels[0]!,
  Agent: transcriptChannels[1]!,
} as const;

export type TranscriptChannel = ValueOf<typeof TranscriptChannel>;

const transcriptGroupKindShape = { session: true, run: true };
const transcriptGroupKinds = Object.keys(transcriptGroupKindShape);

export const TranscriptGroupKind = {
  Session: transcriptGroupKinds[0]!,
  Run: transcriptGroupKinds[1]!,
} as const;

export type TranscriptGroupKind = ValueOf<typeof TranscriptGroupKind>;

export const RunnerKind = {
  ClaudeCli: 'claude-cli',
  CodexCli: 'codex-cli',
  CursorCli: 'cursor-cli',
  CopilotCli: 'copilot-cli',
  AntigravityCli: 'antigravity-cli',
  Command: 'command',
  Fake: 'fake',
} as const;

export type RunnerKind = ValueOf<typeof RunnerKind>;

export const RecoveryBlockReasonPrefix = 'execution-recovery-ambiguous:';

export function isRecoveryBlockReason(reason: string | undefined): boolean {
  return reason?.startsWith(RecoveryBlockReasonPrefix) === true;
}

// Journals written before the recovery prefix hold this reason permanently.
const legacyAmbiguityBlockReason = /^run-ambiguous-after-\d+-attempts$/;

export function isAmbiguityResolutionBlockReason(reason: string | undefined): boolean {
  return (
    isRecoveryBlockReason(reason) ||
    (reason !== undefined && legacyAmbiguityBlockReason.test(reason))
  );
}

export const RepositorySourceFailure = defineClosedVocabulary({
  FetchFailed: 'fetch-failed',
  RefUnavailable: 'ref-unavailable',
} as const);

export type RepositorySourceFailure = ValueOf<typeof RepositorySourceFailure>;
