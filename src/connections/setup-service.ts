import {
  ConnectionSetupError,
  ConnectionStatus,
  MaxSetupInputLength,
  SetupInteractionKind,
  SetupPhase,
  isSetupActive,
  type ConnectionCheck,
  type ConnectionSetupAdapter,
  type ConnectionSetupLock,
  type ConnectionView,
  type SetupInput,
  type SetupSession,
} from './contracts.js';

interface Entry {
  session: SetupSession;
  readonly requestId: string;
  readonly controller: AbortController;
  readonly input: InputChannel;
  task?: Promise<void>;
}

/** Holds at most one submitted code, in memory only, until the adapter consumes it. */
class InputChannel implements SetupInput {
  private value: string | undefined;
  private waiter: ((value: string) => void) | undefined;

  offer(value: string) {
    if (this.waiter) {
      const waiter = this.waiter;
      this.waiter = undefined;
      waiter(value);
    } else this.value = value;
  }

  receive(signal: AbortSignal): Promise<string> {
    if (this.value !== undefined) {
      const value = this.value;
      this.value = undefined;
      return Promise.resolve(value);
    }
    return new Promise((resolve, reject) => {
      const stop = () => reject(new Error('Setup stopped.'));
      if (signal.aborted) return stop();
      signal.addEventListener('abort', stop, { once: true });
      this.waiter = (value) => {
        signal.removeEventListener('abort', stop);
        resolve(value);
      };
    });
  }

  discard() {
    this.value = undefined;
    this.waiter = undefined;
  }
}

export class ConnectionSetupService {
  private readonly entries = new Map<string, Entry>();
  private readonly checks = new Map<string, ConnectionCheck>();
  private readonly pending = new Map<string, Promise<SetupSession>>();
  private closed = false;

  constructor(
    private readonly adapters: readonly ConnectionSetupAdapter[],
    private readonly lock: ConnectionSetupLock,
    private readonly options: {
      readonly id: () => string;
      readonly now?: () => string;
      readonly timeoutMs?: number;
      readonly retentionMs?: number;
    },
  ) {}

  list(): readonly ConnectionView[] {
    this.prune();
    return this.adapters.map((adapter) => {
      const session = [...this.entries.values()]
        .reverse()
        .find((entry) => entry.session.connectionId === adapter.description.id)?.session;
      return {
        ...adapter.description,
        check: this.checks.get(adapter.description.id) ?? {
          status: ConnectionStatus.Unknown,
          detail: 'Not checked in this server session.',
          checkedAt: this.now(),
        },
        ...(session === undefined ? {} : { session: structuredClone(session) }),
      };
    });
  }

  async check(id: string): Promise<ConnectionCheck> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const result = await this.adapter(id).check(controller.signal);
      this.checks.set(id, result);
      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  get(id: string): SetupSession | undefined {
    this.prune();
    const value = this.entries.get(id)?.session;
    return value === undefined ? undefined : structuredClone(value);
  }

  async start(id: string, requestId: string): Promise<SetupSession> {
    this.prune();
    if (this.closed) throw new ConnectionSetupError('Setup service is shutting down.');
    const adapter = this.adapter(id);
    if (!adapter.description.canConnect)
      throw new ConnectionSetupError(adapter.description.setupDetail ?? 'Setup is unavailable.');
    const existing = [...this.entries.values()]
      .reverse()
      .find(
        (entry) =>
          entry.session.connectionId === id &&
          (entry.requestId === requestId || isSetupActive(entry.session.phase)),
      );
    if (existing) return structuredClone(existing.session);
    const pending = this.pending.get(id);
    if (pending) return pending;
    const starting = this.launch(adapter, requestId);
    this.pending.set(id, starting);
    try {
      return await starting;
    } finally {
      this.pending.delete(id);
    }
  }

