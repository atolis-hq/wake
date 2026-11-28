import { mkdir, readFile, writeFile } from 'node:fs/promises';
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
    // Copilot writes a leading comment into this JSON file.
    const config: unknown = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ''));
    if (typeof config !== 'object' || config === null) return undefined;
    const last = 'lastLoggedInUser' in config ? config.lastLoggedInUser : undefined;
    if (typeof last === 'object' && last !== null && 'login' in last)
      return typeof last.login === 'string' ? last.login : undefined;
    return undefined;
  } catch {
    return undefined;
  }
}

/** `copilot config` refuses this key, so it is merged into settings.json directly. */
async function enablePlaintextTokenStorage(home: string) {
  const path = join(home, 'settings.json');
  try {
    let settings: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error();
      settings = parsed as Record<string, unknown>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await mkdir(home, { recursive: true, mode: 0o700 });
    await writeFile(path, JSON.stringify({ ...settings, storeTokenPlaintext: true }, null, 2), {
      mode: 0o600,
    });
  } catch {
    throw new ConnectionSetupError(
      'Could not enable file-based token storage in the Copilot settings. Check the settings file.',
    );
  }
}

export function createCopilotConnectionAdapter(
  options: ProviderSetupOptions & {
    readonly credentialDirectory: string;
    /** For hosts without a system keychain: the operator's Connect action opts in to a file token. */
    readonly plaintextTokenStorage?: boolean;
  },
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
        : options.plaintextTokenStorage
          ? {
              setupDetail:
                'This environment has no system keychain, so connecting stores the Copilot token as a file in the Copilot home, like the other CLI credentials here.',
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
      if (options.plaintextTokenStorage) await enablePlaintextTokenStorage(home);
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
          'Copilot sign-in failed or approval expired. Without a system keychain Copilot cannot save the token; check that the account has Copilot access, then retry.',
      });
    },
  };
}
