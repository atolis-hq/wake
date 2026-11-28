import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { WakeApiClient } from '../src/api/client.js';
import { ApiClientContext } from '../src/api/context.js';
import { ConnectionsPage } from '../src/features/connections/connections.js';

afterEach(cleanup);
const time = '2026-11-28T16:00:00.000Z';

function fixture(phase?: string, canConnect = true) {
  let currentPhase = phase;
  const requests: string[] = [];
  const session = () => ({
    id: 'session-one',
    connectionId: 'github-cli',
    phase: currentPhase,
    startedAt: time,
    ...(currentPhase === 'awaiting-approval'
      ? { challenge: { url: 'https://github.com/login/device', code: 'ABCD-1234' } }
      : {}),
    ...(currentPhase === 'failed'
      ? { detail: 'Login completed, but git credential setup failed.' }
      : {}),
  });
  const client = new WakeApiClient(async (url, init) => {
    const path = String(url);
    requests.push(`${init?.method ?? 'GET'} ${path}`);
    if (path.endsWith('/commands/connect')) currentPhase = 'awaiting-approval';
    if (path.endsWith('/commands/cancel')) currentPhase = 'cancelled';
    const data = path.endsWith('/connections')
      ? [
          {
            id: 'github-cli',
            label: 'GitHub CLI',
            environment: 'Sandbox (/home/wake)',
            canConnect,
            check: {
              status: 'unknown',
              detail: 'Not checked in this server session.',
              checkedAt: time,
            },
            ...(canConnect ? {} : { setupDetail: 'An environment token controls authentication.' }),
            ...(currentPhase ? { session: session() } : {}),
          },
        ]
      : session();
    return new Response(JSON.stringify({ data, meta: { asOf: time } }), { status: 200 });
  });
  const mount = () =>
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ApiClientContext.Provider value={client}>
          <ConnectionsPage />
        </ApiClientContext.Provider>
      </QueryClientProvider>,
    );
  return { mount, requests };
}

describe('Connections page', () => {
  it('does not log in automatically and shows the execution environment', async () => {
    const { mount, requests } = fixture();
    mount();
    expect(await screen.findByText('Sandbox (/home/wake)')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Connect' })).toBeTruthy();
    expect(requests.every((request) => request.startsWith('GET'))).toBe(true);
  });

  it('starts approval, reattaches after refresh and cancels without displaying stale codes', async () => {
    const { mount, requests } = fixture();
    const view = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Connect' }));
    expect(await screen.findByText('ABCD-1234')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'GitHub device approval' }).getAttribute('href')).toBe(
      'https://github.com/login/device',
    );
    view.unmount();
    mount();
    expect(await screen.findByText('Waiting for your approval')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel setup' }));
    expect(await screen.findByText('Setup cancelled')).toBeTruthy();
    expect(screen.queryByText('ABCD-1234')).toBeNull();
    expect(requests.filter((request) => request.includes('/commands/connect'))).toHaveLength(1);
  });

  it('shows actionable partial failure and allows retry', async () => {
    fixture('failed').mount();
    expect(
      await screen.findByText('Login completed, but git credential setup failed.'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Connect' }).hasAttribute('disabled')).toBe(false);
  });

  it('explains an environment-controlled login and disables Connect', async () => {
    fixture(undefined, false).mount();
    expect(await screen.findByText('An environment token controls authentication.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Connect' }).hasAttribute('disabled')).toBe(true);
  });

  it('rejects unsupported challenge URLs before rendering a provider link', async () => {
    const client = new WakeApiClient(
      async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'github-cli',
                label: 'GitHub CLI',
                environment: 'sandbox',
                canConnect: true,
                check: { status: 'unknown', detail: 'unknown', checkedAt: time },
                session: {
                  id: 'one',
                  connectionId: 'github-cli',
                  phase: 'awaiting-approval',
                  startedAt: time,
                  challenge: { url: 'https://evil.example', code: 'ABCD-1234' },
                },
              },
            ],
            meta: { asOf: time },
          }),
        ),
    );
    await expect(client.connections.list()).rejects.toThrow();
  });

  it('shows verification and terminal success without approval information', async () => {
    const view = fixture('verifying').mount();
    expect(await screen.findByText('Verifying connection')).toBeTruthy();
    view.unmount();
    fixture('succeeded').mount();
    await waitFor(() => expect(screen.getByText('Setup complete')).toBeTruthy());
    expect(screen.queryByRole('link', { name: 'GitHub device approval' })).toBeNull();
  });
});
