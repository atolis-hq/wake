import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRunnerRegistry } from '../../../src/bootstrap/runner-registry.js';
import {
  createAntigravityRunner,
  executionConfigSchema,
  RunnerKind,
  type RunnerRequest,
} from '../../../src/execution/index.js';
import {
  antigravityFailure,
  parseAntigravityOutput,
} from '../../../src/execution/infrastructure/runners/antigravity-output.js';
import { antigravityCommandArgs } from '../../../src/execution/infrastructure/runners/antigravity.js';

const fixture = (name: string) =>
  readFileSync(new URL(`../../fixtures/antigravity/${name}`, import.meta.url), 'utf8');
const request: RunnerRequest = { runId: 'run-1', prompt: '- Reply OK', allowedTools: [] };
const fresh = { input: 9638, output: 1, cacheRead: 0 };

describe('Antigravity captured output', () => {
  it('parses JSON and NDJSON final results without counting thinking twice', () => {
    expect(parseAntigravityOutput(fixture('fresh.jsonl'))).toMatchObject({
      output: 'OK\n',
      sessionId: 'e7611ef7-a86f-46dc-a0c2-964e0b18792d',
      tokenUsage: fresh,
    });
    expect(parseAntigravityOutput(fixture('single.json'))).toMatchObject({
      output: 'OK\n',
      tokenUsage: { input: 10338, output: 23, cacheRead: 0 },
    });
  });

  it('subtracts cumulative resume counters with cache additional to input', () => {
    const result = parseAntigravityOutput(fixture('resume.jsonl'), {
      ...request,
      usageBaseline: fresh,
    });
    expect(result.tokenUsage).toEqual({ input: 2241, output: 2, cacheRead: 7596 });
    expect(parseAntigravityOutput(fixture('resume.jsonl')).tokenUsage).toEqual({
      input: 11879,
      output: 3,
      cacheRead: 7596,
    });
  });

  it.each([
    { input: -1, output: 0 },
    { input: NaN, output: 0 },
    { input: 999999, output: 0 },
    { input: 0, output: 0, cacheWrite: 1 },
  ])('omits unsafe baseline arithmetic: %j', (usageBaseline) => {
    expect(
      parseAntigravityOutput(fixture('resume.jsonl'), { ...request, usageBaseline }),
    ).not.toHaveProperty('tokenUsage');
  });

  it('rejects exit-zero denials and silent fresh-session fallback', () => {
    expect(antigravityFailure(fixture('denied.jsonl'))?.message).toContain('denied');
    expect(antigravityFailure(fixture('readonly-direct.jsonl'))?.message).toContain('denied');
    expect(
      antigravityFailure(fixture('bad-resume.jsonl'), {
        ...request,
        resumeSessionId: '00000000-0000-0000-0000-000000000000',
      })?.message,
    ).toContain('did not resume');
    expect(antigravityFailure(fixture('approved.jsonl'))).toBeUndefined();
  });

  it.each(['unauth.jsonl', 'invalid-model.jsonl'])(
    'keeps %s errors out of quota classification',
    (name) => {
      expect(antigravityFailure(fixture(name))).toMatchObject({
        kind: 'antigravity-result-failure',
      });
      expect(parseAntigravityOutput(fixture(name))).toEqual({});
    },
  );

  it('classifies an observed individual-quota error as provider-quota-exceeded', () => {
    expect(antigravityFailure(fixture('quota.jsonl'))).toEqual({
      kind: 'provider-quota-exceeded',
      message: expect.stringContaining('Individual quota reached'),
    });
  });

  it('requires a final result rather than partial events or prose', () => {
    expect(parseAntigravityOutput('{"event":"step_update"}\nplain text')).toEqual({});
    expect(parseAntigravityOutput('null\n[]\n{}')).toEqual({});
  });

  it('retains the observed MCP success and missing availability telemetry', () => {
    expect(parseAntigravityOutput(fixture('mcp.jsonl')).output).toContain('WAKE_MCP_PROBE_OK');
    expect(antigravityFailure(fixture('mcp-failed.jsonl'))).toBeUndefined();
  });

  it('protects dash-leading prompts and maps controls without plan-mode routing', () => {
    expect(
      antigravityCommandArgs(
        { ...request, resumeSessionId: 'session', workspaceMode: 'read-only' },
        ['--disable-slash-commands'],
        { model: 'model', effort: 'low' },
      ),
    ).toEqual([
      '--print=- Reply OK',
      '--output-format=stream-json',
      '--dangerously-skip-permissions',
      '--settings={"permissions":{"deny":["write_file(*)"]}}',
      '--model=model',
      '--effort=low',
      '--conversation=session',
      '--disable-slash-commands',
    ]);
  });
});

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function processFixture(stdout: string, exitCode = 0) {
  const directory = await mkdtemp(join(tmpdir(), 'wake-agy-test-'));
  directories.push(directory);
  const command = join(directory, 'agy');
  await writeFile(
    command,
    `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(stdout)});process.exitCode = ${exitCode};\n`,
    { mode: 0o700 },
  );
  return { directory, command };
}

