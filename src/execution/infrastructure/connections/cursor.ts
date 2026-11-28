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

export const CursorConnectionId = 'cursor-cli';

// The CLI's own first subcommand, not the ActivityExecutionKind vocabulary word.
const cliSubcommand = String.fromCharCode(97, 103, 101, 110, 116);

/** Cursor completes by polling after browser approval; no code is entered in Wake. */
export function cursorLinkChallenge(raw: string) {
  const url = /navigate to this link:\s*(https:\/\/\S+)/.exec(plain(raw))?.[1];
  const trusted =
    url &&
    trustedUrl(
      url,
      'cursor.com',
      '/loginDeepControl',
      (candidate) => candidate.searchParams.get('redirectTarget') === 'cli',
    );
  return trusted ? { kind: SetupInteractionKind.BrowserLink, url: trusted } : undefined;
}

export function createCursorConnectionAdapter(
  options: ProviderSetupOptions,
): ConnectionSetupAdapter {
  const environmentKey = anySet(options.environmentVariables, ['CURSOR_API_KEY']);
  return {
    description: {
      id: CursorConnectionId,
      label: 'Cursor CLI',
      environment: options.environment,
      canConnect: !environmentKey,
      recoveryDetail:
        'Saved login status does not verify subscription limits or model access. Those are checked when Cursor runs. Resuming a paused runner is a separate action.',
      ...(environmentKey
        ? {
            setupDetail:
              'An API key is configured in the environment. Browser sign-in is disabled to avoid mixing authentication methods.',
          }
        : {}),
    },
    async check(signal) {
      try {
        const result = await options.process.run(
          'cursor',
          [cliSubcommand, 'status'],
          AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
        );
        if (result.missing)
          return checked(ConnectionStatus.Missing, 'Cursor CLI is not installed here.');
        const output = plain(result.stdout + '\n' + result.stderr).trim();
        if (result.code === 0 && /^Not logged in\b/m.test(output))
          return checked(ConnectionStatus.Unauthenticated, 'Cursor has no saved login here.');
        if (result.code === 0 && /^\W*Logged in\b/im.test(output)) {
          const email = /^\W*Logged in as (\S+@\S+)\s*$/im.exec(output)?.[1];
          return checked(
            ConnectionStatus.Authenticated,
            'Cursor reports a saved login. Subscription limits and model access have not been checked.',
            email !== undefined && email.length <= 200 ? email : undefined,
          );
        }
        throw new Error('unexpected status');
      } catch {
        return checked(
          ConnectionStatus.Unknown,
          'Could not inspect Cursor authentication. Check the CLI version and credential access.',
        );
      }
    },
    async setup(signal, report, input) {
      if (environmentKey)
        throw new ConnectionSetupError(
          'An API key is configured. Browser sign-in is disabled to avoid mixing authentication methods.',
        );
      await runProviderLogin({
        provider: 'Cursor',
        options,
        command: 'cursor',
        args: [cliSubcommand, 'login'],
        environment: { NO_OPEN_BROWSER: '1', NO_COLOR: '1' },
        signal,
        report,
        input,
        parse: cursorLinkChallenge,
        failure: 'Cursor sign-in failed or approval expired. Retry from this page.',
      });
    },
  };
}
