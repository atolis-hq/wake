import { createEventData } from '@atolis-hq/eventing';
import { acquireFileLock } from '@atolis-hq/eventing-filesystem';
import { InMemoryEventJournal } from '@atolis-hq/eventing/memory';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPollCoordinator, PollOutcome } from '../../../src/bootstrap/poll-coordinator.js';
import { adapterId } from '../../../src/integrations/contracts/identifiers.js';
import type { ProviderInstance } from '../../../src/integrations/contracts/provider.js';

const adapter = adapterId('github');
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'wake-poll-coordinator-'));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

function providerWith(poll: ProviderInstance['source']['poll']) {
  const failures: unknown[] = [];
  const provider = {
    adapter,
    source: { poll },
    eventTypes: [],
    recordPollFailure: (error: unknown) => failures.push(error),
  } as unknown as ProviderInstance;
  return { provider, failures };
}

function coordinator(options: { deadlineMs?: number; lockWaitMs?: number } = {}) {
  return createPollCoordinator({
    journal: new InMemoryEventJournal({ now: () => new Date('2026-10-18T00:00:00.000Z') }),
    wakeRoot: root,
    ...options,
  });
}

describe('poll coordinator', () => {
  it('joins an in-flight webhook poll from intake instead of failing the tick', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const poll = vi.fn(async () => {
      await gate;
      return [];
    });
    const { provider, failures } = providerWith(poll);
    const polls = coordinator();
    const signal = new AbortController().signal;

    const immediate = polls.poll(provider, signal, { bypassInterval: true });
    await vi.waitFor(() => expect(poll).toHaveBeenCalledOnce());
    const intake = polls.poll(provider, signal);
    release();

    await expect(intake).resolves.toMatchObject({ outcome: PollOutcome.Polled });
    await immediate;
    expect(poll).toHaveBeenCalledOnce();
    expect(failures).toEqual([]);
  });

  it('releases the lock at the deadline when the source hangs and ignores abort', async () => {
    const hung = vi.fn(() => new Promise<never>(() => undefined));
    const { provider, failures } = providerWith(hung);
    const polls = coordinator({ deadlineMs: 30 });

    await expect(polls.poll(provider, new AbortController().signal)).rejects.toThrow(/deadline/);
    expect(failures).toHaveLength(1);

    const healthy = providerWith(async () => []);
    await expect(polls.poll(healthy.provider, new AbortController().signal)).resolves.toEqual({
      outcome: PollOutcome.Polled,
      appended: 0,
    });
  });

  it('reports cross-process lock contention as a health failure without throwing', async () => {
    const lock = await acquireFileLock(join(root, '.wake', 'locks', `poll-${adapter}.lock`), {
      staleRequiresDeadProcess: true,
    });
    expect(lock.acquired).toBe(true);
    const poll = vi.fn(async () => []);
    const { provider, failures } = providerWith(poll);

    try {
      const result = await coordinator({ lockWaitMs: 50 }).poll(
        provider,
        new AbortController().signal,
      );
      expect(result).toEqual({ outcome: PollOutcome.LockContended, appended: 0 });
      expect(poll).not.toHaveBeenCalled();
      expect(failures).toHaveLength(1);
    } finally {
      await lock.release();
    }
  });

  it('polls normally once the contention clears', async () => {
    const lock = await acquireFileLock(join(root, '.wake', 'locks', `poll-${adapter}.lock`), {
      staleRequiresDeadProcess: true,
    });
    const poll = vi.fn(async () => []);
    const { provider } = providerWith(poll);
    const polls = coordinator({ lockWaitMs: 20 });
    const signal = new AbortController().signal;

    expect((await polls.poll(provider, signal)).outcome).toBe(PollOutcome.LockContended);
    await lock.release();
    expect((await polls.poll(provider, signal)).outcome).toBe(PollOutcome.Polled);
    expect(poll).toHaveBeenCalledOnce();
  });
});

