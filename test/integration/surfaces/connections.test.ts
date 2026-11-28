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
  await symlink(resolve('test/fixtures/connections/codex.mjs'), join(bin, 'codex'));
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: root,
    CODEX_HOME: join(root, 'codex'),
    GH_CONFIG_DIR: join(root, 'gh'),
    GIT_CONFIG_GLOBAL: join(root, '.gitconfig'),
    PATH: `${bin}:${process.env.PATH}`,
  };
  delete environment.GH_TOKEN;
  delete environment.GITHUB_TOKEN;
  delete environment.OPENAI_API_KEY;
  delete environment.CODEX_API_KEY;
  delete environment.CODEX_ACCESS_TOKEN;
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
  const command = (name: string, id = connectionId) =>
    server.inject({
      method: 'POST',
      url: `/api/v1/connections/${id}/commands/${name}`,
      headers: { cookie },
      payload: { idempotencyKey: `${name}-${id}` },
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
