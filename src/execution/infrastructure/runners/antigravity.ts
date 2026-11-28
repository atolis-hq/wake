import type { Runner, RunnerRequest } from '../../contracts/runner.js';
import { WorkspaceMode } from '../../contracts/vocabulary.js';
import { cleanupAntigravity, prepareAntigravity } from './antigravity-mcp.js';
import {
  antigravityFailure,
  AntigravityNoFinalResultFailureKind,
  parseAntigravityOutput,
} from './antigravity-output.js';
import { cliRunner, type CliRunnerOptions, type RunnerDefaults } from './cli-runner.js';

export function createAntigravityRunner(options: CliRunnerOptions = {}): Runner {
  return cliRunner(
    'antigravity',
    options.command ?? 'agy',
    (request) => antigravityCommandArgs(request, options.args, options),
    {
      ...(options.runnerTimeouts === undefined ? {} : { runnerTimeouts: options.runnerTimeouts }),
      ...(options.model === undefined ? {} : { defaultModel: options.model }),
      prepare: prepareAntigravity,
      cwd: (request, context) => context.temporaryDirectory ?? request.workspacePath,
      cleanup: cleanupAntigravity,
      rejectSuccessfulExit: antigravityFailure,
      classifyFailure: ({ stdout }) => antigravityFailure(stdout),
      parseSuccessfulOutput: parseAntigravityOutput,
      unparsedSuccessFailure: {
        kind: AntigravityNoFinalResultFailureKind,
        message: 'Antigravity exited successfully without a usable final result',
      },
      supportsSessionResume: true,
      supportsEphemeralMcp: true,
    },
  );
}

export function antigravityCommandArgs(
  request: RunnerRequest,
  passthroughArgs: readonly string[] = [],
  defaults: RunnerDefaults = {},
): string[] {
  const model = request.model ?? defaults.model;
  const effort = request.effort ?? defaults.effort;
  return [
    `--print=${request.prompt}`,
    '--output-format=stream-json',
    '--dangerously-skip-permissions',
    ...(request.workspaceMode === WorkspaceMode.ReadOnly
      ? ['--settings={"permissions":{"deny":["write_file(*)"]}}']
      : []),
    ...(model === undefined ? [] : [`--model=${model}`]),
    ...(effort === undefined ? [] : [`--effort=${effort}`]),
    ...(request.resumeSessionId === undefined ? [] : [`--conversation=${request.resumeSessionId}`]),
    ...passthroughArgs,
  ];
}