// Models the GitHub source's watermark contract: a watermark queued by poll() is
// saved only by markPollPersisted(), and an aborted poll queues nothing.
function remoteComments() {
  const comments: number[] = [];
  let saved = 0;
  let pending: number | undefined;
  let nextFailures = 0;
  let gate: Promise<void> | undefined;
  const poll: ProviderInstance['source']['poll'] = async (signal) => {
    if (nextFailures > 0) {
      nextFailures -= 1;
      throw new Error('GitHub unavailable');
    }
    const seen = comments.filter((id) => id > saved);
    await gate;
    signal.throwIfAborted();
    if (seen.length > 0) pending = Math.max(...seen);
    return seen.map((id) =>
      createEventData({
        eventId: `github:comment:${id}`,
        eventType: 'integration.github.work-observed',
        occurredAt: '2026-10-18T19:50:00.000Z',
        correlationId: 'github:owner/repo#960',
        causationId: `github:comment:${id}`,
        actor: { kind: 'integration', id: 'github' },
        source: { kind: 'adapter', id: 'github' },
        payload: { externalKey: 'owner/repo#960' },
      }),
    );
  };
  const markPollPersisted = async () => {
    if (pending === undefined) return;
    saved = pending;
    pending = undefined;
  };
  return {
    comments,
    poll,
    markPollPersisted,
    saved: () => saved,
    failNext: (count: number) => {
      nextFailures = count;
    },
    holdPolls: () => {
      let open!: () => void;
      gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      return () => {
        gate = undefined;
        open();
      };
    },
  };
}

function observingProvider(remote: ReturnType<typeof remoteComments>) {
  const failures: unknown[] = [];
  const provider = {
    adapter,
    source: { poll: remote.poll, markPollPersisted: remote.markPollPersisted },
    eventTypes: ['integration.github.work-observed'],
    recordPollFailure: (error: unknown) => failures.push(error),
  } as unknown as ProviderInstance;
  return { provider, failures };
}

describe('poll coordinator observation durability', () => {
  const signal = new AbortController().signal;
  const newJournal = () =>
    new InMemoryEventJournal({ now: () => new Date('2026-10-18T00:00:00.000Z') });
  const eventIds = async (journal: InMemoryEventJournal) =>
    (await journal.readAll(0)).map(({ event }) => event.eventId);

  it('observes a comment created while an immediate poll and an intake tick contended', async () => {
    const journal = newJournal();
    const polls = createPollCoordinator({ journal, wakeRoot: root });
    const remote = remoteComments();
    const { provider } = observingProvider(remote);
    remote.comments.push(1);
    const release = remote.holdPolls();

    const immediate = polls.poll(provider, signal, { bypassInterval: true });
    const intake = polls.poll(provider, signal);
    remote.comments.push(2); // arrives during the contention window
    release();
    await Promise.all([immediate, intake]);
    await polls.poll(provider, signal);

    expect(await eventIds(journal)).toEqual(['github:comment:1', 'github:comment:2']);
    expect(remote.saved()).toBe(2);
  });

  it('observes comments created while polling was failing once polling resumes', async () => {
    const journal = newJournal();
    const polls = createPollCoordinator({ journal, wakeRoot: root });
    const remote = remoteComments();
    const { provider, failures } = observingProvider(remote);
    remote.failNext(3);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      remote.comments.push(attempt + 1);
      await expect(polls.poll(provider, signal)).rejects.toThrow('GitHub unavailable');
    }
    expect(failures).toHaveLength(3);
    expect(await eventIds(journal)).toEqual([]);

    await polls.poll(provider, signal);

    expect(await eventIds(journal)).toEqual([
      'github:comment:1',
      'github:comment:2',
      'github:comment:3',
    ]);
  });

  it('never lets a poll that overran its deadline advance the watermark past persisted events', async () => {
    const journal = newJournal();
    const polls = createPollCoordinator({ journal, wakeRoot: root, deadlineMs: 30 });
    const remote = remoteComments();
    const { provider } = observingProvider(remote);
    remote.comments.push(1);
    const release = remote.holdPolls();

    await expect(polls.poll(provider, signal)).rejects.toThrow(/deadline/);
    release();
    await new Promise((resolve) => setTimeout(resolve, 20)); // let the leaked run settle
    expect(remote.saved()).toBe(0);
    expect(await eventIds(journal)).toEqual([]);

    remote.comments.push(2);
    await polls.poll(provider, signal);

    expect(await eventIds(journal)).toEqual(['github:comment:1', 'github:comment:2']);
    expect(remote.saved()).toBe(2);
  });
});

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

