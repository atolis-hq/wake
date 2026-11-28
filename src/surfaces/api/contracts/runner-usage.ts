import type { RunnerUsageState, RunnerUsageUnavailableReason } from '../../../execution/index.js';
import { defineClosedVocabulary } from '../../../kernel/index.js';

export type {
  RunnerUsageBalance,
  RunnerUsageDetail,
  RunnerUsageReport,
  RunnerUsageWindow,
} from '../../../execution/index.js';

/** Browser-safe transport vocabulary; no domain runtime is bundled into the UI. */
export const RunnerUsageStateValue: typeof RunnerUsageState = defineClosedVocabulary({
  Available: 'usage-available',
  Unavailable: 'usage-unavailable',
} as const);

export const RunnerUsageReasonValue: typeof RunnerUsageUnavailableReason = defineClosedVocabulary({
  NotConnected: 'not-connected',
  Expired: 'expired',
  Rejected: 'rejected',
  RateLimited: 'rate-limited',
  Unsupported: 'unsupported',
  Unavailable: 'unreadable',
} as const);
