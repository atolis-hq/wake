import type { RunnerUsageReader } from '../../contracts/runner-usage.js';
import { AntigravityConnectionId } from '../connections/antigravity.js';
import { CopilotConnectionId } from '../connections/copilot.js';
import { CursorConnectionId } from '../connections/cursor.js';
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

function createUnverifiedUsageReader(connectionId: string): RunnerUsageReader {
  // Credential layout and response shape are unprobed; send no token until they are.
  return { connectionId, read: () => Promise.resolve(unavailable(Reason.Unsupported)) };
}

export function createRunnerUsageReaders(
  options: UsageReaderOptions & { readonly includeUnverified?: boolean },
): readonly RunnerUsageReader[] {
  const verified = options.includeUnverified === true;
  return [
    createClaudeUsageReader(options),
    createCodexUsageReader(options),
    verified ? createCursorUsageReader(options) : createUnverifiedUsageReader(CursorConnectionId),
    verified ? createCopilotUsageReader(options) : createUnverifiedUsageReader(CopilotConnectionId),
    createAntigravityUsageReader(),
  ];
}
