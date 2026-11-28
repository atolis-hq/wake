import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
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

export const CopilotConnectionId = 'copilot-cli';

const environmentKeys = ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'];

export function copilotDeviceChallenge(raw: string) {
  const match =
    /visit (https:\/\/github\.com\/login\/device) and enter code ([A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(
      plain(raw),
    );
  const url = match?.[1] && trustedUrl(match[1], 'github.com', '/login/device');
  return url && match?.[2]
    ? { kind: SetupInteractionKind.DeviceCode, url, code: match[2] }
    : undefined;
}

/** Copilot has no status command; its non-secret login record names the signed-in user. */
export function copilotLoginRecord(raw: string) {
  try {
    const config: unknown = JSON.parse(raw);
    if (typeof config !== 'object' || config === null) return undefined;
    const last = 'lastLoggedInUser' in config ? config.lastLoggedInUser : undefined;
    if (typeof last === 'object' && last !== null && 'login' in last)
      return typeof last.login === 'string' ? last.login : undefined;
    return undefined;
  } catch {
    return undefined;
  }
}

export function createCopilotConnectionAdapter(
  options: ProviderSetupOptions & { readonly credentialDirectory: string },
): ConnectionSetupAdapter {
  const environmentKey = anySet(options.environmentVariables, environmentKeys);
  const home = options.credentialDirectory;
  return {
    description: {
      id: CopilotConnectionId,
      label: 'GitHub Copilot CLI',
      environment: options.environment,
      canConnect: !environmentKey,
      recoveryDetail:
        'Copilot has no login status command. Wake reads its saved login record and does not verify the subscription or model access. Those are checked when Copilot runs. Resuming a paused runner is a separate action.',
      ...(environmentKey
        ? {
            setupDetail:
              'A GitHub token is configured in the environment and takes precedence over saved Copilot logins. Device sign-in is disabled to avoid mixing authentication methods.',
          }
        : {}),
    },
    async check() {
      if (environmentKey)
        return checked(
          ConnectionStatus.Authenticated,
          'A GitHub token in the environment is used by Copilot. Its validity and Copilot entitlement have not been checked.',
        );
      try {
        const login = copilotLoginRecord(await readFile(join(home, 'config.json'), 'utf8'));
        return login
          ? checked(
              ConnectionStatus.Authenticated,
              'Copilot has a saved login. Subscription and model access have not been checked.',
              login,
            )
          : checked(ConnectionStatus.Unauthenticated, 'Copilot has no saved login here.');
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? checked(ConnectionStatus.Unauthenticated, 'Copilot has no saved login here.')
          : checked(ConnectionStatus.Unknown, 'Could not read the saved Copilot login record.');
      }
    },
    async setup(signal, report, input) {
      if (environmentKey)
        throw new ConnectionSetupError(
          'A GitHub token is configured. Device sign-in is disabled to avoid mixing authentication methods.',
        );
      await runProviderLogin({
        provider: 'Copilot',
        options,
        command: 'copilot',
        args: ['login', '--device-code'],
        environment: { BROWSER: '/bin/true', NO_COLOR: '1' },
        signal,
        report,
        input,
        parse: copilotDeviceChallenge,
        failure:
          'Copilot sign-in failed or approval expired. Check that the account has Copilot access, then retry.',
      });
    },
  };
}
