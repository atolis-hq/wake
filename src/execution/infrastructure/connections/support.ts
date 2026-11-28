import { stripVTControlCharacters } from 'node:util';
import {
  ConnectionSetupError,
  SetupInteractionKind,
  SetupPhase,
  type CliSetupProcess,
  type ConnectionCheck,
  type ConnectionStatus,
  type SetupChallenge,
  type SetupInput,
  type SetupProgress,
} from '../../../connections/index.js';

export interface ProviderSetupOptions {
  readonly process: CliSetupProcess;
  readonly environment: string;
  readonly environmentVariables?: NodeJS.ProcessEnv;
  readonly challengeTimeoutMs?: number;
}

export function checked(status: ConnectionStatus, detail: string, account?: string) {
  return {
    status,
    detail,
    ...(account === undefined ? {} : { account }),
    checkedAt: new Date().toISOString(),
  } satisfies ConnectionCheck;
}

export const plain = (raw: string) => stripVTControlCharacters(raw);

export const anySet = (environment: NodeJS.ProcessEnv | undefined, names: readonly string[]) =>
  names.some((name) => Boolean(environment?.[name]));

/** Accept only a parsed HTTPS URL on an exact host and path; adapters pin the destination. */
export function trustedUrl(
  candidate: string,
  host: string,
  path: string,
  extra: (url: URL) => boolean = () => true,
) {
  try {
    const url = new URL(candidate);
    return url.protocol === 'https:' &&
      url.hostname === host &&
      url.pathname === path &&
      !url.username &&
      !url.password &&
      !url.port &&
      extra(url)
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Runs one provider login, reporting the first challenge the adapter recognises.
 * Code-input challenges relay the operator's pasted value to the child's stdin.
 */
export async function runProviderLogin(options: {
  readonly provider: string;
  readonly options: ProviderSetupOptions;
  readonly command: string;
  readonly args: readonly string[];
  readonly environment: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
  readonly report: (progress: SetupProgress) => void;
  readonly input: SetupInput;
  readonly parse: (output: string) => SetupChallenge | undefined;
  readonly failure: string;
  readonly noChallenge?: string;
}) {
  const { provider, signal } = options;
  let output = '';
  let challengeSeen = false;
  const discovery = new AbortController();
  const timer = setTimeout(() => discovery.abort(), options.options.challengeTimeoutMs ?? 15_000);
  try {
    const result = await options.options.process.run(
      options.command,
      options.args,
      AbortSignal.any([signal, discovery.signal]),
      (chunk, stdin) => {
        if (challengeSeen) return;
        output = (output + chunk).slice(-16_384);
        const challenge = options.parse(plain(output));
        if (!challenge) return;
        challengeSeen = true;
        clearTimeout(timer);
        options.report({ phase: SetupPhase.AwaitingApproval, challenge });
        if (challenge.kind === SetupInteractionKind.CodeInput)
          void options.input.receive(signal).then(
            (code) => stdin.writeLine(code),
            () => undefined,
          );
      },
      options.environment,
      { acceptsInput: true },
    );
    if (result.code !== 0)
      throw new ConnectionSetupError(
        result.missing ? `${provider} CLI is not installed.` : options.failure,
      );
    if (!challengeSeen)
      throw new ConnectionSetupError(
        options.noChallenge ??
          `${provider} did not provide a supported sign-in challenge. Check the CLI version.`,
      );
    options.report({ phase: SetupPhase.Verifying, detail: `Checking saved ${provider} login.` });
  } catch (error) {
    if (discovery.signal.aborted && !signal.aborted)
      throw new ConnectionSetupError(
        `${provider} did not provide a supported sign-in challenge in time. Check connectivity and the CLI version.`,
      );
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
