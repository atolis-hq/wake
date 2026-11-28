import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRunnerUsage } from '../../../src/bootstrap/connection-setup.js';
import {
  createApiDispatcher,
  type ApiApplications,
} from '../../../src/surfaces/api/routes/index.js';

const SECRET = 'integration-secret-token';
let cleanup: string | undefined;
afterEach(async () => {
  if (cleanup) await rm(cleanup, { recursive: true, force: true });
  cleanup = undefined;
});

describe('runner usage API', () => {
  it('serves usage through the bootstrap-built service and never leaks the token', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wake-usage-api-'));
    cleanup = root;
    await mkdir(join(root, '.claude'), { recursive: true });
    await writeFile(
      join(root, '.claude', '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: SECRET } }),
    );
    const fetchFake = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ five_hour: { utilization: 20, resets_at: '2026-11-28T20:00:00Z' } }),
          {
            headers: { 'content-type': 'application/json' },
          },
        ),
    ) as unknown as typeof fetch;
    const dispatcher = createApiDispatcher({
      now: () => '2026-11-28T16:00:00.000Z',
      runnerUsage: createRunnerUsage({ environment: { HOME: root }, fetch: fetchFake }),
    } as unknown as ApiApplications);
    const read = await dispatcher.dispatch('GET', '/api/v1/runners/usage', undefined);
    expect(read?.status).toBe(200);
    const text = JSON.stringify(read?.body);
    expect(text).not.toContain(SECRET);
    expect(text).toContain('"connectionId":"claude-cli"');
    expect(text).toContain('"percentUsed":20');
    expect(text).toContain('"reason":"unsupported"');
    await dispatcher.dispatch('GET', '/api/v1/runners/usage', undefined);
    expect(fetchFake).toHaveBeenCalledTimes(1);
    const refreshed = await dispatcher.dispatch('POST', '/api/v1/runners/usage/commands/refresh', {
      idempotencyKey: 'k',
    });
    expect(refreshed?.status).toBe(200);
    expect(fetchFake).toHaveBeenCalledTimes(2);
  });

  it('reports the capability unavailable when no service is composed', async () => {
    const dispatcher = createApiDispatcher({ now: () => '' } as unknown as ApiApplications);
    expect((await dispatcher.dispatch('GET', '/api/v1/runners/usage', undefined))?.status).toBe(
      409,
    );
  });
});
