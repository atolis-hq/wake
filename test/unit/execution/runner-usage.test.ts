import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveCredentialHomes } from '../../../src/bootstrap/connection-setup.js';
import {
  RunnerUsageState,
  RunnerUsageUnavailableReason,
  createRunnerUsageReaders,
  createRunnerUsageService,
  createUsageGateway,
} from '../../../src/execution/index.js';
import { retryAfterMs } from '../../../src/execution/infrastructure/usage/gateway.js';
import {
  parseClaudeUsage,
  parseCodexUsage,
  parseCopilotUsage,
  parseCursorUsage,
} from '../../../src/execution/infrastructure/usage/readers.js';

const SECRET = 'sk-secret-token-value';
const cleanups: string[] = [];
afterEach(async () => {
  for (const dir of cleanups.splice(0)) await rm(dir, { recursive: true, force: true });
});

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  });

async function home(files: Record<string, unknown>) {
  const root = await mkdtemp(join(tmpdir(), 'wake-usage-'));
  cleanups.push(root);
  for (const [path, value] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), JSON.stringify(value));
  }
  return { HOME: root } as NodeJS.ProcessEnv;
}

function service(
  environment: NodeJS.ProcessEnv,
  fetchImplementation: typeof fetch,
  now = () => 1_000_000,
  includeUnverified = false,
) {
  return createRunnerUsageService({
    now,
    readers: createRunnerUsageReaders({
      environment,
      homes: resolveCredentialHomes(environment),
      includeUnverified,
      now,
      gateway: createUsageGateway({ fetch: fetchImplementation, now }),
    }),
  });
}

const claudeFixture = {
  five_hour: { utilization: 12.5, resets_at: '2026-11-28T20:00:00Z' },
  seven_day: { utilization: 40, resets_at: '2026-12-01T00:00:00Z' },
  seven_day_opus: { utilization: 5, resets_at: '2026-12-01T00:00:00Z' },
  limits: [
    {
      kind: 'weekly_scoped',
      percent: 7,
      resets_at: '2026-12-01T00:00:00Z',
      scope: { model: 'opus' },
    },
    { kind: 'weekly_scoped', percent: 'bad', scope: { model: 'sonnet' } },
    'garbage',
  ],
  extra_usage: { is_enabled: false },
};

describe('usage parsers', () => {
  it('reconciles Claude legacy and limits[] shapes and skips bad entries', () => {
    const reading = parseClaudeUsage(claudeFixture, 'max');
    expect(reading).toMatchObject({ state: RunnerUsageState.Available, plan: 'max' });
    if (reading.state !== RunnerUsageState.Available) throw new Error('expected available');
    expect(reading.windows.map((item) => [item.label, item.percentUsed])).toEqual([
      ['5-hour session', 12.5],
      ['Weekly', 40],
      ['Weekly (Opus)', 7],
    ]);
    expect(reading.details).toEqual([{ label: 'Extra usage', value: 'Disabled' }]);
  });

  it('degrades unrecognised bodies to unavailable, never zero', () => {
    for (const parse of [parseClaudeUsage, parseCodexUsage, parseCursorUsage, parseCopilotUsage])
      expect(parse({ unexpected: true })).toMatchObject({
        state: RunnerUsageState.Unavailable,
        reason: RunnerUsageUnavailableReason.Unavailable,
      });
  });

  it('reads Codex windows without assuming their length, plus credits', () => {
    const reading = parseCodexUsage({
      plan_type: 'plus',
      rate_limit: {
        primary_window: { used_percent: 30, limit_window_seconds: 18000, reset_at: 1_800_000_000 },
        secondary_window: { used_percent: 10 },
      },
      credits: { balance: '12.5' },
    });
    if (reading.state !== RunnerUsageState.Available) throw new Error('expected available');
    expect(reading.windows.map((item) => item.label)).toEqual(['5-hour', 'Secondary']);
    expect(reading.balances).toEqual([{ label: 'Credits', unit: 'credits', remaining: 12.5 }]);
  });

  it('maps Cursor cents to USD with the billing cycle end', () => {
    const reading = parseCursorUsage({
      planUsage: { totalSpend: 1250, remaining: 750, limit: 2000 },
      billingCycleEnd: '1798761600000',
    });
    if (reading.state !== RunnerUsageState.Available) throw new Error('expected available');
    expect(reading.balances[0]).toMatchObject({
      unit: 'USD',
      used: 12.5,
      remaining: 7.5,
      limit: 20,
    });
    expect(reading.balances[0]?.resetsAt).toBe('2027-01-01T00:00:00.000Z');
  });

  it('reads Copilot plan and reset only', () => {
    expect(
      parseCopilotUsage({ copilot_plan: 'individual', quota_reset_date: '2026-12-01' }),
    ).toMatchObject({
      plan: 'individual',
      windows: [],
      balances: [],
    });
  });

  it('parses Retry-After seconds, dates and absence', () => {
    expect(retryAfterMs('120', 0)).toBe(120_000);
    expect(retryAfterMs(new Date(60_000).toUTCString(), 0)).toBe(60_000);
    expect(retryAfterMs(null, 0)).toBe(15 * 60_000);
  });
});

