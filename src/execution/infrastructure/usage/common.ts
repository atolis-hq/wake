import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  RunnerUsageState,
  RunnerUsageUnavailableReason,
  type RunnerUsageBalance,
  type RunnerUsageDetail,
  type RunnerUsageReading,
  type RunnerUsageWindow,
} from '../../contracts/runner-usage.js';
import {
  asIsoTime,
  asNumber,
  asRecord,
  readJsonFile,
  unavailable,
  type JsonFile,
  type UnavailableReading,
  type UsageGateway,
} from './gateway.js';

export interface UsageReaderOptions {
  readonly environment: NodeJS.ProcessEnv;
  readonly gateway: UsageGateway;
  readonly now?: () => number;
}

export const Reason = RunnerUsageUnavailableReason;

export const anySet = (environment: NodeJS.ProcessEnv, names: readonly string[]) =>
  names.some((name) => Boolean(environment[name]));

/** Homes resolve exactly as Connections setup does, so readers see what setup wrote. */
export function resolveUsageHomes(environment: NodeJS.ProcessEnv) {
  const home = environment.HOME ?? homedir();
  const config = environment.XDG_CONFIG_HOME || join(home, '.config');
  return {
    claude: resolve(environment.CLAUDE_CONFIG_DIR || join(home, '.claude')),
    codex: resolve(environment.CODEX_HOME || join(home, '.codex')),
    copilot: resolve(environment.COPILOT_HOME || join(home, '.copilot')),
    cursor: resolve(join(config, 'cursor')),
  };
}

export const available = (parts: {
  readonly plan?: string | undefined;
  readonly windows?: RunnerUsageWindow[];
  readonly balances?: RunnerUsageBalance[];
  readonly details?: RunnerUsageDetail[];
}): RunnerUsageReading => ({
  state: RunnerUsageState.Available,
  ...(parts.plan ? { plan: parts.plan } : {}),
  windows: parts.windows ?? [],
  balances: parts.balances ?? [],
  details: parts.details ?? [],
});

export function windowFrom(
  label: string,
  used: unknown,
  resetsAt: unknown,
  windowSeconds?: unknown,
): RunnerUsageWindow | undefined {
  const percentUsed = asNumber(used);
  if (percentUsed === undefined || percentUsed < 0 || percentUsed > 100) return undefined;
  const reset = asIsoTime(resetsAt);
  const seconds = asNumber(windowSeconds);
  return {
    label,
    percentUsed,
    ...(reset ? { resetsAt: reset } : {}),
    ...(seconds && seconds > 0 ? { windowSeconds: seconds } : {}),
  };
}

export const titleCase = (value: string) =>
  value.replace(/[-_]+/g, ' ').replace(/^\w/, (letter) => letter.toUpperCase());

export function expiredAt(expiresAtMs: number | undefined, now: number) {
  return expiresAtMs !== undefined && expiresAtMs <= now
    ? unavailable(Reason.Expired, new Date(expiresAtMs).toISOString())
    : undefined;
}

export function jwtExpiryMs(token: string): number | undefined {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as unknown;
    const exp = asNumber(asRecord(payload)?.exp);
    return exp === undefined ? undefined : exp * 1000;
  } catch {
    return undefined;
  }
}

export type LoadedCredential<T> =
  | { readonly ok: true; readonly token: string; readonly extra: T }
  | { readonly ok: false; readonly reading: UnavailableReading };

/** Maps a credential file to a token; absence and unreadable files get distinct states. */
export async function loadCredential<T>(
  path: string,
  pick: (value: unknown) => { readonly token: string | undefined; readonly extra: T } | undefined,
): Promise<LoadedCredential<T>> {
  const file: JsonFile = await readJsonFile(path);
  if (file.kind === 'missing') return { ok: false, reading: unavailable(Reason.NotConnected) };
  if (file.kind === 'file-error') return { ok: false, reading: unavailable(Reason.Unavailable) };
  const picked = pick(file.value);
  return picked?.token
    ? { ok: true, token: picked.token, extra: picked.extra }
    : { ok: false, reading: unavailable(Reason.NotConnected) };
}
