import type { AgentRunnerResult, RunnerRequest } from '../../contracts/runner.js';
import { ProviderQuotaExceededFailureKind } from '../../contracts/runner.js';
import { asRecord, numeric, parseJson } from './runner-json.js';
import { usageSinceBaseline } from './usage-baseline.js';

export const AntigravityResultFailureKind = 'antigravity-result-failure';

export const AntigravityNoFinalResultFailureKind = 'antigravity-no-final-result';

// Matched only against the CLI's own result.error (e.g. "Individual quota
// reached. ... Resets in 161h49m55s."), never the agent's response text.
const antigravityQuotaPattern =
  /quota|usage limit|rate limit|resource.?exhausted|too many requests|credit balance|spend limit|\b429\b/i;

function finalResult(stdout: string): Record<string, unknown> | undefined {
  const single = asRecord(parseJson(stdout));
  if (single?.status !== undefined) return single;
  return stdout
    .split(/\r?\n/)
    .map((line) => asRecord(parseJson(line)))
    .filter((event) => event?.event === 'result')
    .map((event) => asRecord(event?.result))
    .at(-1);
}

export function antigravityFailure(stdout: string, request?: RunnerRequest) {
  const result = finalResult(stdout);
  if (result === undefined) return undefined;
  const denied =
    (Array.isArray(result.denied_actions) && result.denied_actions.length > 0) ||
    hasPermissionDenial(stdout);
  const changedSession =
    request?.resumeSessionId !== undefined && result.conversation_id !== request.resumeSessionId;
  if (result.status === 'SUCCESS' && !denied && !changedSession) return undefined;
  if (changedSession)
    return failure(
      AntigravityResultFailureKind,
      'Antigravity did not resume the requested conversation',
    );
  if (denied)
    return failure(AntigravityResultFailureKind, 'Antigravity denied required tool permissions');
  return errorFailure(result.error);
}

function errorFailure(error: unknown) {
  if (typeof error !== 'string')
    return failure(AntigravityResultFailureKind, 'Antigravity returned an unsuccessful result');
  return failure(
    antigravityQuotaPattern.test(error)
      ? ProviderQuotaExceededFailureKind
      : AntigravityResultFailureKind,
    error,
  );
}

function failure(kind: string, message: string) {
  return { kind, message };
}

export function parseAntigravityOutput(
  stdout: string,
  request?: RunnerRequest,
): Partial<AgentRunnerResult> {
  const result = finalResult(stdout);
  if (
    result?.status !== 'SUCCESS' ||
    typeof result.response !== 'string' ||
    result.response.trim().length === 0
  )
    return {};
  const tokenUsage = antigravityUsage(result.usage, request?.usageBaseline);
  return {
    output: result.response,
    ...(typeof result.conversation_id === 'string' && result.conversation_id.length > 0
      ? { sessionId: result.conversation_id }
      : {}),
    ...(tokenUsage === undefined ? {} : { tokenUsage }),
  };
}

function antigravityUsage(value: unknown, baseline: RunnerRequest['usageBaseline']) {
  const usage = asRecord(value);
  const input = numeric(usage?.input_tokens);
  const output = numeric(usage?.output_tokens);
  const cacheRead = numeric(usage?.cache_read_tokens);
  // agy input excludes cache reads; thinking is already included in output.
  return usageSinceBaseline(
    input === undefined || output === undefined || cacheRead === undefined
      ? undefined
      : { input, output, cacheRead },
    baseline,
  );
}

function hasPermissionDenial(stdout: string): boolean {
  return stdout.split(/\r?\n/).some((line) => {
    const event = asRecord(parseJson(line));
    if (event?.event !== 'step_update') return false;
    const step = asRecord(event.step_update);
    if (step?.state !== 'ERROR') return false;
    const error = asRecord(asRecord(step.tool_info)?.error);
    return (
      error?.type === 'TOOL_ERROR' &&
      typeof error.message === 'string' &&
      error.message.startsWith('permission check failed for ')
    );
  });
}
