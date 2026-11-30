import { WrongExpectedSequenceError, type EventData, type EventJournal } from '@atolis-hq/eventing';
import type { ProviderInstance } from '../contracts/provider.js';
import { integrationStream } from '../contracts/streams.js';

export interface PollResult {
  readonly appended: number;
  readonly failed: number;
  readonly fresh: boolean;
}

export class PollService {
  // Kept across polls: the stream is read once per process, then tracked as we
  // append. A concurrent writer is caught by the sequence check and reloaded.
  private ledger: StreamLedger | undefined;

  constructor(
    private readonly journal: EventJournal,
    private readonly instance: ProviderInstance,
  ) {}

  /** Persists every independently durable draft and reports partial progress. */
  async pollOnce(
    signal: AbortSignal,
    options?: { readonly bypassInterval?: boolean },
  ): Promise<PollResult> {
    const adapter = this.instance.adapter;
    let appended = 0;
    let failed = 0;
    // The stream grows without bound: re-reading it per draft or per poll makes
    // a poll cost history, which outlives its deadline.
    const ledger = (this.ledger ??= new StreamLedger(this.journal, integrationStream(adapter)));
    const persist = async (
      drafts: readonly EventData[],
      stopOnFailure = false,
    ): Promise<boolean> => {
      const failuresBefore = failed;
      for (const draft of drafts) {
        // A run past its deadline may be leaked; it must not persist or advance state.
        if (signal.aborted) {
          failed += 1;
          return false;
        }
        try {
          if (!this.instance.eventTypes.includes(draft.eventType))
            throw new Error(`Provider ${adapter} emitted an unknown event type`);
          if (await ledger.append(draft, signal)) appended += 1;
        } catch (error) {
          failed += 1;
          ledger.invalidate();
          console.error(`Polling ${adapter} could not persist ${draft.eventId}`, error);
          if (stopOnFailure) return false;
        }
      }
      return failed === failuresBefore && !signal.aborted;
    };
    // Repository producers may finish together; the stream ledger has one writer.
    let writes = Promise.resolve(true);
    const publish = (drafts: readonly EventData[]) => {
      // A failed observation must not be overtaken by dependent comments in its batch.
      writes = writes.then(() => persist(drafts, true));
      return writes;
    };
    try {
      const drafts = await this.instance.source.poll(signal, { ...options, publish });
      await writes;
      await persist(drafts);
    } catch (error) {
      await writes;
      if (!signal.aborted) throw error;
      if (failed === 0) failed += 1;
    }
    if (failed === 0 && !signal.aborted) await this.instance.source.markPollPersisted?.();
    return {
      appended,
      failed,
      fresh: this.readFresh(signal, failed),
    };
  }

  private readFresh(signal: AbortSignal, failed: number): boolean {
    return failed === 0 && !signal.aborted && (this.instance.source.pollReadCompleted?.() ?? true);
  }
}

/** Tracks one stream's event ids and tail so repeated appends need a single read. */
class StreamLedger {
  private known: { readonly ids: Set<string>; sequence: number } | undefined;

  constructor(
    private readonly journal: EventJournal,
    private readonly stream: ReturnType<typeof integrationStream>,
  ) {}

  invalidate(): void {
    this.known = undefined;
  }

  /** Returns false when the event is already in the stream. */
  async append(draft: EventData, signal: AbortSignal): Promise<boolean> {
    this.known ??= await this.load();
    signal.throwIfAborted();
    if (this.known.ids.has(draft.eventId)) return false;
    try {
      await this.journal.appendToStream(this.stream, this.known.sequence, [draft]);
    } catch (error) {
      // Another writer moved the stream; reload once and re-check the draft.
      if (!(error instanceof WrongExpectedSequenceError)) throw error;
      this.known = await this.load();
      signal.throwIfAborted();
      if (this.known.ids.has(draft.eventId)) return false;
      await this.journal.appendToStream(this.stream, this.known.sequence, [draft]);
    }
    this.known.ids.add(draft.eventId);
    this.known.sequence += 1;
    return true;
  }

  private async load() {
    const existing = await this.journal.readStream(this.stream);
    return {
      ids: new Set(existing.map((event) => event.event.eventId)),
      sequence: existing.length,
    };
  }
}