describe('runner usage service', () => {
  const connected = () =>
    home({
      '.claude/.credentials.json': {
        claudeAiOauth: { accessToken: SECRET, subscriptionType: 'pro' },
      },
    });
  const byId = (reports: readonly { connectionId: string }[], id: string) =>
    reports.find((item) => item.connectionId === id);

  it('reports every provider, with missing logins and Antigravity explicit', async () => {
    const env = await connected();
    const fetchFake = vi.fn(async () => json(claudeFixture)) as unknown as typeof fetch;
    const reports = await service(env, fetchFake).list();
    expect(byId(reports, 'claude-cli')).toMatchObject({ state: RunnerUsageState.Available });
    expect(byId(reports, 'codex-cli')).toMatchObject({ reason: 'not-connected' });
    // Cursor and Copilot credential layouts are unverified, so absence is never "not connected".
    expect(byId(reports, 'cursor-cli')).toMatchObject({ reason: 'unsupported' });
    expect(byId(reports, 'copilot-cli')).toMatchObject({ reason: 'unsupported' });
    expect(byId(reports, 'antigravity-cli')).toMatchObject({ reason: 'unsupported' });
    expect(fetchFake).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(reports)).not.toContain(SECRET);
  });

  it('shows a reconnect immediately instead of caching local not-connected results', async () => {
    const env = await home({});
    const fetchFake = vi.fn(async () => json(claudeFixture)) as unknown as typeof fetch;
    const usage = service(env, fetchFake);
    expect(byId(await usage.list(), 'claude-cli')).toMatchObject({ reason: 'not-connected' });
    const dir = join(env.HOME!, '.claude');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: SECRET } }),
    );
    expect(byId(await usage.list(), 'claude-cli')).toMatchObject({
      state: RunnerUsageState.Available,
    });
  });

  it('shows an exhausted window above 100 percent as full', () => {
    const reading = parseClaudeUsage({
      five_hour: { utilization: 130, resets_at: '2026-11-28T20:00:00Z' },
    });
    expect(reading).toMatchObject({
      state: RunnerUsageState.Available,
      windows: [{ percentUsed: 100 }],
    });
  });

  it('serves the cache within the TTL and re-reads on refresh', async () => {
    const env = await connected();
    const fetchFake = vi.fn(async () => json(claudeFixture)) as unknown as typeof fetch;
    let now = 1_000_000;
    const usage = service(env, fetchFake, () => now);
    await usage.list();
    await usage.list();
    expect(fetchFake).toHaveBeenCalledTimes(1);
    await usage.refresh();
    expect(fetchFake).toHaveBeenCalledTimes(1);
    now += 31_000;
    await usage.refresh();
    expect(fetchFake).toHaveBeenCalledTimes(2);
  });

  it('backs off after 429 honouring Retry-After, including on refresh', async () => {
    const env = await connected();
    let now = 1_000_000;
    const fetchFake = vi.fn(
      async () => new Response('', { status: 429, headers: { 'retry-after': '600' } }),
    ) as unknown as typeof fetch;
    const usage = service(env, fetchFake, () => now);
    const first = await usage.list();
    expect(byId(first, 'claude-cli')).toMatchObject({ reason: 'rate-limited' });
    await usage.refresh();
    now += 599_000;
    const blocked = await usage.refresh();
    expect(fetchFake).toHaveBeenCalledTimes(1);
    expect(byId(blocked, 'claude-cli')).toMatchObject({ reason: 'rate-limited' });
    // Past both the back-off and the minimum refresh gap.
    now += 31_000;
    await usage.refresh();
    expect(fetchFake).toHaveBeenCalledTimes(2);
  });

  it.each([
    [401, RunnerUsageUnavailableReason.Rejected],
    [403, RunnerUsageUnavailableReason.Rejected],
    [500, RunnerUsageUnavailableReason.Unavailable],
  ])('maps HTTP %i to %s', async (status, reason) => {
    const fetchFake = (async () => new Response('x', { status })) as unknown as typeof fetch;
    const reports = await service(await connected(), fetchFake).list();
    expect(byId(reports, 'claude-cli')).toMatchObject({ reason });
  });

  it('treats HTML, invalid JSON and network failures as unavailable without leaking', async () => {
    const env = await connected();
    for (const fetchFake of [
      (async () =>
        new Response('<html>', { headers: { 'content-type': 'text/html' } })) as typeof fetch,
      (async () => new Response('not json')) as typeof fetch,
      (async () => {
        throw new Error(`failed with ${SECRET}`);
      }) as typeof fetch,
    ]) {
      const reports = await service(env, fetchFake).list();
      expect(byId(reports, 'claude-cli')).toMatchObject({
        reason: RunnerUsageUnavailableReason.Unavailable,
      });
      expect(JSON.stringify(reports)).not.toContain(SECRET);
    }
  });

  it('reports expired tokens without calling the provider', async () => {
    const env = await home({
      '.claude/.credentials.json': { claudeAiOauth: { accessToken: SECRET, expiresAt: 5 } },
    });
    const fetchFake = vi.fn() as unknown as typeof fetch;
    const reports = await service(env, fetchFake).list();
    expect(byId(reports, 'claude-cli')).toMatchObject({
      reason: 'expired',
      until: '1970-01-01T00:00:00.005Z',
    });
    expect(fetchFake).not.toHaveBeenCalled();
  });

  it('reports environment API keys as unsupported', async () => {
    const env = { ...(await connected()), ANTHROPIC_API_KEY: 'x' };
    const reports = await service(env, vi.fn() as unknown as typeof fetch).list();
    expect(byId(reports, 'claude-cli')).toMatchObject({ reason: 'unsupported' });
  });

  it('sends the Codex account header and reads Cursor and Copilot logins', async () => {
    const env = await home({
      '.codex/auth.json': { tokens: { access_token: SECRET, account_id: 'acct' } },
      '.config/cursor/auth.json': { accessToken: SECRET + '-cursor' },
      '.copilot/config.json': { copilotTokens: { 'github.com:me': SECRET + '-gh' } },
    });
    const seen: string[] = [];
    const fetchFake = (async (url: string, init?: RequestInit) => {
      seen.push(`${init?.method} ${url}`);
      if (url.includes('wham'))
        expect((init?.headers as Record<string, string>)['chatgpt-account-id']).toBe('acct');
      if (url.includes('cursor'))
        return json({ planUsage: { totalSpend: 100, limit: 2000, remaining: 1900 } });
      if (url.includes('copilot_internal')) return json({ copilot_plan: 'pro' });
      return json({ rate_limit: { primary_window: { used_percent: 1 } } });
    }) as unknown as typeof fetch;
    const reports = await service(env, fetchFake, undefined, true).list();
    expect(seen).toHaveLength(3);
    for (const id of ['codex-cli', 'cursor-cli', 'copilot-cli'])
      expect(byId(reports, id)).toMatchObject({ state: RunnerUsageState.Available });
    expect(JSON.stringify(reports)).not.toContain(SECRET);
  });

  it('isolates a throwing reader to its own entry', async () => {
    const usage = createRunnerUsageService({
      readers: [
        { connectionId: 'a', read: () => Promise.reject(new Error(SECRET)) },
        {
          connectionId: 'b',
          read: () =>
            Promise.resolve({
              state: RunnerUsageState.Unavailable,
              reason: RunnerUsageUnavailableReason.Unsupported,
              detail: 'd',
            }),
        },
      ],
    });
    const reports = await usage.list();
    expect(reports.map((item) => item.state)).toEqual([
      RunnerUsageState.Unavailable,
      RunnerUsageState.Unavailable,
    ]);
    expect(JSON.stringify(reports)).not.toContain(SECRET);
  });
});
