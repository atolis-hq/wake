import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunnerUsageReader, RunnerUsageReading } from '../../contracts/runner-usage.js';
import { CopilotConnectionId } from '../connections/copilot.js';
import { Reason, anySet, available, resolveUsageHomes, type UsageReaderOptions } from './common.js';
import { asIsoTime, asRecord, asString, unavailable } from './gateway.js';

/** Unverified layout: the plaintext token map Copilot writes to its config. */
function copilotToken(value: unknown): string | undefined {
  const tokens = asRecord(asRecord(value)?.copilotTokens);
  return tokens
    ? Object.values(tokens).find((item): item is string => typeof item === 'string' && item !== '')
    : undefined;
}

export function createCopilotUsageReader(options: UsageReaderOptions): RunnerUsageReader {
  return {
    connectionId: CopilotConnectionId,
    async read(signal) {
      if (anySet(options.environment, ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN']))
        return unavailable(Reason.Unsupported);
      const path = join(resolveUsageHomes(options.environment).copilot, 'config.json');
      let token: string | undefined;
      try {
        // Copilot writes leading comments into this JSON file.
        const raw = (await readFile(path, 'utf8')).replace(/^\s*\/\/.*$/gm, '');
        token = copilotToken(JSON.parse(raw));
      } catch (error) {
        return unavailable(
          (error as NodeJS.ErrnoException).code === 'ENOENT'
            ? Reason.NotConnected
            : Reason.Unavailable,
        );
      }
      if (!token) return unavailable(Reason.NotConnected);
      const result = await options.gateway.request({
        credential: token,
        url: 'https://api.github.com/copilot_internal/user',
        headers: {
          authorization: `token ${token}`,
          accept: 'application/json',
          'editor-version': 'vscode/1.100.0',
          'editor-plugin-version': 'copilot-chat/0.30.0',
          'user-agent': 'GitHubCopilotChat/0.30.0',
          'x-github-api-version': '2025-04-01',
        },
        signal,
      });
      return result.ok ? parseCopilotUsage(result.body) : result.reading;
    },
  };
}

export function parseCopilotUsage(body: unknown): RunnerUsageReading {
  const root = asRecord(body);
  const plan = asString(root?.copilot_plan);
  const reset = asIsoTime(root?.quota_reset_date);
  if (!plan && !reset) return unavailable(Reason.Unavailable);
  return available({ plan, details: reset ? [{ label: 'Quota resets', value: reset }] : [] });
}
