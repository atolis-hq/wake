import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { main } from '../../../src/main.js';
import { ProcessWorld } from '../support/process-world.js';

const worlds: ProcessWorld[] = [];

afterEach(async () => {
  await Promise.all(worlds.splice(0).map((world) => world.dispose()));
});

async function runDoctor(wakeRoot: string): Promise<{
  readonly failures: readonly string[];
  readonly notices: readonly string[];
}> {
  const output: string[] = [];
  await main(['doctor', '--wake-root', wakeRoot], {
    compose: async (root) => {
      const { createCompositionRoot, createSurfaceApplications } =
        await import('../../../src/bootstrap/index.js');
      return (await createSurfaceApplications(await createCompositionRoot(root))).cli;
    },
    output: { write: (value) => output.push(value) },
    signal: new AbortController().signal,
  });
  return JSON.parse(output.at(-1) ?? '{}') as {
    readonly failures: readonly string[];
    readonly notices: readonly string[];
  };
}

describe('E2E-OPS-002: doctor diagnostics — prompt templates and provider connectivity', () => {
  it.each(['pr.approve', 'pr.merge'])(
    'requires integrated routing only for scoped %s stages',
    async (activity) => {
      const world = await ProcessWorld.create();
      worlds.push(world);
      await world.tick();
      for (const scoped of [false, true]) {
        await writeFile(
          join(world.wakeRoot, 'config.workflows.yaml'),
          `default:
  stages:
    delivery:
      activity: ${activity}
      with: { target: primary${activity === 'pr.merge' ? ', method: squash, requireChecks: true' : ''}${scoped ? ', scope: { delivery: next }' : ''} }
      on:
        waiting: { then: await-human }
        done: { then: done, concludesWork: false }
        blocked: { then: await-human }
        failed: { then: await-human }
`,
        );
        const report = await runDoctor(world.wakeRoot);
        const errors = report.failures.filter((failure) => failure.includes('declared outcome'));
        expect(errors).toEqual(
          scoped
            ? ['Workflow "default" stage "delivery": declared outcome "integrated" has no route.']
            : [],
        );
      }
    },
  );

  it('fails when a configured workflow stage references a prompt template that cannot be loaded', async () => {
    const world = await ProcessWorld.create();
    worlds.push(world);
    await world.tick();
    await writeFile(
      join(world.wakeRoot, 'config.workflows.yaml'),
      `default:
  stages:
    implement:
      activity: agent
      with: { template: implement }
      execution: { workspace: none, runnerPool: standard }
      on:
        done: { then: done, concludesWork: false }
`,
    );

    const report = await runDoctor(world.wakeRoot);
    expect(report.failures).toEqual(
      expect.arrayContaining([
        'Workflow "default" stage "implement": declared outcome "blocked" has no route.',
        'Workflow "default" stage "implement": declared outcome "failed" has no route.',
      ]),
    );

    expect(report.failures).toEqual(
      expect.arrayContaining([expect.stringMatching(/prompt template "implement"/)]),
    );
  });

  it('reports orphan workflows as role notices without failing', async () => {
    const world = await ProcessWorld.create();
    worlds.push(world);
    await world.tick();
    const stage = `  stages:
    implement:
      activity: agent
      with: { template: implement }
      execution: { workspace: none, runnerPool: standard }
      on:
        done: { then: done, concludesWork: false }
`;
    await writeFile(
      join(world.wakeRoot, 'config.workflows.yaml'),
      `default:\n${stage}lonely:\n${stage}kid:\n  role: child\n${stage}`,
    );

    const report = await runDoctor(world.wakeRoot);

    expect(report.notices).toEqual(
      expect.arrayContaining([
        expect.stringContaining('workflow role: root workflow "lonely" is never selected'),
        expect.stringContaining('workflow role: child workflow "kid" is never launched'),
      ]),
    );
    expect(report.failures).toEqual(
      expect.not.arrayContaining([expect.stringMatching(/workflow role/)]),
    );
  });

  it('does not fail on a referenced prompt template once it exists and validates', async () => {
    const world = await ProcessWorld.create();
    worlds.push(world);
    await world.tick();
    await writeFile(
      join(world.wakeRoot, 'config.workflows.yaml'),
      `default:
  stages:
    implement:
      activity: agent
      with: { template: implement }
      execution: { workspace: none, runnerPool: standard }
      on:
        done: { then: done, concludesWork: false }
`,
    );
    await mkdir(join(world.wakeRoot, 'prompts'), { recursive: true });
    await writeFile(
      join(world.wakeRoot, 'prompts', 'implement.md'),
      '---\nmaxTurns: 1\n---\nImplement {{objective}}\n',
    );

    const report = await runDoctor(world.wakeRoot);

    expect(report.failures).toEqual(
      expect.not.arrayContaining([expect.stringMatching(/prompt template/)]),
    );
  });

  it('fails when a configured provider is not reachable', async () => {
    const world = await ProcessWorld.create();
    worlds.push(world);
    await world.tick();
    await writeFile(
      join(world.wakeRoot, 'config.yaml'),
      `schemaVersion: 1
execution:
  agentRunners:
    fake: { kind: fake }
  runnerPools: { standard: [fake] }
  defaultRunnerPool: standard
controlPlane: {}
integrations:
  fake:
    provider: fake
    enabled: true
    evidenceFile: provider/evidence.json
    effectsFile: provider/effects.json
    connectivityError: simulated network outage
surfaces:
  api: { enabled: false }
  web: { enabled: false }
`,
    );

    const report = await runDoctor(world.wakeRoot);

    expect(report.failures).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/provider "fake" is not reachable: simulated network outage/),
      ]),
    );
  });

  it('fails when a retained update maintenance lease is pausing every resident loop', async () => {
    const world = await ProcessWorld.create();
    worlds.push(world);
    await world.tick();
    await mkdir(join(world.wakeRoot, '.wake'), { recursive: true });
    await writeFile(
      join(world.wakeRoot, '.wake', 'update-maintenance.json'),
      JSON.stringify({
        attemptId: 'attempt-1',
        tag: 'v2',
        phase: 'failed',
        startedAt: '2026-08-20T22:34:48.328Z',
        failure: 'active Runs remain after maintenance cancellation: run-1',
      }),
    );

    const report = await runDoctor(world.wakeRoot);

    expect(report.failures).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /update maintenance lease is held in phase "failed".*active Runs remain after maintenance cancellation/,
        ),
      ]),
    );
  });

  it('reports a provider that fails to construct as a failure instead of crashing doctor', async () => {
    const world = await ProcessWorld.create();
    worlds.push(world);
    await world.tick();
    await writeFile(
      join(world.wakeRoot, 'config.yaml'),
      `schemaVersion: 1
execution:
  agentRunners:
    fake: { kind: fake }
  runnerPools: { standard: [fake] }
  defaultRunnerPool: standard
controlPlane: {}
integrations:
  fake:
    provider: fake
    enabled: true
    evidenceFile: provider/evidence.json
    effectsFile: provider/effects.json
    createError: simulated missing sandbox auth
surfaces:
  api: { enabled: false }
  web: { enabled: false }
`,
    );

    const report = await runDoctor(world.wakeRoot);

    expect(report.failures).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /provider "fake" failed to initialize: simulated missing sandbox auth/,
        ),
      ]),
    );
  });
});

