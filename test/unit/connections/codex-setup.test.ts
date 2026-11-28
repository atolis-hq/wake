import { describe, expect, it, vi } from 'vitest';
import {
  ConnectionStatus,
  SetupPhase,
  type CliSetupProcess,
} from '../../../src/connections/index.js';
import {
  codexDeviceChallenge,
  createCodexConnectionAdapter,
} from '../../../src/execution/infrastructure/connections/codex.js';

const output =
  '\nWelcome to Codex [v\u001b[90m0.172.0\u001b[0m]\n1. Open this link in your browser and sign in to your account\n   \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\n2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m\n   \u001b[94mABCD-12345\u001b[0m\n';
const noInput = { receive: () => new Promise<string>(() => {}) };
const noStdin = { writeLine: () => undefined };
const signal = () => new AbortController().signal;
const fixture = () => {
  const run = vi.fn<CliSetupProcess['run']>(async (_command, args, _signal, report) => {
    if (args.includes('--device-auth')) {
      report?.(output.slice(0, 100), noStdin);
      report?.(output.slice(100), noStdin);
    }
    return { code: 0, stdout: '', stderr: 'Logged in using ChatGPT\n' };
  });
  return {
    run,
    adapter: createCodexConnectionAdapter({ process: { run }, environment: 'isolated' }),
  };
};

describe('Codex connection setup', () => {
  it('parses the captured ANSI-coloured device output and longer code with a fixed destination', () => {
    expect(codexDeviceChallenge(output)).toEqual({
      kind: 'device-code',
      url: 'https://auth.openai.com/codex/device',
      code: 'ABCD-12345',
    });
    expect(codexDeviceChallenge(output.replace('auth.openai.com', 'evil.example'))).toBeUndefined();
  });
  it('uses the same lifecycle without git configuration or pretending to verify an online identity', async () => {
    const { adapter, run } = fixture();
    const report = vi.fn();
    await adapter.setup(signal(), report, noInput);
    expect(report).toHaveBeenCalledWith({
      phase: SetupPhase.AwaitingApproval,
      challenge: codexDeviceChallenge(output),
    });
    expect(report).toHaveBeenLastCalledWith({
      phase: SetupPhase.Verifying,
      detail: 'Checking saved Codex login status.',
    });
    expect(await adapter.check(signal())).toMatchObject({ status: ConnectionStatus.Authenticated });
    expect((await adapter.check(signal())).account).toBeUndefined();
    expect(run.mock.calls.every(([command]) => command === 'codex')).toBe(true);
  });
  it('distinguishes missing, unauthenticated, API key and unsupported statuses without disclosing output', async () => {
    const { adapter, run } = fixture();
    for (const [result, expected] of [
      [{ code: 1, stdout: '', stderr: '', missing: true }, ConnectionStatus.Missing],
      [{ code: 1, stdout: '', stderr: 'Not logged in\n' }, ConnectionStatus.Unauthenticated],
      [
        { code: 0, stdout: '', stderr: 'Logged in using an API key - secret-key\n' },
        ConnectionStatus.Authenticated,
      ],
      [{ code: 0, stdout: '', stderr: 'secret-key unexpected' }, ConnectionStatus.Unknown],
    ] as const) {
      run.mockResolvedValueOnce(result);
      const check = await adapter.check(signal());
      expect(check.status).toBe(expected);
      expect(JSON.stringify(check)).not.toContain('secret-key');
    }
  });
  it('does not start a browser login over environment-managed authentication', async () => {
    const { run } = fixture();
    const adapter = createCodexConnectionAdapter({
      process: { run },
      environment: 'isolated',
      environmentVariables: { OPENAI_API_KEY: 'secret' },
    });
    expect(adapter.description.canConnect).toBe(false);
    await expect(adapter.setup(signal(), vi.fn(), noInput)).rejects.toThrow('environment');
    expect(run).not.toHaveBeenCalled();
  });
  it('bounds discovery and never returns unsupported raw output', async () => {
    const run: CliSetupProcess['run'] = async (_command, _args, signal, report) => {
      report?.('secret unsupported prompt', noStdin);
      await new Promise<void>((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new Error('secret')), { once: true }),
      );
      return { code: 0, stdout: '', stderr: '' };
    };
    const adapter = createCodexConnectionAdapter({
      process: { run },
      environment: 'isolated',
      challengeTimeoutMs: 5,
    });
    await expect(adapter.setup(signal(), vi.fn(), noInput)).rejects.toThrow(
      'supported device-code challenge in time',
    );
  });
});
