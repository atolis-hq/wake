import { stripVTControlCharacters } from 'node:util';
import {
  ConnectionSetupError,
  ConnectionStatus,
  SetupInteractionKind,
  SetupPhase,
  type CliSetupProcess,
  type ConnectionCheck,
  type ConnectionSetupAdapter,
} from '../../../connections/index.js';

export const CodexConnectionId = 'codex-cli';

/** Keep the destination allowlist and CLI-specific parsing at the provider boundary. */
export function codexDeviceChallenge(raw: string) {
  const output = stripVTControlCharacters(raw);
  const code = /Enter this one-time code[^\n]*\n\s*([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/.exec(output)?.[1];
  return code && output.includes('https://auth.openai.com/codex/device')
    ? { kind: SetupInteractionKind.DeviceCode, url: 'https://auth.openai.com/codex/device', code }
    : undefined;
}

interface SetupOptions {
  readonly process: CliSetupProcess;
  readonly environment: string;
  readonly environmentVariables?: NodeJS.ProcessEnv;
  readonly challengeTimeoutMs?: number;
}

export function createCodexConnectionAdapter(options: SetupOptions): ConnectionSetupAdapter {
  return new CodexConnectionAdapter(options);
}

class CodexConnectionAdapter implements ConnectionSetupAdapter {
  private readonly environmentKey: boolean;

  constructor(private readonly options: SetupOptions) {
    this.environmentKey = Boolean(
      options.environmentVariables?.OPENAI_API_KEY ||
      options.environmentVariables?.CODEX_API_KEY ||
      options.environmentVariables?.CODEX_ACCESS_TOKEN,
    );
  }

  private checked(status: ConnectionStatus, detail: string): ConnectionCheck {
    return { status, detail, checkedAt: new Date().toISOString() };
  }

  get description(): ConnectionSetupAdapter['description'] {
    return {
      id: CodexConnectionId,
      label: 'Codex CLI',
      environment: this.options.environment,
      canConnect: !this.environmentKey,
      recoveryDetail:
        'Saved login status does not verify account validity, subscription or model access. Those are checked when Codex runs. Resuming a paused runner is a separate action.',
      ...(this.environmentKey
        ? {
            setupDetail:
              'An API key or access token is configured in the environment. Browser setup is disabled to avoid mixing authentication methods.',
          }
        : {}),
    };
  }

  async check(signal: AbortSignal) {
    try {
      const result = await this.options.process.run(
        'codex',
        ['login', 'status'],
        AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      );
      if (result.missing)
        return this.checked(
          ConnectionStatus.Missing,
          'Codex CLI is not installed in this environment.',
        );
      const output = stripVTControlCharacters(result.stdout + '\n' + result.stderr).trim();
      if (result.code === 0 && /(?:^|\n)Logged in using ChatGPT\s*$/.test(output))
        return this.checked(
          ConnectionStatus.Authenticated,
          'Codex reports saved ChatGPT authentication. Account validity and model access have not been checked.',
        );
      if (result.code === 0 && /(?:^|\n)Logged in using an API key(?:\s|$)/.test(output))
        return this.checked(
          ConnectionStatus.Authenticated,
          'Codex reports API key authentication. Key validity and model access have not been checked.',
        );
      if (result.code !== 0 && /(?:^|\n)Not logged in\s*$/.test(output))
        return this.checked(
          ConnectionStatus.Unauthenticated,
          'Codex has no saved login in this environment.',
        );
      return this.checked(
        ConnectionStatus.Unknown,
        'Could not inspect Codex authentication. Check CLI version and credential access.',
      );
    } catch {
      return this.checked(
        ConnectionStatus.Unknown,
        'Codex authentication inspection was interrupted or unavailable.',
      );
    }
  }

  async setup(signal: AbortSignal, report: Parameters<ConnectionSetupAdapter['setup']>[1]) {
    if (this.environmentKey)
      throw new ConnectionSetupError(
        'An environment key or token is configured. Browser setup is disabled to avoid mixing authentication methods.',
      );
    let output = '';
    let challengeSeen = false;
    const discovery = new AbortController();
    const timer = setTimeout(() => discovery.abort(), this.options.challengeTimeoutMs ?? 15_000);
    try {
      const result = await this.options.process.run(
        'codex',
        ['login', '--device-auth'],
        AbortSignal.any([signal, discovery.signal]),
        (chunk) => {
          output = (output + chunk).slice(-16_384);
          const challenge = codexDeviceChallenge(output);
          if (challenge && !challengeSeen) {
            challengeSeen = true;
            clearTimeout(timer);
            report({ phase: SetupPhase.AwaitingApproval, challenge });
          }
        },
        { BROWSER: '/bin/true', NO_COLOR: '1' },
      );
      if (result.code !== 0)
        throw new ConnectionSetupError(
          result.missing
            ? 'Codex CLI is not installed.'
            : 'Codex login failed or approval expired. Check whether device-code login is enabled for your account, then retry.',
        );
      if (!challengeSeen)
        throw new ConnectionSetupError(
          'Codex did not provide a supported device-code challenge. Check the CLI version.',
        );
      report({ phase: SetupPhase.Verifying, detail: 'Checking saved Codex login status.' });
    } catch (error) {
      if (discovery.signal.aborted && !signal.aborted)
        throw new ConnectionSetupError(
          'Codex did not provide a supported device-code challenge in time. Check connectivity and the CLI version.',
        );
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
