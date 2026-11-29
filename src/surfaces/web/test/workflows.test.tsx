import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { WakeApiClient } from '../src/api/client.js';
import { App } from '../src/app/app.js';

const asOf = '2026-11-29T00:00:00.000Z';

const diagram = (id: string, closes: boolean) => ({
  id,
  label: id,
  direction: 'left-to-right',
  stages: [
    { id: 'only', label: 'Only', children: [], ...(closes ? { closesWorkItem: true } : {}) },
  ],
  transitions: [],
});

const detail = (
  name: string,
  role: string,
  overrides: { readonly definition?: object; readonly startedBy?: object } = {},
) => ({
  name,
  role,
  definition: {
    entry: 'only',
    diagram: diagram(name, name === 'main'),
    stages: [
      {
        id: 'only',
        activity: 'agent',
        runnerPool: 'light',
        routes: [{ outcome: 'done', target: 'done', concludesWork: name === 'main' }],
      },
    ],
    children: [],
    warnings: [],
    recentInstances: [],
    ...overrides.definition,
  },
  startedBy: {
    selectors: [],
    triggers: [],
    isDefault: false,
    parents: [],
    flags: [],
    ...overrides.startedBy,
  },
});

const bodies: Record<string, unknown> = {
  '/workflows': {
    workflows: [
      { name: 'main', role: 'root' },
      { name: 'pr-review', role: 'child' },
    ],
  },
  '/workflows/main': detail('main', 'root', {
    definition: {
      children: ['pr-review'],
      warnings: ['Workflow "main" stage "only": declared outcome "blocked" has no route.'],
      recentInstances: [
        { workflowInstanceId: 'wi-1', workItemKey: 'wk_demo', status: 'completed' },
      ],
    },
    startedBy: {
      selectors: [
        { position: 1, match: { tags: ['a'] }, matchMode: 'any', shadowedBy: [] },
        { position: 2, match: { tags: ['a'] }, matchMode: 'any', shadowedBy: [1] },
      ],
      triggers: [{ id: 'nightly', cron: '0 * * * *', capacityAvailable: true }],
      isDefault: true,
    },
  }),
  '/workflows/pr-review': detail('pr-review', 'child', {
    startedBy: { parents: ['main'] },
  }),
  '/workflows/lonely': detail('lonely', 'root', {
    startedBy: { flags: ['root workflow "lonely" is never selected (orphan)'] },
  }),
};

function client() {
  return new WakeApiClient(async (input) => {
    const path = String(input).replace(/^.*\/api\/v1/, '');
    return new Response(JSON.stringify({ data: bodies[path] ?? {}, meta: { asOf } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
}

function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <App client={client()} />
    </MemoryRouter>,
  );
}

describe('workflows screens', () => {
  afterEach(cleanup);

  it('lists workflows grouped by role, name only', async () => {
    renderAt('/workflows');

    const roots = (await screen.findByRole('heading', { name: 'Root workflows' })).closest(
      'section',
    )!;
    const children = screen.getByRole('heading', { name: 'Child workflows' }).closest('section')!;
    expect(within(roots).getByRole('link', { name: 'main' })).toBeTruthy();
    expect(within(children).getByRole('link', { name: 'pr-review' })).toBeTruthy();
    expect(within(roots).queryByRole('link', { name: 'pr-review' })).toBeNull();
  });

  it('splits the workflow into Overview, Stages, Started by and Instances tabs', async () => {
    renderAt('/workflows/main');

    const overview = await screen.findByRole('tabpanel');
    expect(within(overview).getByText('closes work item')).toBeTruthy();
    expect(within(overview).getByRole('link', { name: 'pr-review' }).getAttribute('href')).toBe(
      '/workflows/pr-review',
    );
    expect(within(overview).getByText(/declared outcome "blocked" has no route/)).toBeTruthy();
    cleanup();

    renderAt('/workflows/main?tab=stages');
    const stages = await screen.findByRole('tabpanel');
    expect(within(stages).getByText(/done → done \(closes work item\)/)).toBeTruthy();
    cleanup();

    renderAt('/workflows/main?tab=instances');
    const instances = await screen.findByRole('tabpanel');
    expect(within(instances).getByRole('link', { name: 'wk_demo' })).toBeTruthy();
    cleanup();

    renderAt('/workflows/main?tab=started-by');
    const startedBy = await screen.findByRole('tabpanel');
    expect(within(startedBy).getByRole('heading', { name: 'Started by' })).toBeTruthy();
    expect(within(startedBy).getByText(/#1:/)).toBeTruthy();
    expect(within(startedBy).getByText(/shadowed by selector 1/)).toBeTruthy();
    expect(within(startedBy).getByRole('link', { name: 'nightly' })).toBeTruthy();
    expect(within(startedBy).getByText(/cron 0 \* \* \* \*/)).toBeTruthy();
    expect(within(startedBy).getByText(/Default workflow when no selector matches/)).toBeTruthy();
    expect(within(startedBy).getByText('No workflow launches this one as a child')).toBeTruthy();
  });

  it('navigates from a child to its parent and renders empty states', async () => {
    renderAt('/workflows/pr-review?tab=started-by');
    const startedBy = await screen.findByRole('tabpanel');
    expect(within(startedBy).getByText('No selector starts this workflow')).toBeTruthy();
    expect(within(startedBy).getByText('No trigger starts this workflow')).toBeTruthy();
    await userEvent.setup().click(within(startedBy).getByRole('link', { name: 'main' }));
    expect(await screen.findByRole('heading', { name: 'main' })).toBeTruthy();
    expect(screen.getByText('root workflow')).toBeTruthy();
  });

  it('flags an orphan in Started by and shows empty instances', async () => {
    renderAt('/workflows/lonely?tab=started-by');
    const startedBy = await screen.findByRole('tabpanel');
    expect(within(startedBy).getByText(/never selected \(orphan\)/)).toBeTruthy();
    cleanup();
    renderAt('/workflows/lonely?tab=instances');
    expect(await screen.findByText('No instances yet')).toBeTruthy();
  });
});
