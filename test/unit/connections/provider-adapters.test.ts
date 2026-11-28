import { describe, expect, it, vi } from 'vitest';
import {
  ConnectionStatus,
  SetupPhase,
  type CliSetupProcess,
  type SetupInput,
} from '../../../src/connections/index.js';
import {
  antigravityCodeChallenge,
  createAntigravityConnectionAdapter,
} from '../../../src/execution/infrastructure/connections/antigravity.js';
import {
  claudeCodeChallenge,
  createClaudeConnectionAdapter,
} from '../../../src/execution/infrastructure/connections/claude.js';
import {
  copilotDeviceChallenge,
  copilotLoginRecord,
  createCopilotConnectionAdapter,
} from '../../../src/execution/infrastructure/connections/copilot.js';
import {
  createCursorConnectionAdapter,
  cursorLinkChallenge,
} from '../../../src/execution/infrastructure/connections/cursor.js';

const signal = () => new AbortController().signal;
const claudeOutput =
  "Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?opaque\nPaste code here if prompted > ";
const copilotOutput =
  'To authenticate, visit https://github.com/login/device and enter code ABCD-1234\nWaiting for authorization...\n';
const cursorOutput =
  'Waiting for browser authentication...\nOpen a browser and navigate to this link: https://cursor.com/loginDeepControl?challenge=x&redirectTarget=cli\n';
const agyOutput =
  'Authentication required. Please visit the URL to log in:\n  https://accounts.google.com/o/oauth2/auth?client_id=x&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth\n\nWaiting for authentication (timeout 60s)...\nOr, paste the authorization code here and press Enter: ';

describe('provider challenge parsing pins trusted destinations', () => {
  it('accepts the captured shapes', () => {
    expect(claudeCodeChallenge(claudeOutput)).toMatchObject({
      kind: 'code-input',
      url: 'https://claude.ai/oauth/authorize?opaque',
    });
    expect(copilotDeviceChallenge(copilotOutput)).toEqual({
      kind: 'device-code',
      url: 'https://github.com/login/device',
      code: 'ABCD-1234',
    });
    expect(cursorLinkChallenge(cursorOutput)).toMatchObject({ kind: 'browser-link' });
    expect(antigravityCodeChallenge(agyOutput)).toMatchObject({ kind: 'code-input' });
  });
  it('rejects look-alike hosts, paths, ports, credentials and unfinished prompts', () => {
    expect(claudeCodeChallenge(claudeOutput.replace('claude.ai', 'claude.ai.evil.example'))).toBe(
      undefined,
    );
    expect(claudeCodeChallenge(claudeOutput.replace('https://', 'https://user:p@'))).toBe(
      undefined,
    );
    expect(claudeCodeChallenge(claudeOutput.replace('/oauth/authorize', '/other'))).toBe(undefined);
    expect(claudeCodeChallenge(claudeOutput.replace('Paste code here', 'Nothing'))).toBe(undefined);
    expect(copilotDeviceChallenge(copilotOutput.replace('github.com', 'github.example'))).toBe(
      undefined,
    );
    expect(cursorLinkChallenge(cursorOutput.replace('cursor.com', 'cursor.com:8443'))).toBe(
      undefined,
    );
    expect(cursorLinkChallenge(cursorOutput.replace('redirectTarget=cli', 'x=y'))).toBe(undefined);
    expect(antigravityCodeChallenge(agyOutput.replace('antigravity.google', 'evil.example'))).toBe(
      undefined,
    );
    expect(antigravityCodeChallenge(agyOutput.replace('accounts.google.com', 'a.example'))).toBe(
      undefined,
    );
  });
});

function fixture(
  create: (process: CliSetupProcess) => ReturnType<typeof createClaudeConnectionAdapter>,
  result: Awaited<ReturnType<CliSetupProcess['run']>>,
) {
  const run = vi.fn<CliSetupProcess['run']>(async () => result);
  return { run, adapter: create({ run }) };
}

