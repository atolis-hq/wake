import { defineClosedVocabulary, type ValueOf } from '../../kernel/index.js';

export const RunnerUsageState = defineClosedVocabulary({
  Available: 'usage-available',
  Unavailable: 'usage-unavailable',
} as const);

export type RunnerUsageState = ValueOf<typeof RunnerUsageState>;

/** Why a reading could not be produced. A missing reading is never a zero. */
export const RunnerUsageUnavailableReason = defineClosedVocabulary({
  NotConnected: 'not-connected',
  Expired: 'expired',
  Rejected: 'rejected',
  RateLimited: 'rate-limited',
  Unsupported: 'unsupported',
  Unavailable: 'unreadable',
} as const);

export type RunnerUsageUnavailableReason = ValueOf<typeof RunnerUsageUnavailableReason>;

export interface RunnerUsageWindow {
  readonly label: string;
  readonly percentUsed: number;
  readonly resetsAt?: string;
  /** Reported by the provider only; never assumed. */
  readonly windowSeconds?: number;
}

export interface RunnerUsageBalance {
  readonly label: string;
  readonly unit: string;
  readonly used?: number;
  readonly remaining?: number;
  readonly limit?: number;
  readonly resetsAt?: string;
}

export interface RunnerUsageDetail {
  readonly label: string;
  readonly value: string;
}

export interface RunnerUsageAvailable {
  readonly state: typeof RunnerUsageState.Available;
  readonly connectionId: string;
  readonly readAt: string;
  readonly plan?: string;
  readonly windows: readonly RunnerUsageWindow[];
  readonly balances: readonly RunnerUsageBalance[];
  readonly details: readonly RunnerUsageDetail[];
}

export interface RunnerUsageUnavailable {
  readonly state: typeof RunnerUsageState.Unavailable;
  readonly connectionId: string;
  readonly readAt: string;
  readonly reason: RunnerUsageUnavailableReason;
  /** Fixed explanatory text; never provider output. */
  readonly detail: string;
  /** Token expiry (expired) or back-off end (rate-limited). */
  readonly until?: string;
}

export type RunnerUsageReport = RunnerUsageAvailable | RunnerUsageUnavailable;

/** What a reader produces; the service stamps connection and time. */
export type RunnerUsageReading =
  | Omit<RunnerUsageAvailable, 'connectionId' | 'readAt'>
  | Omit<RunnerUsageUnavailable, 'connectionId' | 'readAt'>;

/** Port: one reader per provider, reading live observations (never journalled). */
export interface RunnerUsageReader {
  readonly connectionId: string;
  read(signal: AbortSignal): Promise<RunnerUsageReading>;
}

export interface RunnerUsageService {
  list(): Promise<readonly RunnerUsageReport[]>;
  refresh(): Promise<readonly RunnerUsageReport[]>;
}
