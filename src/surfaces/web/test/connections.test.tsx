import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WakeApiClient } from '../src/api/client.js';
import { decodeSetupSession } from '../src/api/connection-decoders.js';
import { ApiClientContext } from '../src/api/context.js';
import { ConnectionsPage } from '../src/features/connections/connections.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const time = '2026-11-28T16:00:00.000Z';

function fixture(
  phase?: string,
  canConnect = true,
  provider = {
    id: 'github-cli',
    label: 'GitHub CLI',
    challenge: {
      kind: 'device-code',
      url: 'https://github.com/login/device',
      code: 'ABCD-1234',
    } as { kind: string; url: string; code?: string },
  },
) {
  let currentPhase = phase;
  const requests: string[] = [];
  const bodies: string[] = [];
  const session = () => ({
    id: 'session-one',
    connectionId: provider.id,
    phase: currentPhase,
    startedAt: time,
    ...(currentPhase === 'awaiting-approval' ? { challenge: provider.challenge } : {}),
    ...(currentPhase === 'failed'
      ? { detail: 'Login completed, but git credential setup failed.' }
      : {}),
  });
  const client = new WakeApiClient(async (url, init) => {
    const path = String(url);
    requests.push(`${init?.method ?? 'GET'} ${path}`);
    if (path.endsWith('/commands/input')) bodies.push(String(init?.body));
    if (path.endsWith('/commands/connect')) currentPhase = 'awaiting-approval';
    if (path.endsWith('/commands/cancel')) currentPhase = 'cancelled';
    const data = path.endsWith('/connections')
      ? [
          {
            id: provider.id,
            label: provider.label,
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
  return { mount, requests, bodies };
}

describe('Connections page', () => {
  it('renders a second provider and a different code length through the same approval UI', async () => {
    fixture('awaiting-approval', true, {
      id: 'codex-cli',
      label: 'Codex CLI',
      challenge: {
        kind: 'device-code',
        url: 'https://auth.openai.com/codex/device',
        code: 'ABCD-12345',
      },
    }).mount();
    expect(await screen.findByText('ABCD-12345')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open approval page' }).getAttribute('href')).toBe(
      'https://auth.openai.com/codex/device',
    );
    expect(screen.getByRole('region', { name: 'Setup for Codex CLI' })).toBeTruthy();
  });
  it('renders a long browser-only URL without a code panel or copy action', async () => {
    const url =
      'https://accounts.example.test/oauth/authorize?state=' +
      'a'.repeat(500) +
      '&redirect_uri=https%3A%2F%2Faccounts.example.test%2Fcallback';
    fixture('awaiting-approval', true, {
      id: 'browser-example',
      label: 'Browser example',
      challenge: { kind: 'browser-link', url },
    }).mount();
    const link = await screen.findByRole('link', { name: 'Open sign-in page' });
    expect(link.getAttribute('href')).toBe(url);
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.queryByRole('button', { name: 'Copy code' })).toBeNull();
    expect(screen.queryByText('One-time code')).toBeNull();
    expect(
      screen.getByText('Open the sign-in page and choose the account you want Wake to use.'),
    ).toBeTruthy();
  });
  it('rejects unsupported interactions and credential-bearing or non-HTTPS links', () => {
    for (const challenge of [
      { kind: 'unsupported', url: 'https://example.test' },
      { kind: 'browser-link', url: 'javascript:alert(1)' },
      { kind: 'browser-link', url: 'http://example.test' },
      { kind: 'browser-link', url: 'https://user:secret@example.test' },
      { kind: 'device-code', url: 'https://example.test', code: 'bad\ncode' },
    ])
      expect(() =>
        decodeSetupSession({
          id: 'one',
          connectionId: 'example',
          phase: 'awaiting-approval',
          startedAt: time,
          challenge,
        }),
      ).toThrow();
  });
  it('does not log in automatically and shows the execution environment', async () => {
    const { mount, requests } = fixture();
    mount();
    expect(await screen.findByText('Sandbox (/home/wake)')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Connect' })).toBeTruthy();
    expect(requests.every((request) => request.startsWith('GET'))).toBe(true);
  });

  it('collects a pasted authorization code in a masked field and clears it after submit', async () => {
    const { mount, requests, bodies } = fixture('awaiting-approval', true, {
      id: 'claude-cli',
      label: 'Claude Code',
      challenge: {
        kind: 'code-input',
        url: 'https://claude.ai/oauth/authorize?opaque',
        label: 'Authorization code',
      } as never,
    });
    mount();
    const link = await screen.findByRole('link', { name: 'Open sign-in page' });
    expect(link.getAttribute('href')).toBe('https://claude.ai/oauth/authorize?opaque');
    const field = screen.getByLabelText('Authorization code') as HTMLInputElement;
    expect(field.type).toBe('password');
    expect(field.autocomplete).toBe('off');
    const submit = screen.getByRole('button', { name: 'Submit code' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(field, { target: { value: ' pasted#code ' } });
    fireEvent.click(submit);
    await waitFor(() =>
      expect(requests.some((request) => request.endsWith('/commands/input'))).toBe(true),
    );
    expect(JSON.parse(bodies[0]!)).toMatchObject({ value: 'pasted#code' });
    expect(field.value).toBe('');
  });
  it('starts approval, reattaches after refresh and cancels without displaying stale codes', async () => {
    const { mount, requests } = fixture();
    const view = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Connect' }));
    expect(await screen.findByText('ABCD-1234')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open approval page' }).getAttribute('href')).toBe(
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

  it('rejects unsafe challenge URLs before rendering a provider link', async () => {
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
                  challenge: { kind: 'device-code', url: 'javascript:alert(1)', code: 'ABCD-1234' },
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
    expect(screen.queryByRole('link', { name: 'Open approval page' })).toBeNull();
  });
  it('presents the approval task and copyable one-time code', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    fixture('awaiting-approval').mount();
    expect(await screen.findByRole('region', { name: 'Setup for GitHub CLI' })).toBeTruthy();
    expect(screen.getByText('Approve access in your browser')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
    expect(await screen.findByText('Code copied')).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith('ABCD-1234');
  });

  it('gives a manual copy instruction when clipboard access is unavailable', async () => {
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: async () => {
          throw new Error('denied');
        },
      },
    });
    fixture('awaiting-approval').mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Copy code' }));
    expect(await screen.findByText('Select the code above and copy it manually.')).toBeTruthy();
  });

  it('keeps troubleshooting details out of the initial configuration layout', async () => {
    fixture().mount();
    const summary = await screen.findByText('Connection details');
    expect(summary.closest('details')?.open).toBe(false);
    expect(screen.getByRole('heading', { name: 'Tool accounts' })).toBeTruthy();
    expect(screen.getByText('Not checked')).toBeTruthy();
    fireEvent.click(summary);
    expect(summary.closest('details')?.open).toBe(true);
  });
});
