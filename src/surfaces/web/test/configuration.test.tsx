import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { WakeApiClient } from '../src/api/client.js';
import { App } from '../src/app/app.js';

describe('configuration page commands tab', () => {
  afterEach(cleanup);

  it('shows the effective configuration by default', async () => {
    render(
      <MemoryRouter initialEntries={['/configuration']}>
        <App client={client()} />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Read-only effective configuration/)).toBeTruthy();
    expect(screen.getByRole('main').firstElementChild?.getAttribute('role')).toBe('tablist');
    expect(
      within(screen.getByRole('tabpanel', { name: 'Configuration' })).getByRole('button', {
        name: 'Refresh configuration',
      }),
    ).toBeTruthy();
  });

  it('hosts Connections as a config tab, redirects the old route and has no nav link', async () => {
    render(
      <MemoryRouter initialEntries={['/connections']}>
        <App client={client()} />
      </MemoryRouter>,
    );
    const tab = await screen.findByRole('tab', { name: 'Connections' });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel', { name: 'Connections' })).toBeTruthy();
    expect(
      within(screen.getByRole('navigation', { name: 'Utilities' })).queryByRole('link', {
        name: /Connections/,
      }),
    ).toBeNull();
  });

  it('shows configured workflow definitions only on the workflows tab', async () => {
    render(
      <MemoryRouter initialEntries={['/configuration']}>
        <App client={client()} />
      </MemoryRouter>,
    );

    expect(screen.queryByRole('link', { name: 'dark-factory' })).toBeNull();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Workflows' }));

    expect(await screen.findByRole('link', { name: 'dark-factory' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Root workflows' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Child workflows' })).toBeTruthy();
  });

  it('shows workflows without waiting for the configuration read', async () => {
    render(
      <MemoryRouter initialEntries={['/configuration']}>
        <App client={loadingClient()} />
      </MemoryRouter>,
    );

    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Workflows' }));

    expect(await screen.findByRole('link', { name: 'dark-factory' })).toBeTruthy();
    expect(screen.queryByText('Loading redacted configuration')).toBeNull();
  });

  it('lists built-in and configured commands per adapter on the commands tab', async () => {
    render(
      <MemoryRouter initialEntries={['/configuration']}>
        <App client={client()} />
      </MemoryRouter>,
    );

    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Commands' }));

    const panel = await screen.findByRole('tabpanel', { name: 'Commands' });
    expect(within(panel).getByText('github')).toBeTruthy();
    expect(within(panel).getByText('/approved')).toBeTruthy();
    expect(within(panel).getByText('/accepted')).toBeTruthy();
    expect(within(panel).getByText('/changes')).toBeTruthy();
    expect(within(panel).getByText('/retry')).toBeTruthy();
    expect(within(panel).getByText('/deploy')).toBeTruthy();
  });

  it('shows protected webhook setup instructions only on the webhooks tab', async () => {
    render(
      <MemoryRouter initialEntries={['/configuration']}>
        <App client={client()} />
      </MemoryRouter>,
    );

    expect(screen.queryByText('Signing secret:')).toBeNull();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Webhooks' }));

    const panel = await screen.findByRole('tabpanel', { name: 'Webhooks' });
    expect(within(panel).getByText('atolis-hq/wake')).toBeTruthy();
    expect(within(panel).getByText('https://wake.example/webhooks/github')).toBeTruthy();
    expect(within(panel).getByText('secret-value')).toBeTruthy();
  });
});

function client() {
  const asOf = '2026-08-18T10:00:00.000Z';
  return new WakeApiClient(async (input) => {
    const url = String(input);
    const body = url.endsWith('/system/configuration')
      ? { data: { configuration: {} }, meta: { asOf } }
      : url.endsWith('/system/webhooks')
        ? {
            data: {
              adapters: [
                {
                  adapter: 'github',
                  provider: 'github',
                  hooks: [
                    {
                      scope: 'atolis-hq/wake',
                      endpoint: 'https://wake.example/webhooks/github',
                      events: ['issues'],
                      secret: 'secret-value',
                    },
                  ],
                },
              ],
            },
            meta: { asOf },
          }
        : url.endsWith('/workflows')
          ? { data: { workflows: [{ name: 'dark-factory', role: 'root' }] }, meta: { asOf } }
          : url.endsWith('/system/commands')
            ? {
                data: {
                  adapters: [
                    {
                      adapter: 'github',
                      provider: 'github',
                      commands: [
                        { syntax: '/approved' },
                        { syntax: '/accepted' },
                        { syntax: '/changes' },
                        { syntax: '/retry' },
                        { syntax: '/deploy' },
                      ],
                    },
                  ],
                },
                meta: { asOf },
              }
            : { data: {}, meta: { asOf } };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
}

function loadingClient() {
  return new WakeApiClient(async (input) => {
    if (String(input).endsWith('/system/configuration')) return new Promise<Response>(() => {});
    const body = String(input).endsWith('/workflows')
      ? {
          data: { workflows: [{ name: 'dark-factory', role: 'root' }] },
          meta: { asOf: '2026-08-18T10:00:00.000Z' },
        }
      : { data: {}, meta: { asOf: '2026-08-18T10:00:00.000Z' } };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
}

function diagram() {
  return {
    id: 'dark-factory',
    label: 'Dark Factory',
    direction: 'left-to-right',
    stages: [{ id: 'refine', label: 'Refine', children: [] }],
    transitions: [],
  };
}
