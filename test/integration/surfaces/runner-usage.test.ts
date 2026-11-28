import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCompositionRoot } from '../../../src/bootstrap/composition-root.js';
import { initialiseWakeRoot } from '../../../src/bootstrap/initialise.js';
import { createSurfaceApplications } from '../../../src/bootstrap/surface-applications.js';
import {
  createApiDispatcher,
  type ApiApplications,
} from '../../../src/surfaces/api/routes/index.js';

const SECRET = 'integration-secret-token';
const cleanups: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const dir of cleanups.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe('runner usage API', () => {
  it('serves usage through the composition root and never leaks the token', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wake-usage-api-'));
    cleanups.push(root);
    const home = join(root, 'home');
    await mkdir(join(home, '.claude'), { recursive: true });
    await writeFile(
      join(home, '.claude', '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: SECRET } }),
    );
    const fetchFake = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ five_hour: { utilization: 20, resets_at: '2026-11-28T20:00:00Z' } }),
          { headers: { 'content-type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchFake);
    vi.stubEnv('HOME', home);
    for (const key of [
      'CLAUDE_CONFIG_DIR',
      'CODEX_HOME',
      'COPILOT_HOME',
      'XDG_CONFIG_HOME',
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_AUTH_TOKEN',
      'CLAUDE_CODE_OAUTH_TOKEN',
    ])
      vi.stubEnv(key, '');
    const wakeRoot = join(root, 'wake-root');
    await initialiseWakeRoot(wakeRoot);
    const composed = await createCompositionRoot(wakeRoot);
    const dispatcher = createApiDispatcher(createSurfaceApplications(composed).api);

    const read = await dispatcher.dispatch('GET', '/api/v1/runners/usage', undefined);
    expect(read?.status).toBe(200);
    const text = JSON.stringify(read?.body);
    expect(text).not.toContain(SECRET);
    expect(text).toContain('"connectionId":"claude-cli"');
    expect(text).toContain('"percentUsed":20');
    expect(text).toContain('"reason":"unsupported"');
    await dispatcher.dispatch('GET', '/api/v1/runners/usage', undefined);
    expect(fetchFake).toHaveBeenCalledTimes(1);
    const refresh = () =>
      dispatcher.dispatch('POST', '/api/v1/runners/usage/commands/refresh', {
        idempotencyKey: 'k',
      });
    expect((await refresh())?.status).toBe(200);
    // Forced refreshes inside the minimum gap are answered from the last reading.
    expect(fetchFake).toHaveBeenCalledTimes(1);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 31_000);
    expect((await refresh())?.status).toBe(200);
    expect(fetchFake).toHaveBeenCalledTimes(2);
  });

  it('reports the capability unavailable when no service is composed', async () => {
    const dispatcher = createApiDispatcher({ now: () => '' } as unknown as ApiApplications);
    expect((await dispatcher.dispatch('GET', '/api/v1/runners/usage', undefined))?.status).toBe(
      409,
    );
  });
});
