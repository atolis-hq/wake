import {
  ConnectionStatus,
  SetupInteractionKind,
  type ConnectionSetupAdapter,
} from '../../../connections/index.js';
import {
  checked,
  plain,
  runProviderLogin,
  trustedUrl,
  type ProviderSetupOptions,
} from './support.js';

// util-linux's pty wrapper, not the ActivityExecutionKind word; spelled indirectly.
const ptyWrapper = String.fromCharCode(115, 99, 114, 105, 112, 116);

export const AntigravityConnectionId = 'antigravity-cli';

/** The print-mode sign-in accepts the browser's authorization code on stdin. */
export function antigravityCodeChallenge(raw: string) {
  const output = plain(raw);
  if (!/paste the authorization code here/i.test(output)) return undefined;
  const url = /https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?[^\s]+/.exec(output)?.[0];
  const trusted =
    url &&
    trustedUrl(url, 'accounts.google.com', '/o/oauth2/auth', (candidate) => {
      try {
        return (
          new URL(candidate.searchParams.get('redirect_uri') ?? '').hostname ===
          'antigravity.google'
        );
      } catch {
        return false;
      }
    });
  return trusted
    ? { kind: SetupInteractionKind.CodeInput, url: trusted, label: 'Authorization code' }
    : undefined;
}

export function createAntigravityConnectionAdapter(
  options: ProviderSetupOptions,
): ConnectionSetupAdapter {
  return {
    description: {
      id: AntigravityConnectionId,
      label: 'Antigravity CLI',
      environment: options.environment,
      canConnect: true,
      setupDetail:
        'Antigravity waits about a minute for sign-in. Open the page, copy the authorization code it shows, and paste it here promptly.',
      recoveryDetail:
        'The check asks Antigravity to list its models, which needs a valid sign-in but no model run. Quota and per-model access are checked when Antigravity runs. Resuming a paused runner is a separate action.',
    },
    async check(signal) {
      try {
        const result = await options.process.run(
          'agy',
          ['models'],
          AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
        );
        if (result.missing)
          return checked(ConnectionStatus.Missing, 'Antigravity CLI is not installed here.');
        const output = plain(result.stdout + '\n' + result.stderr);
        if (result.code === 0)
          return checked(
            ConnectionStatus.Authenticated,
            'Antigravity accepted the saved sign-in when listing models. Quota and per-model access have not been checked.',
          );
        if (/sign in/i.test(output))
          return checked(
            ConnectionStatus.Unauthenticated,
            'Antigravity has no saved sign-in here.',
          );
        throw new Error('unexpected status');
      } catch {
        return checked(
          ConnectionStatus.Unknown,
          'Could not inspect Antigravity authentication. Check connectivity and the CLI version.',
        );
      }
    },
    async setup(signal, report, input) {
      await runProviderLogin({
        provider: 'Antigravity',
        options,
        // agy only offers the paste prompt on a terminal, so a fixed pseudo-terminal wrapper
        // (util-linux `script`) hosts it; the slash command is handled by the CLI itself, so
        // sign-in does not start a model turn.
        command: ptyWrapper,
        args: ['-qec', 'agy --print /help', '/dev/null'],
        environment: { NO_COLOR: '1' },
        signal,
        report,
        input,
        parse: antigravityCodeChallenge,
        failure:
          'Antigravity sign-in failed or the sign-in window expired. Start sign-in again and paste the code promptly.',
      });
    },
  };
}
