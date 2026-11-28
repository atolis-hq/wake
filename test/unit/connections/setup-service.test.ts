import { describe, expect, it, vi } from 'vitest';
import {
  ConnectionSetupError,
  ConnectionSetupService,
  ConnectionStatus,
  SetupPhase,
  type ConnectionSetupAdapter,
} from '../../../src/connections/index.js';

const checkedAt = '2026-11-28T16:00:00.000Z';
const authenticated = { status: ConnectionStatus.Authenticated, detail: 'verified', checkedAt };

function fixture(setup: ConnectionSetupAdapter['setup'], options = {}) {
  const release = vi.fn(async () => {});
  const acquire = vi.fn(async () => ({ release }));
  const check = vi.fn<ConnectionSetupAdapter['check']>(async () => authenticated);
  let id = 0;
  const service = new ConnectionSetupService(
    [
      {
        description: { id: 'test', label: 'Test', environment: 'isolated', canConnect: true },
        check,
        setup,
      },
    ],
    { acquire },
    { id: () => `session-${++id}`, ...options },
  );
  return { service, release, acquire, check };
}

describe('connection setup sessions', () => {
  it('reattaches duplicate starts and clears approval information after verification', async () => {
    let finish!: () => void;
    const { service, acquire, release } = fixture(async (_signal, report) => {
      report({
        phase: SetupPhase.AwaitingApproval,
        challenge: {
          kind: 'device-code',
          url: 'https://github.com/login/device',
          code: 'ABCD-1234',
        },
      });
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    });
    const [first, second] = await Promise.all([
      service.start('test', 'request'),
      service.start('test', 'request'),
    ]);
    expect(first.id).toBe(second.id);
    expect(acquire).toHaveBeenCalledOnce();
    expect(service.list()[0]?.session?.challenge).toMatchObject({
      kind: 'device-code',
      code: 'ABCD-1234',
    });
    expect(release).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() => expect(service.get(first.id)?.phase).toBe(SetupPhase.Succeeded));
    expect(service.get(first.id)?.challenge).toBeUndefined();
    expect(release).toHaveBeenCalledOnce();
    expect((await service.start('test', 'request')).id).toBe(first.id);
    await service.close();
  });

  it('does not release the lock or expose a terminal cancellation until the child has stopped', async () => {
    let stopped!: () => void;
    const { service, release } = fixture(async (signal) => {
      await new Promise<void>((resolve) =>
        signal.addEventListener(
          'abort',
          () => {
            stopped = resolve;
          },
          { once: true },
        ),
      );
    });
    const session = await service.start('test', 'request');
    const cancelling = service.cancel(session.id);
    expect(release).not.toHaveBeenCalled();
    expect(service.get(session.id)?.phase).toBe(SetupPhase.Starting);
    stopped();
    expect((await cancelling)?.phase).toBe(SetupPhase.Cancelled);
    expect(release).toHaveBeenCalledOnce();
  });

  it('times out and removes approval details without leaking provider exceptions', async () => {
    const { service } = fixture(
      async (signal) => {
        await new Promise<void>((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('secret-token')), { once: true }),
        );
      },
      { timeoutMs: 10 },
    );
    const session = await service.start('test', 'request');
    await vi.waitFor(() => expect(service.get(session.id)?.phase).toBe(SetupPhase.TimedOut));
    expect(JSON.stringify(service.list())).not.toContain('secret-token');
  });

  it('requires authenticated verification even after a successful setup process', async () => {
    const { service, check } = fixture(async () => {});
    check.mockResolvedValue({
      ...authenticated,
      status: ConnectionStatus.Unknown,
      detail: 'Network unavailable',
    });
    const session = await service.start('test', 'request');
    await vi.waitFor(() => expect(service.get(session.id)?.phase).toBe(SetupPhase.Failed));
    expect(service.get(session.id)?.detail).toBe('Network unavailable');
  });

  it('reports credential-store contention without launching setup', async () => {
    const setup = vi.fn(async () => {});
    const service = new ConnectionSetupService(
      [
        {
          description: { id: 'test', label: 'Test', environment: 'isolated', canConnect: true },
          setup,
          check: async () => authenticated,
        },
      ],
      { acquire: async () => undefined },
      { id: () => 'id' },
    );
    await expect(service.start('test', 'request')).rejects.toThrow(ConnectionSetupError);
    expect(setup).not.toHaveBeenCalled();
  });

  it('cancels pending work on shutdown and refuses subsequent setup', async () => {
    const { service, release } = fixture(async (signal) => {
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
    });
    const session = await service.start('test', 'request');
    await service.close();
    expect(service.get(session.id)?.phase).toBe(SetupPhase.Cancelled);
    expect(release).toHaveBeenCalledOnce();
    await expect(service.start('test', 'next')).rejects.toThrow('shutting down');
  });

  it('expires terminal sessions and returns independent snapshots', async () => {
    let time = checkedAt;
    const { service } = fixture(async () => {}, { now: () => time, retentionMs: 100 });
    const session = await service.start('test', 'request');
    await vi.waitFor(() => expect(service.get(session.id)?.phase).toBe(SetupPhase.Succeeded));
    time = '2026-11-28T16:01:00.000Z';
    expect(service.get(session.id)).toBeUndefined();
    expect(service.list()[0]?.session).toBeUndefined();
  });
});
