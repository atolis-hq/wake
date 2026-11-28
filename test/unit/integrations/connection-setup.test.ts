import { describe, expect, it, vi } from 'vitest';
import {
  ConnectionStatus,
  SetupPhase,
  type CliSetupProcess,
} from '../../../src/connections/index.js';
import {
  createConnectionAdapter,
  githubDeviceChallenge,
} from '../../../src/integrations/github/infrastructure/connection-setup.js';

const noInput = { receive: () => new Promise<string>(() => {}) };
const noStdin = { writeLine: () => undefined };
const signal = () => new AbortController().signal;
const goodStatus = JSON.stringify({
  hosts: { 'github.com': [{ active: true, state: 'success' }] },
});
const identity = JSON.stringify({ login: 'wake-test', id: 123 });

function fixture() {
  const commands: { command: string; args: readonly string[] }[] = [];
  const run = vi.fn<CliSetupProcess['run']>(async (command, args, _signal, output) => {
    commands.push({ command, args });
    if (args[1] === 'login') {
      output?.('! First copy your one-time co', noStdin);
      output?.(
        'de: ABCD-1234\nOpen this URL to continue in your web browser: https://github.com/login/device\n',
        noStdin,
      );
    }
    return {
      code: 0,
      stdout: args[1] === 'status' ? goodStatus : args[0] === 'api' ? identity : '',
      stderr: '',
    };
  });
  const adapter = createConnectionAdapter({ process: { run }, environment: 'isolated' });
  return { adapter, run, commands };
}

describe('GitHub connection adapter', () => {
  it('extracts only a supported device challenge', () => {
    expect(githubDeviceChallenge('code: ABCD-1234 https://evil.example')).toBeUndefined();
    expect(
      githubDeviceChallenge('one-time code: ABCD-1234 https://github.com/login/device'),
    ).toEqual({ kind: 'device-code', url: 'https://github.com/login/device', code: 'ABCD-1234' });
  });

  it('reports chunked approval, preserves git transport, configures git and verifies identity', async () => {
    const { adapter, commands } = fixture();
    const report = vi.fn();
    await adapter.setup(signal(), report, noInput);
    expect(report).toHaveBeenCalledWith({
      phase: SetupPhase.AwaitingApproval,
      challenge: { kind: 'device-code', code: 'ABCD-1234', url: 'https://github.com/login/device' },
    });
    expect(commands).toContainEqual({
      command: 'gh',
      args: ['auth', 'setup-git', '--hostname', 'github.com'],
    });
    expect(commands).toContainEqual({
      command: 'git',
      args: ['config', '--global', 'user.email', '123+wake-test@users.noreply.github.com'],
    });
    expect(commands.flatMap((value) => value.args)).not.toContain('--git-protocol');
    expect(await adapter.check(signal())).toMatchObject({
      status: ConnectionStatus.Authenticated,
      account: 'wake-test',
    });
  });

  it('rejects invalid status even when gh exits zero', async () => {
    const { adapter, run } = fixture();
    run.mockResolvedValue({ code: 0, stdout: JSON.stringify({ hosts: {} }), stderr: '' });
    expect(await adapter.check(signal())).toMatchObject({
      status: ConnectionStatus.Unauthenticated,
    });
  });

  it('reports network verification failure as unknown and never leaks raw process output', async () => {
    const { adapter, run } = fixture();
    run
      .mockResolvedValueOnce({ code: 0, stdout: goodStatus, stderr: '' })
      .mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'secret-token network failure' });
    const check = await adapter.check(signal());
    expect(check.status).toBe(ConnectionStatus.Unknown);
    expect(JSON.stringify(check)).not.toContain('secret-token');
  });

  it('explains partial success when git setup fails', async () => {
    const { adapter, run } = fixture();
    run
      .mockImplementationOnce(async (_command, _args, _signal, output) => {
        output?.('one-time code: ABCD-1234 https://github.com/login/device', noStdin);
        return { code: 0, stdout: '', stderr: '' };
      })
      .mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'secret-token' });
    await expect(adapter.setup(signal(), vi.fn(), noInput)).rejects.toThrow(
      'git credential setup failed',
    );
  });

  it('refuses browser login when an environment token overrides the credential store', async () => {
    const { run } = fixture();
    const adapter = createConnectionAdapter({
      process: { run },
      environment: 'isolated',
      environmentVariables: { GH_TOKEN: 'secret-token' },
    });
    expect(adapter.description.canConnect).toBe(false);
    await expect(adapter.setup(signal(), vi.fn(), noInput)).rejects.toThrow('overrides');
    expect(run).not.toHaveBeenCalled();
  });

  it('distinguishes missing installation from an unauthenticated CLI', async () => {
    const { adapter, run } = fixture();
    run.mockResolvedValue({ code: 1, stdout: '', stderr: '', missing: true });
    expect((await adapter.check(signal())).status).toBe(ConnectionStatus.Missing);
  });
  it('reports unsupported CLI output promptly without exposing it', async () => {
    const run = vi.fn<CliSetupProcess['run']>(async (_command, _args, signal, output) => {
      output?.('secret-token unsupported login prompt', noStdin);
      await new Promise<void>((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new Error('secret-token')), { once: true }),
      );
      return { code: 0, stdout: '', stderr: '' };
    });
    const adapter = createConnectionAdapter({
      process: { run },
      environment: 'isolated',
      challengeTimeoutMs: 10,
    });
    await expect(adapter.setup(signal(), vi.fn(), noInput)).rejects.toThrow(
      'supported device-code challenge',
    );
  });

  it('distinguishes a rejected credential from an unavailable identity endpoint', async () => {
    const { adapter, run } = fixture();
    run
      .mockResolvedValueOnce({ code: 0, stdout: goodStatus, stderr: '' })
      .mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'Bad credentials (HTTP 401)' });
    expect((await adapter.check(signal())).status).toBe(ConnectionStatus.Unauthenticated);
  });
});