describe('bounded immediate freshness', () => {
  it('coalesces a burst and defers notifications during the follow-up to ordinary polling', async () => {
    const first = gate();
    const second = gate();
    let remote = 0;
    const sampled: number[] = [];
    const poll = vi.fn(async () => {
      sampled.push(remote);
      if (sampled.length === 1) await first.promise;
      if (sampled.length === 2) await second.promise;
      return [];
    });
    const { provider } = providerWith(poll);
    const polls = coordinator();
    const owner = new AbortController();
    const initial = polls.poll(provider, owner.signal);
    await vi.waitFor(() => expect(sampled).toEqual([0]));
    remote = 1;
    const joiner = new AbortController();
    const ordinary = polls.poll(provider, joiner.signal);
    joiner.abort();
    for (let index = 0; index < 30; index++)
      void polls.poll(provider, joiner.signal.aborted ? owner.signal : joiner.signal, {
        bypassInterval: true,
      });
    first.release();
    await Promise.all([initial, ordinary]);
    await vi.waitFor(() => expect(sampled).toEqual([0, 1]));
    remote = 2;
    const joined = polls.poll(provider, owner.signal, { bypassInterval: true });
    second.release();
    await joined;
    expect(sampled).toEqual([0, 1]);
    await polls.poll(provider, owner.signal);
    expect(sampled).toEqual([0, 1, 2]);
  });

  it.each(['abort', 'close', 'incomplete', 'reject', 'deadline'] as const)(
    'stops the automatic chain on %s and preserves ordinary recovery',
    async (mode) => {
      const first = gate();
      let complete = mode !== 'incomplete';
      const poll = vi.fn(async () => {
        if (poll.mock.calls.length === 1) {
          await first.promise;
          if (mode === 'reject') throw new Error('cooldown');
        }
        return [];
      });
      const { provider } = providerWith(poll);
      const source = { ...provider.source, pollReadCompleted: () => complete };
      const instance = { ...provider, source };
      const polls = coordinator({ deadlineMs: mode === 'deadline' ? 30 : 1000 });
      const owner = new AbortController();
      const initial = polls.poll(instance, owner.signal);
      const settled = initial.catch(() => undefined);
      await vi.waitFor(() => expect(poll).toHaveBeenCalledOnce());
      void polls.poll(instance, owner.signal, { bypassInterval: true }).catch(() => undefined);
      if (mode === 'abort') owner.abort();
      if (mode === 'close') polls.close();
      if (mode === 'deadline') await settled;
      first.release();
      await settled;
      expect(poll).toHaveBeenCalledOnce();
      complete = true;
      if (mode === 'close') {
        await expect(polls.poll(instance, new AbortController().signal)).rejects.toThrow();
      } else {
        await polls.poll(instance, new AbortController().signal);
        expect(poll).toHaveBeenCalledTimes(2);
      }
    },
  );

  it('reports a rejected follow-up independently of the successful original result', async () => {
    const first = gate();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const poll = vi.fn(async () => {
      if (poll.mock.calls.length === 1) {
        await first.promise;
        return [];
      }
      throw new Error('provider cooldown');
    });
    const { provider } = providerWith(poll);
    const polls = coordinator();
    const signal = new AbortController().signal;
    const initial = polls.poll(provider, signal);
    await vi.waitFor(() => expect(poll).toHaveBeenCalledOnce());
    void polls.poll(provider, signal, { bypassInterval: true });
    first.release();
    await expect(initial).resolves.toMatchObject({ outcome: PollOutcome.Polled });
    await vi.waitFor(() => expect(logged).toHaveBeenCalled());
    expect(poll).toHaveBeenCalledTimes(2);
  });
});

