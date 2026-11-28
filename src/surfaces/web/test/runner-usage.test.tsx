import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { WakeApiClient } from '../src/api/client.js';
import { ApiClientContext } from '../src/api/context.js';
import { ConnectionsPage } from '../src/features/connections/connections.js';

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
