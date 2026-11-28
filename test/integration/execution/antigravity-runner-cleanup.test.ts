import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAntigravityRunner, type RunnerRequest } from '../../../src/execution/index.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});
const mcpServers = [{ name: 'wake', command: 'node', args: ['server.js'], env: { PROBE: 'yes' } }];

async function setup(behaviour: string) {
  const root = await mkdtemp(join(tmpdir(), 'wake-agy-cleanup-'));
  roots.push(root);
  const command = join(root, 'agy');
  await writeFile(
    command,
    `#!/usr/bin/env node
const fs = require('node:fs');
fs.copyFileSync('.agents/mcp_config.json', 'observed.json');
${behaviour}
`,
    { mode: 0o700 },
  );
  const request: RunnerRequest = {
    runId: 'run-1',
    prompt: 'OK',
    allowedTools: [],
    workspacePath: root,
    mcpServers,
  };
  return { root, command, request };
}

const success =
  'console.log(JSON.stringify({event:"result",result:{status:"SUCCESS",response:"OK"}}));';
const hanging = 'setInterval(() => {}, 1000);';
const timeouts = { hardMs: 300, cancellationGraceMs: 10 };

async function expectClean(root: string) {
  expect(await readdir(join(root, '.agents'))).toEqual([]);
}

describe('Antigravity fixed-path MCP lifecycle', () => {
  it.each([success, 'process.exit(2);', 'console.log("malformed");'])(
    'injects and removes config after settlement: %s',
    async (behaviour) => {
      const { root, command, request } = await setup(behaviour);
      const execution = await createAntigravityRunner({ command }).start(
        request,
        new AbortController().signal,
      );
      await execution.result;
      expect(JSON.parse(await readFile(join(root, 'observed.json'), 'utf8'))).toEqual({
        mcpServers: { wake: { command: 'node', args: ['server.js'], env: { PROBE: 'yes' } } },
      });
      await expectClean(root);
    },
  );

  it('cleans up after timeout', async () => {
    const { root, command, request } = await setup(hanging);
    const execution = await createAntigravityRunner({ command, runnerTimeouts: timeouts }).start(
      request,
      new AbortController().signal,
    );
    expect(await execution.result).toMatchObject({
      transport: 'failed',
      failure: { kind: 'timeout' },
    });
    await expectClean(root);
  });

  it.each(['abort', 'cancel'])('cleans up after %s', async (method) => {
    const { root, command, request } = await setup(hanging);
    const controller = new AbortController();
    const execution = await createAntigravityRunner({ command, runnerTimeouts: timeouts }).start(
      request,
      controller.signal,
    );
    if (method === 'abort') controller.abort();
    else await execution.cancel('test');
    expect((await execution.result).transport).toBe('failed');
    await expectClean(root);
  });

  it('cleans up when the executable does not exist', async () => {
    const { root, request } = await setup(success);
    const execution = await createAntigravityRunner({ command: join(root, 'missing') }).start(
      request,
      new AbortController().signal,
    );
    expect(await execution.result).toMatchObject({ transport: 'failed' });
    await expectClean(root);
  });

  it('preserves an existing MCP config and releases its lock on prepare failure', async () => {
    const { root, command, request } = await setup(success);
    await mkdir(join(root, '.agents'));
    const path = join(root, '.agents/mcp_config.json');
    await writeFile(path, 'original');
    await expect(
      createAntigravityRunner({ command }).start(request, new AbortController().signal),
    ).rejects.toThrow();
    expect(await readFile(path, 'utf8')).toBe('original');
    expect(await readdir(join(root, '.agents'))).toEqual(['mcp_config.json']);
  });

  it('rejects overlapping workspace runs, including ones without MCP', async () => {
    const { root, command, request } = await setup(hanging);
    const runner = createAntigravityRunner({ command, runnerTimeouts: timeouts });
    const execution = await runner.start(request, new AbortController().signal);
    await expect(
      runner.start({ ...request, mcpServers: [] }, new AbortController().signal),
    ).rejects.toThrow();
    expect(await readFile(join(root, '.agents/mcp_config.json'), 'utf8')).toContain('wake');
    await execution.cancel('test');
    expect((await execution.result).transport).toBe('failed');
    await expectClean(root);
  });

  it('isolates concurrent runs in different workspaces', async () => {
    const first = await setup(success);
    const second = await setup(success);
    const executions = await Promise.all(
      [first, second].map(({ command, request }) =>
        createAntigravityRunner({ command }).start(request, new AbortController().signal),
      ),
    );
    expect((await executions[0]?.result)?.failure).toBeUndefined();
    expect(
      (await Promise.all(executions.map((execution) => execution.result))).every(
        (result) => result.transport === 'succeeded',
      ),
    ).toBe(true);
    await expectClean(first.root);
    await expectClean(second.root);
  });

  it.each([
    [success, 'succeeded'],
    ['process.exit(2);', 'failed'],
    ['console.log("malformed");', 'failed'],
    [hanging, 'failed'],
  ])('isolates and removes workspace-less MCP cwd: %s', async (behaviour, transport) => {
    const { root, command, request } = await setup(success);
    const observation = join(root, 'observation.json');
    await writeFile(
      command,
      `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(observation)}, JSON.stringify({
  cwd: process.cwd(),
  config: JSON.parse(fs.readFileSync('.agents/mcp_config.json', 'utf8')),
}));
${behaviour}
`,
      { mode: 0o700 },
    );
    const { workspacePath: _workspacePath, ...workspaceLess } = request;
    const execution = await createAntigravityRunner({ command, runnerTimeouts: timeouts }).start(
      workspaceLess,
      new AbortController().signal,
    );
    expect((await execution.result).transport).toBe(transport);
    const observed = JSON.parse(await readFile(observation, 'utf8'));
    expect(observed.cwd).toMatch(/wake-agy-[^/]+$/);
    expect(observed.cwd).not.toBe(root);
    expect(observed.config).toEqual({
      mcpServers: { wake: { command: 'node', args: ['server.js'], env: { PROBE: 'yes' } } },
    });
    await expect(readdir(observed.cwd)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
