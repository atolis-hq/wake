import { defineClosedVocabulary, type ValueOf } from '../kernel/index.js';

export const ConnectionStatus = defineClosedVocabulary({
  Unknown: 'unknown',
  Missing: 'not-installed',
  Unauthenticated: 'unauthenticated',
  Authenticated: 'authenticated',
} as const);

export type ConnectionStatus = ValueOf<typeof ConnectionStatus>;

export const SetupPhase = defineClosedVocabulary({
  Starting: 'starting',
  AwaitingApproval: 'awaiting-approval',
  Configuring: 'configuring',
  Verifying: 'verifying',
  Succeeded: 'succeeded',
  Failed: 'failed',
  Cancelled: 'cancelled',
  TimedOut: 'setup-timed-out',
} as const);

export type SetupPhase = ValueOf<typeof SetupPhase>;

export interface ConnectionCheck {
  readonly status: ConnectionStatus;
  readonly detail: string;
  readonly account?: string;
  readonly checkedAt: string;
}

export const SetupInteractionKind = defineClosedVocabulary({
  DeviceCode: 'device-code',
  BrowserLink: 'browser-link',
  CodeInput: 'code-input',
} as const);

export type SetupInteractionKind = ValueOf<typeof SetupInteractionKind>;

export interface DeviceCodeChallenge {
  readonly kind: typeof SetupInteractionKind.DeviceCode;
  readonly url: string;
  readonly code: string;
}

export interface BrowserLinkChallenge {
  readonly kind: typeof SetupInteractionKind.BrowserLink;
  readonly url: string;
}

/** The operator opens the URL, then returns a provider-issued code that Wake relays once. */
export interface CodeInputChallenge {
  readonly kind: typeof SetupInteractionKind.CodeInput;
  readonly url: string;
  readonly label: string;
}

export type SetupChallenge = DeviceCodeChallenge | BrowserLinkChallenge | CodeInputChallenge;

/** Upper bound for a pasted authorization code; adapters may apply stricter provider checks. */
export const MaxSetupInputLength = 1024;

export interface SetupSession {
  readonly id: string;
  readonly connectionId: string;
  readonly phase: SetupPhase;
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly detail?: string;
  readonly challenge?: SetupChallenge;
}

export interface ConnectionDescription {
  readonly id: string;
  readonly label: string;
  readonly environment: string;
  readonly canConnect: boolean;
  readonly setupDetail?: string;
  readonly recoveryDetail?: string;
}

export interface ConnectionView extends ConnectionDescription {
  readonly check: ConnectionCheck;
  readonly session?: SetupSession;
}

export interface SetupProgress {
  readonly phase:
    | typeof SetupPhase.Starting
    | typeof SetupPhase.AwaitingApproval
    | typeof SetupPhase.Configuring
    | typeof SetupPhase.Verifying;
  readonly challenge?: SetupChallenge;
  readonly detail?: string;
}

/**
 * One-shot, in-memory delivery of an operator-submitted code. Values are never
 * stored in session state, logs or errors.
 */
export interface SetupInput {
  receive(signal: AbortSignal): Promise<string>;
}

export interface ConnectionSetupAdapter {
  readonly description: ConnectionDescription;
  check(signal: AbortSignal): Promise<ConnectionCheck>;
  setup(
    signal: AbortSignal,
    report: (progress: SetupProgress) => void,
    input: SetupInput,
  ): Promise<void>;
}

export interface ConnectionSetupLock {
  acquire(connectionId: string): Promise<{ release(): Promise<void> } | undefined>;
}

export const isSetupActive = (phase: SetupPhase) =>
  phase === SetupPhase.Starting ||
  phase === SetupPhase.AwaitingApproval ||
  phase === SetupPhase.Configuring ||
  phase === SetupPhase.Verifying;

/** Only these deliberately public messages may cross the setup boundary. */
export class ConnectionSetupError extends Error {}

/** Narrow write access to one child's stdin; available only when `acceptsInput` is requested. */
export interface SetupProcessInput {
  writeLine(text: string): void;
}

export interface CliSetupProcess {
  run(
    command: string,
    args: readonly string[],
    signal: AbortSignal,
    output?: (chunk: string, input: SetupProcessInput) => void,
    environment?: Readonly<Record<string, string>>,
    options?: { readonly acceptsInput?: boolean },
  ): Promise<{
    readonly code: number;
    readonly stdout: string;
    readonly stderr: string;
    readonly missing?: boolean;
  }>;
}
