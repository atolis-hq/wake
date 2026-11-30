import { createEventData } from '@atolis-hq/eventing';
import { InMemoryEventJournal } from '@atolis-hq/eventing/memory';
import { createHmac } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createCompositionRoot, createSurfaceApplications } from '../../../src/bootstrap/index.js';
import { createImmediatePollRequester } from '../../../src/bootstrap/integration-runtime.js';
import { createProviderWebhookReceiver } from '../../../src/bootstrap/surface-cli-applications.js';
import { adapterId } from '../../../src/integrations/contracts/identifiers.js';
import type { ProviderInstance } from '../../../src/integrations/contracts/provider.js';
import { gitHubConfigSchema } from '../../../src/integrations/github/contracts/config.js';
import { createGitHubAdapterHealthRegistry } from '../../../src/integrations/github/infrastructure/adapter-health-registry.js';
import { GitHubWebhookStateStore } from '../../../src/integrations/github/infrastructure/webhook-state.js';
import { createGitHubWebhook } from '../../../src/integrations/github/infrastructure/webhook.js';
import { createSurfaceHttpServer } from '../../../src/surfaces/api/http-server.js';

describe('composed GitHub webhook intake', () => {
  it('journals a changed remote observation through a bounded follow-up after a verified webhook', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wake-webhook-intake-'));
    const adapter = adapterId('github');
    const config = gitHubConfigSchema.parse({
      enabled: true,
      repositories: [{ owner: 'atolis-hq', repo: 'wake' }],
      webhooks: { enabled: true },
    });
    const webhook = createGitHubWebhook(
      adapter,
      config,
      'https://wake.example',
      root,
      { getHook: vi.fn(), createHook: vi.fn(), updateHook: vi.fn() },
      createGitHubAdapterHealthRegistry(config.repositories),
    );
    let releasePoll!: () => void;
    const polling = new Promise<void>((resolve) => {
      releasePoll = resolve;
    });
    let remote = 0;
    const journal = new InMemoryEventJournal({ now: () => new Date('2026-09-07T00:00:00.000Z') });
    const source = {
      poll: vi.fn(async () => {
        const sampled = remote;
        await polling;
        return [
          createEventData({
            eventId: `github:observation:${sampled}`,
            eventType: 'integration.github.work-observed',
            occurredAt: '2026-09-07T00:00:00.000Z',
            correlationId: 'github:test',
            causationId: 'github:test',
            actor: { kind: 'integration', id: 'github' },
            source: { kind: 'adapter', id: 'github' },
            payload: { sampled },
          }),
        ];
      }),
    };
    const provider = {
      adapter,
      source,
      eventTypes: ['integration.github.work-observed'],
      webhook,
    } as unknown as ProviderInstance;
    const requestImmediatePoll = createImmediatePollRequester([provider], journal, root);
    const receiver = createProviderWebhookReceiver([provider], requestImmediatePoll);
    const server = createSurfaceHttpServer({
      dispatcher: { dispatch: async () => undefined },
      credentials: {
        accessKey: 'operator-key',
        sessionPassword: Buffer.alloc(32, 7).toString('base64url'),
        createdAt: '2026-09-07T00:00:00.000Z',
      },
      webhookReceiver: receiver,
    });
    const state = await new GitHubWebhookStateStore(root, adapter).load('atolis-hq', 'wake');
    const body = Buffer.from(JSON.stringify({ repository: { full_name: 'atolis-hq/wake' } }));
    const signature = `sha256=${createHmac('sha256', state.secret).update(body).digest('hex')}`;

    try {
      const first = await server.inject({
        method: 'POST',
        url: '/webhooks/github',
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'issues',
          'x-hub-signature-256': signature,
        },
        payload: body,
      });
      await vi.waitFor(() => expect(source.poll).toHaveBeenCalledOnce());
      remote = 1;
      const second = await server.inject({
        method: 'POST',
        url: '/webhooks/github',
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'issues',
          'x-hub-signature-256': signature,
        },
        payload: body,
      });

      expect(first.statusCode).toBe(202);
      expect(second.statusCode).toBe(202);
      expect(source.poll).toHaveBeenCalledWith(expect.any(AbortSignal), {
        bypassInterval: true,
        publish: expect.any(Function),
      });
      expect(source.poll).toHaveBeenCalledOnce();
      releasePoll();
      await vi.waitFor(async () => {
        expect((await journal.readAll(0)).map(({ event }) => event.payload)).toEqual([
          { sampled: 0 },
          { sampled: 1 },
        ]);
      });
      expect(source.poll).toHaveBeenCalledTimes(2);
    } finally {
      releasePoll();
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});

it('cancels webhook-owned polling when a standalone API host closes', async () => {
  const wakeRoot = await mkdtemp(join(tmpdir(), 'wake-webhook-close-'));
  await writeFile(
    join(wakeRoot, 'config.yaml'),
    `schemaVersion: 1
execution:
  agentRunners: { fake: { kind: fake } }
  runnerPools: { standard: [fake] }
  defaultRunnerPool: standard
integrations:
  github:
    enabled: true
    token: ghp_test
    repositories: [{ owner: atolis-hq, repo: wake }]
`,
  );
  const root = await createCompositionRoot(wakeRoot);
  const apps = await createSurfaceApplications(root);
  let ownedSignal: AbortSignal | undefined;
  let ended = false;
  const poll = vi.spyOn(root.providers[0]!.source, 'poll').mockImplementation(async (signal) => {
    ownedSignal = signal;
    await new Promise<void>((resolve) =>
      signal.addEventListener('abort', () => resolve(), { once: true }),
    );
    ended = true;
    return [];
  });
  try {
    await apps.cli.api.start({ port: 0, host: '127.0.0.1' });
    root.requestImmediatePoll('github');
    await vi.waitFor(() => expect(poll).toHaveBeenCalledOnce());
    root.requestImmediatePoll('github');
    await apps.cli.stop.stop();
    expect(ownedSignal?.aborted).toBe(true);
    await vi.waitFor(() => expect(ended).toBe(true));
    expect(poll).toHaveBeenCalledOnce();
  } finally {
    root.closePolling();
    await apps.cli.stop.stop();
    poll.mockRestore();
    await rm(wakeRoot, { recursive: true, force: true });
  }
});