describe('Antigravity process and production registry', () => {
  it('composes configured agy and preserves capabilities through decorators', async () => {
    const { directory, command } = await processFixture(fixture('fresh.jsonl'));
    const config = executionConfigSchema.parse({
      agentRunners: { agy: { kind: 'antigravity-cli', command, model: 'model' } },
      runnerPools: { standard: ['agy'] },
      defaultRunnerPool: 'standard',
    });
    const runner = createRunnerRegistry(
      {
        runnerPools: config.runnerPools,
        defaultRunnerPool: config.defaultRunnerPool,
        agentRunners: {
          agy: {
            kind: RunnerKind.AntigravityCli,
            command,
            model: 'model',
            args: [],
            runnerTimeouts: { hardMs: 1000, idleMs: 1000, cancellationGraceMs: 10 },
          },
        },
      },
      undefined,
      (inner) => ({
        start: inner.start,
      }),
    ).resolve('standard').runner;
    expect(runner.supportsSessionResume).toBe(true);
    expect(runner.supportsEphemeralMcp).toBe(true);
    const execution = await runner.start(
      { ...request, workspacePath: directory },
      new AbortController().signal,
    );
    expect((await execution.result).failure).toBeUndefined();
    expect(await execution.result).toMatchObject({
      runner: 'antigravity',
      transport: 'succeeded',
      output: 'OK\n',
      tokenUsage: fresh,
      model: 'model',
    });
  });

  it('runs without a workspace or MCP without preparing workspace files', async () => {
    const { command } = await processFixture(fixture('fresh.jsonl'));
    const execution = await createAntigravityRunner({ command }).start(
      request,
      new AbortController().signal,
    );
    expect(await execution.result).toMatchObject({ transport: 'succeeded', output: 'OK\n' });
  });

  it.each([
    '--output-format=json',
    '--resume=x',
    '--conversation=x',
    '-r',
    '--print=x',
    '-p',
    '--input-format',
  ])('rejects control overrides %s', (arg) => {
    expect(() =>
      executionConfigSchema.parse({
        agentRunners: {
          agy: { kind: 'antigravity-cli', command: 'agy', args: [arg] },
        },
        defaultRunnerPool: 'standard',
      }),
    ).toThrow();
  });

  it.each([
    ['denied.jsonl', 0, 'antigravity-result-failure'],
    ['unauth.jsonl', 1, 'antigravity-result-failure'],
    ['invalid-model.jsonl', 1, 'antigravity-result-failure'],
    ['missing', 0, 'antigravity-no-final-result'],
  ] as const)('settles %s as failed', async (name, code, kind) => {
    const { directory, command } = await processFixture(
      name === 'missing' ? '{}' : fixture(name),
      code,
    );
    const execution = await createAntigravityRunner({ command }).start(
      { ...request, workspacePath: directory },
      new AbortController().signal,
    );
    expect(await execution.result).toMatchObject({ transport: 'failed', failure: { kind } });
  });
});
