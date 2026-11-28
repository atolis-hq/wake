import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCompositionRoot } from '../../../src/bootstrap/composition-root.js';
import { connectionSetup, createConnectionSetup } from '../../../src/bootstrap/connection-setup.js';
import { initialiseWakeRoot } from '../../../src/bootstrap/initialise.js';
import { createSurfaceApplications } from '../../../src/bootstrap/surface-applications.js';
import { SetupPhase } from '../../../src/connections/index.js';
import { createSurfaceHttpServer } from '../../../src/surfaces/api/http-server.js';
import {
  createApiDispatcher,
  type ApiApplications,
} from '../../../src/surfaces/api/routes/index.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'wake-connections-test-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  await mkdir(bin);
  await symlink(resolve('test/fixtures/connections/gh.mjs'), join(bin, 'gh'));
  for (const name of ['codex', 'claude', 'copilot', 'cursor', 'agy'])
    await symlink(resolve(`test/fixtures/connections/${name}.mjs`), join(bin, name));
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: root,
    CODEX_HOME: join(root, 'codex'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    COPILOT_HOME: join(root, 'copilot'),
    XDG_CONFIG_HOME: join(root, 'xdg'),
    GH_CONFIG_DIR: join(root, 'gh'),
    GIT_CONFIG_GLOBAL: join(root, '.gitconfig'),
    PATH: `${bin}:${process.env.PATH}`,
  };
  delete environment.GH_TOKEN;
  delete environment.GITHUB_TOKEN;
  delete environment.OPENAI_API_KEY;
  delete environment.CODEX_API_KEY;
  delete environment.CODEX_ACCESS_TOKEN;
  for (const name of [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'COPILOT_GITHUB_TOKEN',
    'CURSOR_API_KEY',
  ])
    delete environment[name];
  const service = createConnectionSetup({ environment });
  const peer = createConnectionSetup({ environment });
  cleanups.push(
    () => service.close(),
    () => peer.close(),
  );
  const unused = async (): Promise<never> => {
    throw new Error('Unexpected fixture capability');
  };
  const dispatcher = createApiDispatcher({
    now: () => new Date().toISOString(),
    connections: service,
    controlPlane: { status: unused },
    work: { list: unused, detail: unused },
    resources: { list: unused },
    orchestration: { list: unused },
    execution: { list: unused },
    events: { list: unused },
    observability: { metrics: unused },
    system: { health: unused, configuration: unused, commands: unused },
  } satisfies ApiApplications);
  const server = createSurfaceHttpServer({
    dispatcher,
    credentials: {
      accessKey: 'operator-key',
      sessionPassword: Buffer.alloc(32, 1).toString('base64url'),
      createdAt: '2026-11-28T16:00:00Z',
    },
  });
  cleanups.push(() => server.close());
  const login = await server.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { accessKey: 'operator-key' },
  });
  const cookie = String(login.headers['set-cookie']).split(';')[0]!;
  const connectionId = service.list()[0]!.id;
  const command = (name: string, id = connectionId, extra: Record<string, unknown> = {}) =>
    server.inject({
      method: 'POST',
      url: `/api/v1/connections/${id}/commands/${name}`,
      headers: { cookie },
      payload: { idempotencyKey: `${name}-${id}`, ...extra },
    });
  return { root, service, peer, server, cookie, connectionId, command, environment };
}