describe('E2E-OPS-002: doctor diagnostics — sandbox absence and configuration drift', () => {
  it('reports Docker/sandbox absence as a notice, never a failure', async () => {
    const world = await ProcessWorld.create();
    worlds.push(world);
    await world.tick();
    // Name an image/container that cannot exist on any host, so this proves
    // the absence path deterministically instead of depending on whether the
    // machine running the suite happens to have a real wake-sandbox image.
    await writeFile(
      join(world.wakeRoot, 'config.yaml'),
      `${await readFile(join(world.wakeRoot, 'config.yaml'), 'utf8')}host:
  sandbox:
    image: wake-sandbox-doctor-test-fixture-does-not-exist
    containerName: wake-sandbox-doctor-test-fixture-does-not-exist
`,
    );

    const report = await runDoctor(world.wakeRoot);

    expect(report.notices).toEqual(
      expect.arrayContaining([expect.stringMatching(/Docker sandbox image/)]),
    );
    expect(report.failures).toEqual(expect.not.arrayContaining([expect.stringMatching(/Docker/)]));
  });

  it('surfaces on-disk configuration drift even against an already-composed root', async () => {
    const world = await ProcessWorld.create();
    worlds.push(world);
    await world.tick();
    const configPath = join(world.wakeRoot, 'config.yaml');
    const validConfig = await readFile(configPath, 'utf8');
    const { createCompositionRoot, createSurfaceApplications } =
      await import('../../../src/bootstrap/index.js');
    const root = await createCompositionRoot(world.wakeRoot);
    await writeFile(configPath, validConfig.replace('schemaVersion: 1', 'schemaVersion: 2'));

    const report = (await (await createSurfaceApplications(root)).cli.operational?.doctor([])) as {
      readonly failures: readonly string[];
    };

    expect(report.failures).toEqual(
      expect.arrayContaining([expect.stringMatching(/configuration validation failed/)]),
    );
  });
});

