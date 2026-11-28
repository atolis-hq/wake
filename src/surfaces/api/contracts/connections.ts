import type {
  ConnectionStatus,
  SetupInteractionKind,
  SetupPhase,
} from '../../../connections/index.js';
import { defineClosedVocabulary } from '../../../kernel/index.js';

export type { ConnectionCheck, ConnectionView, SetupSession } from '../../../connections/index.js';

/** Browser-safe transport vocabulary; no domain runtime is bundled into the UI. */
export const ConnectionStatusValue: typeof ConnectionStatus = defineClosedVocabulary({
  Unknown: 'unknown',
  Missing: 'not-installed',
  Unauthenticated: 'unauthenticated',
  Authenticated: 'authenticated',
} as const);

export const SetupInteractionKindValue: typeof SetupInteractionKind = defineClosedVocabulary({
  DeviceCode: 'device-code',
  BrowserLink: 'browser-link',
  CodeInput: 'code-input',
} as const);

export const SetupPhaseValue: typeof SetupPhase = defineClosedVocabulary({
  Starting: 'starting',
  AwaitingApproval: 'awaiting-approval',
  Configuring: 'configuring',
  Verifying: 'verifying',
  Succeeded: 'succeeded',
  Failed: 'failed',
  Cancelled: 'cancelled',
  TimedOut: 'setup-timed-out',
} as const);