it('defers incomplete persistence and interval skips, then recovers with ordinary polling after restart', async () => {
  const journal = new InMemoryEventJournal({ now: () => new Date('2026-10-18T00:00:00Z') });
  const append = vi
    .spyOn(journal, 'appendToStream')
    .mockRejectedValueOnce(new Error('disk unavailable'));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const remote = remoteComments();
  remote.comments.push(1);
  const { provider } = observingProvider(remote);
  const poll = vi.spyOn(provider.source, 'poll');
  const release = remote.holdPolls();
  const polls = createPollCoordinator({ journal, wakeRoot: root });
  const signal = new AbortController().signal;
  const initial = polls.poll(provider, signal);
  await vi.waitFor(() => expect(poll).toHaveBeenCalledOnce());
  void polls.poll(provider, signal, { bypassInterval: true });
  release();
  await initial;
  expect(poll).toHaveBeenCalledOnce();
  expect(remote.saved()).toBe(0);
  expect(await journal.readAll(0)).toEqual([]);
  // A source interval skip is neither freshness nor permission to bypass again.
  poll.mockResolvedValueOnce([]);
  const skipped = {
    ...provider,
    source: {
      ...provider.source,
      pollReadCompleted: () => false,
      markPollPersisted: async () => undefined,
    },
  };
  await polls.poll(skipped, signal);
  expect(poll).toHaveBeenCalledTimes(2);
  expect(remote.saved()).toBe(0);
  // Pending refresh is deliberately not durable; ordinary reconciliation recovers.
  const restarted = createPollCoordinator({ journal, wakeRoot: root });
  await restarted.poll(provider, signal);
  expect(await journal.readAll(0)).toHaveLength(1);
  expect(remote.saved()).toBe(1);
  expect(append).toHaveBeenCalledTimes(2);
});

it('does not spin or chain after a contended immediate episode', async () => {
  const lock = await acquireFileLock(join(root, '.wake', 'locks', `poll-${adapter}.lock`), {
    staleRequiresDeadProcess: true,
  });
  const poll = vi.fn(async () => []);
  const { provider } = providerWith(poll);
  const polls = coordinator({ lockWaitMs: 20 });
  const signal = new AbortController().signal;
  try {
    const initial = polls.poll(provider, signal);
    const immediate = polls.poll(provider, signal, { bypassInterval: true });
    await expect(initial).resolves.toMatchObject({ outcome: PollOutcome.LockContended });
    await immediate;
    expect(poll).not.toHaveBeenCalled();
  } finally {
    await lock.release();
  }
  await polls.poll(provider, signal);
  expect(poll).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal), {
    publish: expect.any(Function),
  });
});

it('retains a notification racing with persistence completion of each attempt', async () => {
  const polls = coordinator();
  const signal = new AbortController().signal;
  const poll = vi.fn(async () => []);
  const { provider } = providerWith(poll);
  let completions = 0;
  let joined: Promise<unknown> | undefined;
  const instance = {
    ...provider,
    source: {
      poll,
      markPollPersisted: async () => {
        completions += 1;
        if (completions <= 2) joined = polls.poll(instance, signal, { bypassInterval: true });
      },
    },
  };
  await polls.poll(instance, signal);
  await vi.waitFor(() => expect(completions).toBe(2));
  await joined;
  expect(poll).toHaveBeenCalledTimes(2);
  await polls.poll(instance, signal);
  expect(poll).toHaveBeenCalledTimes(3);
});