describe('E2E-OPS-002: doctor diagnostics — Codex tool lists', () => {
  it.each([
    {
      input: 'prompt: Inspect, allowedTools: [Read]',
      template: false,
      missing: false,
      warns: true,
    },
    { input: 'template: inspect', template: true, missing: false, warns: true },
    { input: 'template: inspect, allowedTools: []', template: true, missing: false, warns: false },
    { input: 'template: inspect', template: true, missing: true, warns: false },
  ])(
    'diagnoses effective tool lists: $input (missing: $missing)',
    async ({ input, template, missing, warns }) => {
      const world = await ProcessWorld.create();
      worlds.push(world);
      await world.tick();
      await writeFile(
        join(world.wakeRoot, 'config.yaml'),
        `schemaVersion: 1
execution:
  agentRunners:
    codex: { kind: codex-cli, command: codex }
  runnerPools: { standard: [codex] }
  defaultRunnerPool: standard
integrations: {}
surfaces:
  api: { enabled: false }
  web: { enabled: false }
`,
      );
      await writeFile(
        join(world.wakeRoot, 'config.workflows.yaml'),
        `default:
  stages:
    inspect:
      activity: agent
      intentionallyUnroutedOutcomes: [rejected, blocked, failed]
      with: { ${input} }
      execution: { workspace: none }
      on:
        done: { then: done, concludesWork: false }
`,
      );
      await mkdir(join(world.wakeRoot, '.wake', 'transcripts'), { recursive: true });
      await mkdir(join(world.wakeRoot, 'workspaces'), { recursive: true });
      if (template && !missing) {
        await mkdir(join(world.wakeRoot, 'prompts'), { recursive: true });
        await writeFile(
          join(world.wakeRoot, 'prompts', 'inspect.md'),
          '---\nallowedTools: [Read]\n---\nInspect\n',
        );
      }
      const report = await runDoctor(world.wakeRoot);
      if (missing) {
        expect(report.failures).toEqual([
          expect.stringContaining('prompt template "inspect" is not readable'),
        ]);
      } else {
        expect(report.failures).toEqual([]);
      }
      const toolNotices = report.notices.filter((notice) => notice.includes('allowedTools'));
      expect(toolNotices).toEqual(
        warns
          ? [
              'Workflow "default" stage "inspect": allowedTools is advisory and is not enforced by Codex runner "codex" (pool "standard").',
            ]
          : [],
      );
    },
  );
});