describe('status checks make only the claims their CLI supports', () => {
  it('maps Claude auth status JSON and never echoes unknown output', async () => {
    const make = (process: CliSetupProcess) =>
      createClaudeConnectionAdapter({ process, environment: 'isolated' });
    const out = (stdout: string, code = 0) => ({ code, stdout, stderr: '' });
    expect(
      await fixture(make, out('{"loggedIn":true,"email":"a@example.com"}')).adapter.check(signal()),
    ).toMatchObject({ status: ConnectionStatus.Authenticated, account: 'a@example.com' });
    expect((await fixture(make, out('{"loggedIn":false}')).adapter.check(signal())).status).toBe(
      ConnectionStatus.Unauthenticated,
    );
    const unknown = await fixture(make, out('secret-token not json')).adapter.check(signal());
    expect(unknown.status).toBe(ConnectionStatus.Unknown);
    expect(JSON.stringify(unknown)).not.toContain('secret-token');
    expect(
      (
        await fixture(make, { code: 1, stdout: '', stderr: '', missing: true }).adapter.check(
          signal(),
        )
      ).status,
    ).toBe(ConnectionStatus.Missing);
  });
  it('maps Cursor and Antigravity status text', async () => {
    const cursor = (process: CliSetupProcess) =>
      createCursorConnectionAdapter({ process, environment: 'isolated' });
    expect(
      (
        await fixture(cursor, { code: 0, stdout: 'Not logged in\n', stderr: '' }).adapter.check(
          signal(),
        )
      ).status,
    ).toBe(ConnectionStatus.Unauthenticated);
    expect(
      await fixture(cursor, {
        code: 0,
        stdout: '\u2713 Logged in as a@example.com\n',
        stderr: '',
      }).adapter.check(signal()),
    ).toMatchObject({ status: ConnectionStatus.Authenticated, account: 'a@example.com' });
    expect(
      (
        await fixture(cursor, { code: 0, stdout: 'secret mystery\n', stderr: '' }).adapter.check(
          signal(),
        )
      ).status,
    ).toBe(ConnectionStatus.Unknown);
    const agy = (process: CliSetupProcess) =>
      createAntigravityConnectionAdapter({ process, environment: 'isolated' });
    expect(
      (
        await fixture(agy, {
          code: 1,
          stdout: '',
          stderr: 'Error: Please sign in to view',
        }).adapter.check(signal())
      ).status,
    ).toBe(ConnectionStatus.Unauthenticated);
    expect(
      (await fixture(agy, { code: 1, stdout: '', stderr: 'network down' }).adapter.check(signal()))
        .status,
    ).toBe(ConnectionStatus.Unknown);
    expect(
      (await fixture(agy, { code: 0, stdout: 'models', stderr: '' }).adapter.check(signal()))
        .status,
    ).toBe(ConnectionStatus.Authenticated);
  });
  it('reads only the signed-in user name from the Copilot login record', () => {
    expect(copilotLoginRecord('{"lastLoggedInUser":{"login":"octo","token":"secret"}}')).toBe(
      'octo',
    );
    expect(copilotLoginRecord('// User settings.\n{"lastLoggedInUser":{"login":"octo"}}')).toBe(
      'octo',
    );
    expect(copilotLoginRecord('{"lastLoggedInUser":{}}')).toBeUndefined();
    expect(copilotLoginRecord('not json')).toBeUndefined();
  });
  it('treats an absent Copilot record as signed out and a token in the environment as managed', async () => {
    const adapter = createCopilotConnectionAdapter({
      process: { run: vi.fn() },
      environment: 'isolated',
      credentialDirectory: '/nonexistent/copilot-home',
    });
    expect((await adapter.check(signal())).status).toBe(ConnectionStatus.Unauthenticated);
    const managed = createCopilotConnectionAdapter({
      process: { run: vi.fn() },
      environment: 'isolated',
      credentialDirectory: '/nonexistent',
      environmentVariables: { GH_TOKEN: 'secret' },
    });
    expect(managed.description.canConnect).toBe(false);
    await expect(managed.setup(signal(), vi.fn(), never)).rejects.toThrow('token');
  });
});

const never: SetupInput = { receive: () => new Promise<string>(() => {}) };

describe('login relay', () => {
  it('writes the submitted code to the CLI stdin and reports verification', async () => {
    const writes: string[] = [];
    const run: CliSetupProcess['run'] = async (_command, _args, _signal, output) => {
      output?.(claudeOutput, { writeLine: (line) => writes.push(line) });
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { code: 0, stdout: '', stderr: '' };
    };
    const adapter = createClaudeConnectionAdapter({ process: { run }, environment: 'isolated' });
    const report = vi.fn();
    await adapter.setup(signal(), report, { receive: async () => 'pasted#code' });
    expect(writes).toEqual(['pasted#code']);
    expect(report).toHaveBeenLastCalledWith({
      phase: SetupPhase.Verifying,
      detail: 'Checking saved Claude login.',
    });
  });
  it('fails with a fixed message that does not include CLI output', async () => {
    const run: CliSetupProcess['run'] = async (_c, _a, _s, output) => {
      output?.(claudeOutput, { writeLine: () => undefined });
      return { code: 1, stdout: 'secret-code-echo', stderr: 'secret-code-echo' };
    };
    const adapter = createClaudeConnectionAdapter({ process: { run }, environment: 'isolated' });
    const error = await adapter.setup(signal(), vi.fn(), never).catch((reason: unknown) => reason);
    expect(String((error as Error).message)).not.toContain('secret');
    expect((error as Error).message).toContain('start sign-in again');
  });
  it('disables Claude browser sign-in when an environment credential is present', async () => {
    const adapter = createClaudeConnectionAdapter({
      process: { run: vi.fn() },
      environment: 'isolated',
      environmentVariables: { ANTHROPIC_API_KEY: 'secret' },
    });
    expect(adapter.description.canConnect).toBe(false);
    await expect(adapter.setup(signal(), vi.fn(), never)).rejects.toThrow('environment');
  });
});