describe('composed connection API with real fake CLI processes', () => {
  it('runs a second CLI through the same API with independent credential leases and restart persistence', async () => {
    const { service, peer, command, environment } = await fixture();
    const runnerId = service.list().find((item) => item.label === 'Codex CLI')!.id;
    expect((await command('check', runnerId)).json().data.status).toBe('unauthenticated');
    const runner = (await command('connect', runnerId)).json().data;
    const repository = (await command('connect')).json().data;
    await vi.waitFor(() =>
      expect(service.get(runner.id)?.challenge).toMatchObject({
        kind: 'device-code',
        code: 'ABCD-12345',
        url: 'https://auth.openai.com/codex/device',
      }),
    );
    await vi.waitFor(() => expect(service.get(repository.id)?.challenge).toBeDefined());
    await expect(peer.start(runnerId, 'peer-runner')).rejects.toThrow('credential store');
    await service.cancel(repository.id);
    expect(service.get(runner.id)?.phase).toBe(SetupPhase.AwaitingApproval);
    await writeFile(join(environment.CODEX_HOME!, 'approve'), 'approved');
    await vi.waitFor(() => expect(service.get(runner.id)?.phase).toBe(SetupPhase.Succeeded));
    expect(service.get(runner.id)?.challenge).toBeUndefined();
    expect(await peer.check(runnerId)).toMatchObject({ status: 'authenticated' });
    expect(peer.list().find((item) => item.id === runnerId)?.session).toBeUndefined();
  });
  it('relays a pasted authorization code once and never exposes it', async () => {
    const { service, peer, command, environment } = await fixture();
    const id = (label: string) => service.list().find((item) => item.label === label)!.id;
    const claude = id('Claude Code');
    expect((await command('check', claude)).json().data.status).toBe('unauthenticated');
    await mkdir(environment.CLAUDE_CONFIG_DIR!, { recursive: true });
    await writeFile(join(environment.CLAUDE_CONFIG_DIR!, 'expected-code'), 'right-code#state');
    const session: string = (await command('connect', claude)).json().data.id;
    await vi.waitFor(() =>
      expect(service.get(session)?.challenge).toMatchObject({
        kind: 'code-input',
        url: 'https://claude.ai/oauth/authorize?fixture-opaque-token',
      }),
    );
    expect(
      (await command('input', `sessions/${session}`, { value: 'x'.repeat(2000) })).statusCode,
    ).toBe(409);
    expect((await command('input', `sessions/${session}`, {})).statusCode).toBe(422);
    const submitted = await command('input', `sessions/${session}`, { value: 'right-code#state' });
    expect(submitted.statusCode).toBe(200);
    expect(JSON.stringify(submitted.json())).not.toContain('right-code');
    await vi.waitFor(() => expect(service.get(session)?.phase).toBe(SetupPhase.Succeeded));
    expect(JSON.stringify(service.get(session))).not.toContain('right-code');
    expect((await command('input', `sessions/${session}`, { value: 'again' })).statusCode).toBe(
      409,
    );
    expect(await peer.check(claude)).toMatchObject({ status: 'authenticated' });
  });

  it('rejects a wrong code without leaking it and lets a later setup succeed', async () => {
    const { service, command, environment } = await fixture();
    const agy = service.list().find((item) => item.label === 'Antigravity CLI')!.id;
    expect((await command('check', agy)).json().data.status).toBe('unauthenticated');
    const store = join(environment.HOME!, '.gemini', 'antigravity-cli');
    await mkdir(store, { recursive: true });
    await writeFile(join(store, 'expected-code'), '4/right');
    const first: string = (await command('connect', agy)).json().data.id;
    await vi.waitFor(() => expect(service.get(first)?.challenge?.kind).toBe('code-input'));
    await command('input', `sessions/${first}`, { value: '4/wrong-secret' });
    await vi.waitFor(() => expect(service.get(first)?.phase).toBe(SetupPhase.Failed));
    expect(JSON.stringify(service.get(first))).not.toContain('wrong-secret');
    const second: string = (await command('connect', agy, { idempotencyKey: 'retry' })).json().data
      .id;
    await vi.waitFor(() => expect(service.get(second)?.challenge?.kind).toBe('code-input'));
    await command('input', `sessions/${second}`, { value: '4/right' });
    await vi.waitFor(() => expect(service.get(second)?.phase).toBe(SetupPhase.Succeeded));
  });

  it('runs Copilot device and Cursor browser-link flows with separate credential stores', async () => {
    const { service, command, environment } = await fixture();
    const id = (label: string) => service.list().find((item) => item.label === label)!.id;
    const copilot = id('GitHub Copilot CLI');
    const cursor = id('Cursor CLI');
    expect((await command('check', copilot)).json().data.status).toBe('unauthenticated');
    expect((await command('check', cursor)).json().data.status).toBe('unauthenticated');
    const one: string = (await command('connect', copilot)).json().data.id;
    const two: string = (await command('connect', cursor)).json().data.id;
    await vi.waitFor(() => {
      expect(service.get(one)?.challenge).toMatchObject({
        kind: 'device-code',
        code: 'ABCD-1234',
        url: 'https://github.com/login/device',
      });
      expect(service.get(two)?.challenge).toMatchObject({ kind: 'browser-link' });
    });
    await writeFile(join(environment.COPILOT_HOME!, 'approve'), 'approved');
    await writeFile(join(environment.XDG_CONFIG_HOME!, 'cursor', 'approve'), 'approved');
    await vi.waitFor(() => {
      expect(service.get(one)?.phase).toBe(SetupPhase.Succeeded);
      expect(service.get(two)?.phase).toBe(SetupPhase.Succeeded);
    });
    expect((await command('check', copilot)).json().data).toMatchObject({
      status: 'authenticated',
      account: 'copilot-fixture',
    });
  });

  it('requires operator authentication and rejects cross-origin setup', async () => {
    const { server, cookie, connectionId } = await fixture();
    expect((await server.inject('/api/v1/connections')).statusCode).toBe(401);
    const response = await server.inject({
      method: 'POST',
      url: `/api/v1/connections/${connectionId}/commands/connect`,
      headers: { cookie, origin: 'https://untrusted.example' },
      payload: { idempotencyKey: 'request' },
    });
    expect(response.statusCode).toBe(403);
    const sameOrigin = await server.inject({
      method: 'POST',
      url: `/api/v1/connections/${connectionId}/commands/check`,
      headers: { cookie, origin: 'http://localhost' },
      payload: { idempotencyKey: 'check' },
    });
    expect(sameOrigin.statusCode).toBe(200);
  });

  it('runs setup through production composition, serializes stores, configures git and survives a new service', async () => {
    const { root, service, peer, cookie, server, command, connectionId, environment } =
      await fixture();
    expect((await command('check')).json().data.status).toBe('unauthenticated');
    const started = await command('connect');
    expect(started.statusCode).toBe(202);
    const id: string = started.json().data.id;
    await vi.waitFor(() =>
      expect(service.get(id)?.challenge).toMatchObject({ kind: 'device-code', code: 'ABCD-1234' }),
    );
    const reattached = await server.inject({ url: '/api/v1/connections', headers: { cookie } });
    expect(reattached.headers['cache-control']).toBe('no-store');
    expect(reattached.json().data[0].session.id).toBe(id);
    await expect(peer.start(connectionId, 'peer')).rejects.toThrow('credential store');
    await writeFile(join(environment.GH_CONFIG_DIR!, 'approve'), 'approved');
    await vi.waitFor(() => expect(service.get(id)?.phase).toBe(SetupPhase.Succeeded));
    expect(service.get(id)?.challenge).toBeUndefined();
    expect(await readFile(join(environment.GH_CONFIG_DIR!, 'git-configured'), 'utf8')).toBe('yes');
    expect(await readFile(join(root, '.gitconfig'), 'utf8')).toContain(
      '123+wake-fixture@users.noreply.github.com',
    );
    expect(await peer.check(connectionId)).toMatchObject({
      status: 'authenticated',
      account: 'wake-fixture',
    });
    expect(peer.list()[0]?.session).toBeUndefined();
  });

  it('cancels real processes before unlocking the store and reports lost sessions after restart', async () => {
    const { service, peer, command, connectionId, cookie, server } = await fixture();
    const id: string = (await command('connect')).json().data.id;
    await vi.waitFor(() => expect(service.get(id)?.challenge).toBeDefined());
    const cancelled = await command('cancel', `sessions/${id}`);
    expect(cancelled.json().data.phase).toBe(SetupPhase.Cancelled);
    expect(cancelled.json().data.challenge).toBeUndefined();
    const next = await peer.start(connectionId, 'next');
    await peer.cancel(next.id);
    const missing = await server.inject({
      url: '/api/v1/connections/sessions/unknown',
      headers: { cookie },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().detail).toContain('server restart');
  });

  it('rejects arbitrary commands and invalid command bodies', async () => {
    const { cookie, server, connectionId } = await fixture();
    const response = await server.inject({
      method: 'POST',
      url: `/api/v1/connections/${connectionId}/commands/connect`,
      headers: { cookie },
      payload: { idempotencyKey: 'id', command: 'printenv' },
    });
    expect(response.statusCode).toBe(422);
  });
  it('exposes the adapter through the complete application composition', async () => {
    const { root, environment } = await fixture();
    const wakeRoot = join(root, 'wake-root');
    await initialiseWakeRoot(wakeRoot);
    for (const key of ['HOME', 'GH_CONFIG_DIR', 'GIT_CONFIG_GLOBAL', 'PATH'])
      vi.stubEnv(key, environment[key]);
    vi.stubEnv('GH_TOKEN', undefined);
    vi.stubEnv('GITHUB_TOKEN', undefined);
    const composed = await createCompositionRoot(wakeRoot);
    const applications = createSurfaceApplications(composed);
    const connections = applications.api.connections!;
    cleanups.push(() => connectionSetup(composed).close());
    const connectionId = connections.list()[0]!.id;
    expect(await connections.check(connectionId)).toMatchObject({ status: 'unauthenticated' });
    const session = await connections.start(connectionId, 'composed-request');
    await vi.waitFor(() => expect(connections.get(session.id)?.challenge).toBeDefined());
    await writeFile(join(environment.GH_CONFIG_DIR!, 'approve'), 'approved');
    await vi.waitFor(() => expect(connections.get(session.id)?.phase).toBe(SetupPhase.Succeeded));
    expect(connections.list()[0]?.check.account).toBe('wake-fixture');
  });
});
