import {
  ConnectionSetupError,
  ConnectionStatus,
  SetupInteractionKind,
  type ConnectionSetupAdapter,
} from '../../../connections/index.js';
import {
  anySet,
  checked,
  plain,
  runProviderLogin,
  trustedUrl,
  type ProviderSetupOptions,
} from './support.js';

export const ClaudeConnectionId = 'claude-cli';

const environmentKeys = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'];

/** Claude's sign-in page ends by showing a code that the CLI reads from stdin. */
export function claudeCodeChallenge(raw: string) {
  const output = plain(raw);
  if (!/Paste code here/.test(output)) return undefined;
  const url = /https:\/\/claude\.ai\/oauth\/authorize\?[^\s]+/.exec(output)?.[0];
  const trusted = url && trustedUrl(url, 'claude.ai', '/oauth/authorize');
  return trusted
    ? { kind: SetupInteractionKind.CodeInput, url: trusted, label: 'Authorization code' }
    : undefined;
}

export function createClaudeConnectionAdapter(
  options: ProviderSetupOptions,
): ConnectionSetupAdapter {
  const environmentKey = anySet(options.environmentVariables, environmentKeys);
  return {
    description: {
      id: ClaudeConnectionId,
      label: 'Claude Code',
      environment: options.environment,
      canConnect: !environmentKey,
      recoveryDetail:
        'Saved login status does not verify subscription limits or model access. Those are checked when Claude runs. Resuming a paused runner is a separate action.',
      ...(environmentKey
        ? {
            setupDetail:
              'An API key or token is configured in the environment. Browser sign-in is disabled to avoid mixing authentication methods.',
          }
        : {}),
    },
    async check(signal) {
      try {
        const result = await options.process.run(
          'claude',
          ['auth', 'status', '--json'],
          AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
        );
        if (result.missing)
          return checked(ConnectionStatus.Missing, 'Claude Code is not installed here.');
        const status: unknown = JSON.parse(plain(result.stdout));
        if (typeof status !== 'object' || status === null || !('loggedIn' in status))
          throw new Error('unexpected status');
        if (status.loggedIn === true) {
          const email = 'email' in status && typeof status.email === 'string' ? status.email : '';
          return checked(
            ConnectionStatus.Authenticated,
            'Claude reports a saved login. Subscription limits and model access have not been checked.',
            email.length > 0 && email.length <= 200 ? email : undefined,
          );
        }
        if (status.loggedIn === false)
          return checked(ConnectionStatus.Unauthenticated, 'Claude has no saved login here.');
        throw new Error('unexpected status');
      } catch {
        return checked(
          ConnectionStatus.Unknown,
          'Could not inspect Claude authentication. Check the CLI version and credential access.',
        );
      }
    },
    async setup(signal, report, input) {
      if (environmentKey)
        throw new ConnectionSetupError(
          'An environment key or token is configured. Browser sign-in is disabled to avoid mixing authentication methods.',
        );
      await runProviderLogin({
        provider: 'Claude',
        options,
        command: 'claude',
        args: ['auth', 'login', '--claudeai'],
        environment: { BROWSER: '/bin/true', NO_COLOR: '1' },
        signal,
        report,
        input,
        parse: claudeCodeChallenge,
        failure:
          'Claude sign-in failed. The code may be incomplete, expired or already used; start sign-in again.',
      });
    },
  };
}
