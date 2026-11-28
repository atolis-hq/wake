import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { WakeApiClient } from '../src/api/client.js';
import { ApiClientContext } from '../src/api/context.js';
import { ConnectionsPage } from '../src/features/connections/connections.js';
import { relativeTime } from '../src/features/connections/usage-panel.js';

afterEach(cleanup);
const time = '2026-11-28T16:00:00.000Z';

function connection(id: string, label: string) {
  return {
    id,
    label,
    environment: 'Sandbox (/home/wake)',
    canConnect: true,
    check: { status: 'authenticated', detail: 'ok', checkedAt: time },
  };
}

function mount(usage: unknown[] | 'fail') {
  const client = new WakeApiClient(async (url) => {
    const path = String(url);
    if (path.endsWith('/runners/usage'))
      return usage === 'fail'
        ? new Response('boom', { status: 500 })
        : new Response(JSON.stringify({ data: usage, meta: { asOf: time } }));
    return new Response(
      JSON.stringify({
        data: [
          connection('claude-cli', 'Claude Code'),
          connection('cursor-cli', 'Cursor CLI'),
          connection('copilot-cli', 'Copilot CLI'),
          connection('antigravity-cli', 'Antigravity CLI'),
        ],
        meta: { asOf: time },
      }),
    );
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ApiClientContext.Provider value={client}>
        <ConnectionsPage />
      </ApiClientContext.Provider>
    </QueryClientProvider>,
  );
}

describe('Connection usage', () => {
  it('renders windows, balances, details and explicit unavailable states', async () => {
    mount([
      {
        state: 'usage-available',
        connectionId: 'claude-cli',
        readAt: time,
        plan: 'max',
        windows: [{ label: '5-hour session', percentUsed: 12.5, resetsAt: '2026-11-28T20:00:00Z' }],
        balances: [],
        details: [],
      },
      {
        state: 'usage-available',
        connectionId: 'cursor-cli',
        readAt: time,
        windows: [],
        balances: [{ label: 'Plan usage', unit: 'USD', used: 12.5, remaining: 7.5, limit: 20 }],
        details: [],
      },
      {
        state: 'usage-available',
        connectionId: 'copilot-cli',
        readAt: time,
        plan: 'pro',
        windows: [],
        balances: [],
        details: [{ label: 'Quota resets', value: '2026-12-01' }],
      },
      {
        state: 'usage-unavailable',
        connectionId: 'antigravity-cli',
        readAt: time,
        reason: 'unsupported',
        detail: 'x',
      },
    ]);
    expect(await screen.findByText('13% used')).toBeTruthy();
    expect(
      screen.getByRole('meter', { name: '5-hour session' }).getAttribute('aria-valuenow'),
    ).toBe('13');
    expect(screen.getByRole('meter', { name: 'Plan usage' }).getAttribute('aria-valuenow')).toBe(
      '63',
    );
    expect(screen.getByText(/\$12\.50 used, \$7\.50 remaining, of \$20\.00/)).toBeTruthy();
    expect(screen.getByText('Quota resets')).toBeTruthy();
    expect(screen.getByText('2026-12-01')).toBeTruthy();
    expect(screen.getByText('Usage not available for this tool.')).toBeTruthy();
  });

  it('shows reconnect copy for expired and rejected logins, never a zero', async () => {
    mount([
      {
        state: 'usage-unavailable',
        connectionId: 'claude-cli',
        readAt: time,
        reason: 'expired',
        detail: 'x',
        until: time,
      },
      {
        state: 'usage-unavailable',
        connectionId: 'cursor-cli',
        readAt: time,
        reason: 'rejected',
        detail: 'x',
      },
    ]);
    expect(await screen.findByText(/Login expired. Reconnect/)).toBeTruthy();
    expect(screen.getByText(/Login rejected by the provider. Reconnect/)).toBeTruthy();
    expect(screen.queryByText(/0% used/)).toBeNull();
  });

  it('keeps the connections list when the usage request fails', async () => {
    mount('fail');
    expect(await screen.findByText('Claude Code')).toBeTruthy();
    expect(screen.queryByText(/% used/)).toBeNull();
  });
});

describe('Usage bars', () => {
  it('colours by the rounded percent, clamps, and falls back without a limit', async () => {
    mount([
      {
        state: 'usage-available',
        connectionId: 'claude-cli',
        readAt: time,
        windows: [
          { label: 'Low', percentUsed: 74.6 },
          { label: 'High', percentUsed: 89.6 },
          { label: 'Over', percentUsed: 140 },
        ],
        balances: [
          { label: 'Topped up', unit: 'USD', remaining: 25, limit: 20 },
          { label: 'Unbounded', unit: 'credits', remaining: 5 },
        ],
        details: [],
      },
    ]);
    await screen.findByText('Low');
    const tone = (name: string) =>
      screen.getByRole('meter', { name }).firstElementChild?.getAttribute('data-tone');
    expect(tone('Low')).toBe('warning');
    expect(tone('High')).toBe('bad');
    expect(screen.getByRole('meter', { name: 'Over' }).getAttribute('aria-valuenow')).toBe('100');
    expect(screen.getByRole('meter', { name: 'Topped up' }).getAttribute('aria-valuenow')).toBe(
      '0',
    );
    expect(screen.queryByRole('meter', { name: 'Unbounded' })).toBeNull();
    expect(screen.getByText('5 credits remaining')).toBeTruthy();
  });

  it('formats reset countdowns and never claims a past reset is imminent', () => {
    const now = Date.parse(time);
    const at = (ms: number) => new Date(now + ms).toISOString();
    expect(relativeTime(at(40 * 60_000), now)).toBe('40m');
    expect(relativeTime(at(218 * 60_000), now)).toBe('3h 38m');
    expect(relativeTime(at(55 * 3_600_000), now)).toBe('2d 7h');
    expect(relativeTime(at(-2 * 3_600_000), now)).toBe('reset due');
  });
});
