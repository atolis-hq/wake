import { z } from 'zod';
import {
  ConnectionSetupError,
  ConnectionStatus,
  SetupInteractionKind,
  SetupPhase,
  type CliSetupProcess,
  type ConnectionCheck,
  type ConnectionSetupAdapter,
} from '../../../connections/index.js';

export const GitHubConnectionId = 'github-cli';

const identitySchema = z.object({ login: z.string().min(1), id: z.number().int().positive() });
const statusSchema = z.object({
  hosts: z.record(
    z.string(),
    z.array(
      z.object({
        active: z.boolean(),
        state: z.string(),
      }),
    ),
  ),
});

/** Output is deliberately not retained in public state, even on parse failure. */
export function githubDeviceChallenge(output: string) {
  const code = /one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(output)?.[1];
  return code !== undefined && output.includes('https://github.com/login/device')
    ? { kind: SetupInteractionKind.DeviceCode, url: 'https://github.com/login/device', code }
    : undefined;
}

interface SetupOptions {
  readonly process: CliSetupProcess;
  readonly environment: string;
  readonly environmentVariables?: NodeJS.ProcessEnv;
  readonly now?: () => string;
  readonly challengeTimeoutMs?: number;
}

export function createConnectionAdapter(options: SetupOptions): ConnectionSetupAdapter {
  return new GitHubConnectionAdapter(options);
}

class GitHubConnectionAdapter implements ConnectionSetupAdapter {
  private readonly environmentToken: boolean;

  constructor(private readonly options: SetupOptions) {
    this.environmentToken = Boolean(
      options.environmentVariables?.GH_TOKEN || options.environmentVariables?.GITHUB_TOKEN,
    );
  }

  get description(): ConnectionSetupAdapter['description'] {
    return {
      id: GitHubConnectionId,
      label: 'GitHub CLI',
      environment: this.options.environment,
      canConnect: !this.environmentToken,
      recoveryDetail:
        'GitHub integrations that loaded credentials at startup may need a Wake restart after reconnecting. Resuming a paused runner is a separate action.',
      ...(this.environmentToken
        ? {
            setupDetail:
              'An environment token controls GitHub authentication. Update it in Wake’s execution environment; browser login cannot replace it.',
          }
        : {}),
    };
  }

  private checked(status: ConnectionStatus, detail: string, account?: string): ConnectionCheck {
    return {
      status,
      detail,
      checkedAt: this.options.now?.() ?? new Date().toISOString(),
      ...(account === undefined ? {} : { account }),
    };
  }

  private run(command: string, args: readonly string[], signal: AbortSignal) {
    return this.options.process.run(
      command,
      args,
      AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    );
  }

  private async requireSuccess(
    command: string,
    args: readonly string[],
    signal: AbortSignal,
    message: string,
  ) {
    const result = await this.run(command, args, signal);
    if (result.code !== 0) throw new ConnectionSetupError(message);
    return result.stdout;
  }

  async check(signal: AbortSignal) {
    try {
      const status = await this.run(
        'gh',
        ['auth', 'status', '--active', '--hostname', 'github.com', '--json', 'hosts'],
        signal,
      );
      if (status.missing)
        return this.checked(
          ConnectionStatus.Missing,
          'GitHub CLI is not installed in this environment.',
        );
      const parsed = statusSchema.safeParse(safeJson(status.stdout));
      if (!parsed.success)
        return this.checked(
          ConnectionStatus.Unknown,
          'Could not inspect GitHub authentication. Check CLI version and connectivity.',
        );
      const active = parsed.data.hosts['github.com']?.find((host) => host.active);
      if (!active)
        return this.checked(
          ConnectionStatus.Unauthenticated,
          'GitHub authentication is missing or invalid.',
        );
      const user = await this.run('gh', ['api', 'user'], signal);
      const identity = identitySchema.safeParse(safeJson(user.stdout));
      if (user.code !== 0 && /HTTP 401\b/.test(user.stderr))
        return this.checked(
          ConnectionStatus.Unauthenticated,
          'GitHub credentials were rejected. Reconnect to sign in again.',
        );
      if (user.code !== 0 || !identity.success || active.state !== 'success')
        return this.checked(
          ConnectionStatus.Unknown,
          'Could not verify the effective GitHub account. Check connectivity and credential access.',
        );
      return this.checked(
        ConnectionStatus.Authenticated,
        'GitHub identity verified. Repository access and integration credentials are checked separately.',
        identity.data.login,
      );
    } catch {
      return this.checked(
        ConnectionStatus.Unknown,
        'GitHub verification was interrupted or unavailable.',
      );
    }
  }

  async setup(signal: AbortSignal, report: Parameters<ConnectionSetupAdapter['setup']>[1]) {
    if (this.environmentToken)
      throw new ConnectionSetupError('An environment token overrides saved GitHub credentials.');
    await this.login(signal, report);
    report({ phase: SetupPhase.Configuring, detail: 'Configuring git credentials and author.' });
    await this.requireSuccess(
      'gh',
      ['auth', 'setup-git', '--hostname', 'github.com'],
      signal,
      'Login completed, but git credential setup failed. Check the connection and retry setup.',
    );
    const rawIdentity = await this.requireSuccess(
      'gh',
      ['api', 'user'],
      signal,
      'Login completed, but GitHub identity could not be verified.',
    );
    const identity = identitySchema.safeParse(safeJson(rawIdentity));
    if (!identity.success)
      throw new ConnectionSetupError('GitHub returned an unsupported account identity.');
    await this.requireSuccess(
      'git',
      ['config', '--global', 'user.name', identity.data.login],
      signal,
      'Login completed, but git author configuration failed.',
    );
    await this.requireSuccess(
      'git',
      [
        'config',
        '--global',
        'user.email',
        `${identity.data.id}+${identity.data.login}@users.noreply.github.com`,
      ],
      signal,
      'Login completed, but git email configuration failed.',
    );
    report({ phase: SetupPhase.Verifying });
  }

  private async login(signal: AbortSignal, report: Parameters<ConnectionSetupAdapter['setup']>[1]) {
    let output = '';
    let challengeSeen = false;
    const discovery = new AbortController();
    const timer = setTimeout(() => discovery.abort(), this.options.challengeTimeoutMs ?? 15_000);
    try {
      const result = await this.options.process.run(
        'gh',
        ['auth', 'login', '--hostname', 'github.com', '--web', '--skip-ssh-key'],
        AbortSignal.any([signal, discovery.signal]),
        (chunk) => {
          output = (output + chunk).slice(-16_384);
          const challenge = githubDeviceChallenge(output);
          if (challenge && !challengeSeen) {
            challengeSeen = true;
            clearTimeout(timer);
            report({ phase: SetupPhase.AwaitingApproval, challenge });
          }
        },
        { GH_PROMPT_DISABLED: '1', GH_BROWSER: '/bin/true', BROWSER: '/bin/true', NO_COLOR: '1' },
      );
      if (result.code !== 0)
        throw new ConnectionSetupError(
          result.missing
            ? 'GitHub CLI is not installed.'
            : 'GitHub login failed or approval expired. Retry the connection.',
        );
      if (!challengeSeen)
        throw new ConnectionSetupError(
          'GitHub CLI did not provide a supported device-code challenge. Check the CLI version.',
        );
    } catch (error) {
      if (discovery.signal.aborted && !signal.aborted)
        throw new ConnectionSetupError(
          'GitHub CLI did not provide a supported device-code challenge in time. Check connectivity and the CLI version.',
        );
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}
