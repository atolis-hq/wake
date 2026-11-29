import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../../src/bootstrap/config/load-config.js';

type TextFileReader = { readFile(path: string): Promise<string> };

const loadConfigWith = loadConfig as unknown as (
  wakeRoot: string,
  fileSystem: TextFileReader,
) => ReturnType<typeof loadConfig>;

const stage = `      stages:
        only:
          activity: agent
          with: { template: t }
          on:
            done: { then: done }`;

function config(extra: { readonly orchestration?: string; readonly controlPlane?: string }) {
  return [
    'schemaVersion: 1',
    'work: {}',
    'resources: {}',
    'execution:',
    '  agentRunners:',
    '    fake: { kind: fake }',
    '  runnerPools:',
    '    standard: [fake]',
    '  defaultRunnerPool: standard',
    'orchestration:',
    '  workflows:',
    '    main:',
    '      role: root',
    stage.replace(/done: \{ then: done \}/, 'done: { then: done, concludesWork: false }'),
    '    kid:',
    '      role: child',
    stage,
    extra.orchestration ?? '',
    `controlPlane: ${extra.controlPlane ?? '{}'}`,
    'integrations: {}',
    'surfaces: {}',
  ].join('\n');
}

const load = (yaml: string) =>
  loadConfigWith('/wake', {
    async readFile(path) {
      if (path.endsWith('config.yaml')) return yaml;
      throw Object.assign(new Error(`Missing ${path}`), { code: 'ENOENT' });
    },
  });

describe('workflow role validation at config load', () => {
  it('accepts a root default and a child launched only by other workflows', async () => {
    await expect(load(config({ orchestration: '  default: main' }))).resolves.toMatchObject({
      orchestration: { workflows: { kid: { role: 'child' } } },
    });
  });

  it('rejects a selector that starts a child, naming the workflow role path', async () => {
    await expect(
      load(
        config({
          orchestration: [
            '  default: main',
            '  workflowSelectors:',
            '    - { match: { tags: [x] }, workflow: kid }',
          ].join('\n'),
        }),
      ),
    ).rejects.toThrow(/orchestration\.workflows\.kid\.role[\s\S]*workflowSelectors\[0\]/);
  });

  it('rejects a trigger that starts a child', async () => {
    await expect(
      load(
        config({
          orchestration: '  default: main',
          controlPlane: '{ triggers: [{ id: t1, workflow: kid, on: { cron: "0 * * * *" } }] }',
        }),
      ),
    ).rejects.toThrow(/trigger "t1" starts child workflow "kid"/);
  });

  it('rejects a child as the default workflow', async () => {
    await expect(load(config({ orchestration: '  default: kid' }))).rejects.toThrow(
      /orchestration\.default names child workflow "kid"/,
    );
  });
});
