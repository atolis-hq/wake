import { describe, expect, it } from 'vitest';
import { createGitHubAdapterHealthRegistry } from '../../../../src/integrations/github/infrastructure/adapter-health-registry.js';
import { GitHubPollQuery } from '../../../../src/integrations/github/infrastructure/poll-health.js';

describe('createGitHubAdapterHealthRegistry', () => {
  it('pre-seeds poll, delivery, and webhook checks for every configured repository', () => {
    const registry = createGitHubAdapterHealthRegistry([
      { owner: 'atolis-hq', repo: 'wake' },
      { owner: 'atolis-hq', repo: 'other' },
    ]);

    const checks = registry.snapshotAll();

    expect(checks).toHaveLength(6);
    expect(checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scope: 'atolis-hq/wake', channel: 'poll', status: 'ok' }),
        expect.objectContaining({ scope: 'atolis-hq/wake', channel: 'deliver', status: 'ok' }),
        expect.objectContaining({ scope: 'atolis-hq/wake', channel: 'webhook', status: 'ok' }),
        expect.objectContaining({ scope: 'atolis-hq/other', channel: 'poll', status: 'ok' }),
        expect.objectContaining({ scope: 'atolis-hq/other', channel: 'deliver', status: 'ok' }),
        expect.objectContaining({ scope: 'atolis-hq/other', channel: 'webhook', status: 'ok' }),
      ]),
    );
  });

  it('routes success and failure to the tracker for that scope and channel only', () => {
    const registry = createGitHubAdapterHealthRegistry([
      { owner: 'atolis-hq', repo: 'wake' },
      { owner: 'atolis-hq', repo: 'other' },
    ]);

    registry.recordFailure(
      'atolis-hq/wake',
      'poll',
      Object.assign(new Error('down'), { status: 429 }),
    );
    registry.recordSuccess('atolis-hq/other', 'deliver');

    const checks = registry.snapshotAll();
    const wakeRead = checks.find((c) => c.scope === 'atolis-hq/wake' && c.channel === 'poll')!;
    const wakeWrite = checks.find((c) => c.scope === 'atolis-hq/wake' && c.channel === 'deliver')!;
    const otherWrite = checks.find(
      (c) => c.scope === 'atolis-hq/other' && c.channel === 'deliver',
    )!;

    expect(wakeRead.status).toBe('degraded');
    expect(wakeRead.failureCount).toBe(1);
    expect(wakeWrite.status).toBe('ok');
    expect(otherWrite.successCount).toBe(1);
  });

  it('lazily tracks a scope that was not pre-seeded', () => {
    const registry = createGitHubAdapterHealthRegistry([]);

    registry.recordSuccess('atolis-hq/unlisted', 'poll');

    const checks = registry.snapshotAll();
    expect(checks).toEqual([
      expect.objectContaining({ scope: 'atolis-hq/unlisted', channel: 'poll', successCount: 1 }),
    ]);
  });
});

it('bounds completion history and keeps quiet complete polls healthy', () => {
  const registry = createGitHubAdapterHealthRegistry([{ owner: 'org', repo: 'repo' }]);
  registry.recordPoll('org/repo', { [GitHubPollQuery.Issues]: { complete: false } });
  for (let i = 0; i < 20; i++)
    registry.recordPoll('org/repo', { [GitHubPollQuery.Issues]: { complete: true } });
  const checks = registry.snapshotAll();
  expect(checks.find((c) => c.channel === 'poll')).toMatchObject({
    status: 'ok',
    successCount: 20,
    failureCount: 1,
  });
  expect(checks.find((c) => c.channel === 'poll')?.detail).toContain('20/20');
  expect(checks.find((c) => c.channel === GitHubPollQuery.Issues)?.detail).toContain('20/20');
});

it('does not expose provider messages in health', () => {
  const registry = createGitHubAdapterHealthRegistry([]);
  registry.recordFailure(
    'org/repo',
    'poll',
    Object.assign(new Error('secret request details'), { status: 403 }),
  );
  expect(registry.snapshotAll()[0]?.detail).toContain('403');
  expect(registry.snapshotAll()[0]?.detail).not.toContain('secret');
});

it('uses the injected clock for completion and tracker timestamps', () => {
  const at = Date.parse('2026-11-28T00:00:00Z');
  const registry = createGitHubAdapterHealthRegistry([], () => at);
  registry.recordPoll('org/repo', { [GitHubPollQuery.Issues]: { complete: true } });
  const poll = registry.snapshotAll().find((row) => row.channel === 'poll')!;
  expect(poll.lastSuccessAt).toBe(at);
  expect(poll.detail).toContain(new Date(at).toISOString());
});