  /** Relays one operator-pasted code to the setup that asked for it; the value is never retained. */
  submitInput(id: string, value: string): SetupSession {
    const entry = this.entries.get(id);
    if (!entry || entry.controller.signal.aborted)
      throw new ConnectionSetupError('Setup session is no longer available.');
    const challenge = entry.session.challenge;
    if (
      entry.session.phase !== SetupPhase.AwaitingApproval ||
      challenge?.kind !== SetupInteractionKind.CodeInput
    )
      throw new ConnectionSetupError('This setup is not waiting for a code.');
    const code = value.trim();
    if (code.length === 0 || code.length > MaxSetupInputLength || !/^[\x21-\x7e]+$/.test(code))
      throw new ConnectionSetupError(
        'The code is empty, too long or contains unsupported characters.',
      );
    const { challenge: _challenge, ...current } = entry.session;
    entry.session = {
      ...current,
      phase: SetupPhase.Verifying,
      detail: 'Checking the code with the provider.',
    };
    entry.input.offer(code);
    return structuredClone(entry.session);
  }

  async cancel(id: string): Promise<SetupSession | undefined> {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    if (isSetupActive(entry.session.phase)) entry.controller.abort(SetupPhase.Cancelled);
    await entry.task;
    return this.get(id);
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled([...this.pending.values()]);
    await Promise.all([...this.entries.keys()].map((id) => this.cancel(id)));
  }

  private async launch(adapter: ConnectionSetupAdapter, requestId: string) {
    const lease = await this.lock.acquire(adapter.description.id);
    if (!lease)
      throw new ConnectionSetupError(
        'Another setup owns this credential store. Finish it before retrying.',
      );
    if (this.closed) {
      await lease.release();
      throw new ConnectionSetupError('Setup service is shutting down.');
    }
    const entry: Entry = {
      requestId,
      controller: new AbortController(),
      input: new InputChannel(),
      session: {
        id: this.options.id(),
        connectionId: adapter.description.id,
        phase: SetupPhase.Starting,
        startedAt: this.now(),
      },
    };
    this.entries.set(entry.session.id, entry);
    this.checks.delete(adapter.description.id);
    const timer = setTimeout(
      () => entry.controller.abort(SetupPhase.TimedOut),
      this.options.timeoutMs ?? 10 * 60_000,
    );
    entry.task = this.run(adapter, entry).finally(async () => {
      clearTimeout(timer);
      try {
        await lease.release();
      } catch {
        // A remaining lock blocks subsequent mutation until an operator investigates.
      }
    });
    return structuredClone(entry.session);
  }

  private async run(adapter: ConnectionSetupAdapter, entry: Entry) {
    let phase: SetupPhase = SetupPhase.Succeeded;
    let detail = 'Setup completed and the CLI authentication check passed.';
    try {
      await adapter.setup(
        entry.controller.signal,
        (progress) => {
          if (entry.controller.signal.aborted) return;
          const {
            challenge: _previousChallenge,
            detail: _previousDetail,
            ...current
          } = entry.session;
          entry.session = { ...current, ...progress };
        },
        entry.input,
      );
      const result = await adapter.check(entry.controller.signal);
      this.checks.set(adapter.description.id, result);
      if (result.status !== ConnectionStatus.Authenticated)
        throw new ConnectionSetupError(result.detail);
    } catch (error) {
      phase = SetupPhase.Failed;
      detail =
        error instanceof ConnectionSetupError
          ? error.message
          : 'Setup failed. Check CLI installation and connectivity, then retry.';
    }
    if (entry.controller.signal.aborted) {
      phase =
        entry.controller.signal.reason === SetupPhase.TimedOut
          ? SetupPhase.TimedOut
          : SetupPhase.Cancelled;
      detail =
        'Setup stopped. Credentials may already have changed; check the connection before retrying.';
    }
    entry.input.discard();
    const { challenge: _challenge, ...current } = entry.session;
    entry.session = { ...current, phase, detail, finishedAt: this.now() };
  }

  private adapter(id: string) {
    const adapter = this.adapters.find((candidate) => candidate.description.id === id);
    if (!adapter) throw new ConnectionSetupError('Unknown connection.');
    return adapter;
  }

  private now() {
    return this.options.now?.() ?? new Date().toISOString();
  }

  private prune() {
    const cutoff = Date.parse(this.now()) - (this.options.retentionMs ?? 60 * 60_000);
    for (const [id, { session }] of this.entries) {
      if (
        session.finishedAt !== undefined &&
        (Date.parse(session.finishedAt) < cutoff || this.entries.size > 100)
      )
        this.entries.delete(id);
    }
  }
}
