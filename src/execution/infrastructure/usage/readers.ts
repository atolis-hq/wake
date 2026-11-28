import type { RunnerUsageReader } from '../../contracts/runner-usage.js';
import { AntigravityConnectionId } from '../connections/antigravity.js';
import { createClaudeUsageReader } from './claude.js';
import { createCodexUsageReader } from './codex.js';
import { Reason, type UsageReaderOptions } from './common.js';
import { createCopilotUsageReader } from './copilot.js';
import { createCursorUsageReader } from './cursor.js';
import { unavailable } from './gateway.js';

export { parseClaudeUsage } from './claude.js';

export { parseCodexUsage } from './codex.js';

export { parseCopilotUsage } from './copilot.js';

export { parseCursorUsage } from './cursor.js';

function createAntigravityUsageReader(): RunnerUsageReader {
  // No usage endpoint is known; "not available" is reported, never a zero.
  return {
    connectionId: AntigravityConnectionId,
    read: () => Promise.resolve(unavailable(Reason.Unsupported)),
  };
}

/**
 * Every reader except Antigravity is unverified against a live login: the credential layouts
 * and response shapes come from fixtures and prior art. Each fails closed to "unavailable".
 */
export function createRunnerUsageReaders(
  options: UsageReaderOptions,
): readonly RunnerUsageReader[] {
  return [
    createClaudeUsageReader(options),
    createCodexUsageReader(options),
    createCursorUsageReader(options),
    createCopilotUsageReader(options),
    createAntigravityUsageReader(),
  ];
}
