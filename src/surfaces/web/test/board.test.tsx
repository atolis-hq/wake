import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { BoardActiveRunPhaseValue } from '../../api/contracts/index.js';
import { WakeApiClient } from '../src/api/client.js';
import { decodeBoardCard } from '../src/api/decoders.js';
import { App } from '../src/app/app.js';

const asOf = '2026-07-31T10:00:00.000Z';

function boardClient(fetchSpy?: (url: string) => void, extra: readonly object[] = []) {
  const items = [
    {
      workItemKey: 'wk_a',
      workItemId: 'work-a',
      objective: 'Alpha',
      condition: 'ready',
      frozen: true,
      extendEligible: true,
      workflowName: 'delivery',
      stage: 'implement',
      dwellSince: asOf,
      runCount: 1,
      lastRunAt: asOf,
      lastRunAgeMs: 125_000,
      totalTokens: 0,
      totalCostUsd: 0,
      totalDurationMs: 300_000,
      activeRuns: {
        'run-pr-review': {
          action: 'pr-review',
          runnerName: 'fake',
          startedAt: asOf,
          elapsedMs: 12_000,
          phase: BoardActiveRunPhaseValue.Starting,
        },
        'run-implementation': {
          action: 'implement',
          runnerName: 'codex',
          startedAt: asOf,
          elapsedMs: 8_000,
          phase: BoardActiveRunPhaseValue.Started,
        },
      },
    },
    {
      workItemKey: 'wk_b',
      workItemId: 'work-b',
      objective: 'Beta',
      condition: 'ready',
      workflowName: 'delivery',
      stage: 'implement',
      dwellSince: asOf,
      runCount: 1,
      totalTokens: 0,
      totalCostUsd: 0,
      totalDurationMs: 0,
    },
    {
      workItemKey: 'wk_c',
      workItemId: 'work-c',
      objective: 'Gamma',
      condition: 'finished',
      workflowName: 'delivery',
      stage: 'done',
      dwellSince: asOf,
      runCount: 1,
      totalTokens: 0,
      totalCostUsd: 0,
      totalDurationMs: 0,
    },
    ...extra,
  ];
  return new WakeApiClient(async (input) => {
    const url = String(input);
    fetchSpy?.(url);
    const body = url.includes('/board')
      ? {
          items,
          conditionCounts: { ready: 2, finished: 1 },
          page: { nextCursor: null, hasMore: false },
          meta: { asOf },
        }
      : { data: { dispatchPaused: false, updatedAt: asOf }, meta: { asOf } };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
}

describe('board', () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it('fits all five columns on desktop and stacks them on mobile', () => {
    const stylesheet = readFileSync(
      resolve(process.cwd(), 'src/features/features.module.css'),
      'utf8',
    );

    expect(stylesheet).toMatch(
      /\.board\s*\{[^}]*grid-template-columns:\s*repeat\(5,\s*minmax\(0,\s*1fr\)\)/s,
    );
    expect(stylesheet).toMatch(
      /\.boardWithCollapsedColumn\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)\s*2\.65rem/s,
    );
    expect(stylesheet).toMatch(/\.columnCollapsed h2\s*\{\s*display:\s*none;/s);
    expect(stylesheet).toMatch(
      /@media\s*\(max-width:\s*42rem\)[\s\S]*?\.board\s*\{[^}]*display:\s*block/s,
    );
  });

  it('keeps semantic colors on outlined board status chips', () => {
    const stylesheet = readFileSync(
      resolve(process.cwd(), 'src/components/components.module.css'),
      'utf8',
    );

    expect(stylesheet).toMatch(/\.chipOutline\.bad\s*\{[^}]*color:\s*var\(--bad\)/s);
    expect(stylesheet).toMatch(/\.chipOutline\.cold\s*\{[^}]*color:\s*#7dd3fc/s);
  });

  it('labels every column with its item count and keeps empty columns visible', async () => {
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={boardClient()} />
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole('heading', { name: 'Ready (2)' }, { timeout: 5_000 }),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Finished (1)' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Error (0)' })).toBeTruthy();
  });

  it('marks delegated children with their parent and counts children on the parent', async () => {
    const card = (workItemKey: string, objective: string, extra: object) => ({
      workItemKey,
      workItemId: workItemKey,
      objective,
      condition: 'ready',
      dwellSince: asOf,
      runCount: 0,
      totalTokens: 0,
      totalCostUsd: 0,
      totalDurationMs: 0,
      ...extra,
    });
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App
          client={boardClient(undefined, [
            card('wk_parent', 'Ship the stack', { childCount: 2 }),
            card('wk_child', 'Add a.txt', {
              parentWorkItemKey: 'wk_parent',
              prerequisiteWait: {
                reason: 'Prerequisite inputs have not been pinned',
                prerequisites: [
                  { assignmentId: 'base', output: 'change', condition: 'delivery-ready' },
                ],
              },
            }),
            card('wk_orphan', 'Add b.txt', { parentWorkItemKey: 'wk_elsewhere', superseded: true }),
          ])}
        />
      </MemoryRouter>,
    );

    const parent = await screen.findByRole('listitem', { name: 'Ship the stack' });
    expect(within(parent).getByText('2 children')).toBeTruthy();
    expect(within(parent).queryByText(/Child of/)).toBeNull();
    const child = screen.getByRole('listitem', { name: 'Add a.txt' });
    expect(within(child).getByText('Child of Ship the stack')).toBeTruthy();
    expect(child.className).toContain('cardChild');
    expect(within(child).getByText('queued, waiting on base/change')).toBeTruthy();
    expect(screen.getByText('superseded')).toBeTruthy();
    // A parent outside the loaded page still marks the card as delegated work.
    expect(
      within(screen.getByRole('listitem', { name: 'Add b.txt' })).getByText('Delegated child'),
    ).toBeTruthy();
    expect(
      within(screen.getByRole('listitem', { name: 'Alpha' })).queryByText(/children?$/),
    ).toBeNull();
  });

  it('shows a delegating parent as waiting on its children instead of its held run outcome', async () => {
    const card = (workItemKey: string, objective: string, extra: object) => ({
      workItemKey,
      workItemId: workItemKey,
      objective,
      condition: 'active',
      dwellSince: asOf,
      runCount: 1,
      lastRunOutcome: 'blocked',
      totalTokens: 0,
      totalCostUsd: 0,
      totalDurationMs: 0,
      ...extra,
    });
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App
          client={boardClient(undefined, [
            card('wk_waiting', 'Ship the stack', {
              childCount: 5,
              delegationWait: { total: 5, finished: 1, needsAttention: 0 },
            }),
            card('wk_attention', 'Ship the other stack', {
              condition: 'needs-input',
              childCount: 2,
              delegationWait: { total: 2, finished: 0, needsAttention: 1, escalated: true },
            }),
          ])}
        />
      </MemoryRouter>,
    );

    const waiting = await screen.findByRole('listitem', { name: 'Ship the stack' });
    expect(within(waiting).getByText('waiting on children: 1/5 finished')).toBeTruthy();
    expect(within(waiting).queryByText('blocked')).toBeNull();
    expect(within(waiting).queryByText(/children blocked|child blocked/)).toBeNull();
    const attention = screen.getByRole('listitem', { name: 'Ship the other stack' });
    expect(within(attention).getByText('waiting on children: 0/2 finished')).toBeTruthy();
    expect(within(attention).getByText('1 child blocked').className).toContain('warning');
    expect(within(attention).getByText('question for a human')).toBeTruthy();
  });

  it('shows delegated work held by a frozen parent or ancestor as frozen', async () => {
    const card = (workItemKey: string, objective: string, extra: object) => ({
      workItemKey,
      workItemId: workItemKey,
      objective,
      condition: 'ready',
      dwellSince: asOf,
      runCount: 0,
      totalTokens: 0,
      totalCostUsd: 0,
      totalDurationMs: 0,
      ...extra,
    });
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App
          client={boardClient(undefined, [
            card('wk_root', 'Frozen root', { frozen: true, childCount: 1 }),
            card('wk_mid', 'Held child', {
              parentWorkItemKey: 'wk_root',
              frozenAncestorWorkItemKey: 'wk_root',
            }),
            card('wk_leaf', 'Held grandchild', {
              parentWorkItemKey: 'wk_mid',
              frozenAncestorWorkItemKey: 'wk_root',
            }),
          ])}
        />
      </MemoryRouter>,
    );

    const child = await screen.findByRole('listitem', { name: 'Held child' });
    expect(within(child).getByText('parent frozen').className).toContain('cold');
    const grandchild = screen.getByRole('listitem', { name: 'Held grandchild' });
    expect(within(grandchild).getByText('ancestor frozen')).toBeTruthy();
    const root = screen.getByRole('listitem', { name: 'Frozen root' });
    expect(within(root).getByText('frozen')).toBeTruthy();
    expect(within(root).queryByText(/(parent|ancestor) frozen/)).toBeNull();
  });

  it('decodes the optional delegation wait on board cards', () => {
    const base = {
      workItemKey: 'wk_d',
      workItemId: 'work-d',
      objective: 'Delegating',
      condition: 'active',
      dwellSince: asOf,
      runCount: 0,
      totalTokens: 0,
      totalCostUsd: 0,
      totalDurationMs: 0,
      activeRuns: {},
    };
    expect(
      decodeBoardCard({ ...base, delegationWait: { total: 3, finished: 2, needsAttention: 0 } })
        .delegationWait,
    ).toEqual({ total: 3, finished: 2, needsAttention: 0 });
    expect(decodeBoardCard(base)).not.toHaveProperty('delegationWait');
    expect(() => decodeBoardCard({ ...base, delegationWait: { total: 'x' } })).toThrow();
    const prerequisite = { assignmentId: 'base', output: 'change', condition: 'delivery-ready' };
    for (const field of ['assignmentId', 'output', 'condition']) {
      expect(() =>
        decodeBoardCard({
          ...base,
          prerequisiteWait: {
            prerequisites: [prerequisite, { ...prerequisite, [field]: 42 }],
          },
        }),
      ).toThrow(`prerequisiteWait.prerequisites[1].${field}`);
    }
  });

  it('renders each card as a link to its work item key route', async () => {
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={boardClient()} />
      </MemoryRouter>,
    );
    const card = await screen.findByRole('listitem', { name: 'Alpha' });
    const link = within(card).getByRole('link', { name: /Alpha/ });
    expect(link.getAttribute('href')).toBe('/work/wk_a');
    expect(link.className).toContain('cardLink');
  });

  it('shows run count, last-run recency, total duration, cost, and tokens on the stats line', async () => {
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={boardClient()} />
      </MemoryRouter>,
    );
    const card = await screen.findByRole('listitem', { name: 'Alpha' });
    expect(
      within(card).getByText('1 runs · last run 2m ago · 5m total · $0.0000 ·', {
        exact: false,
      }),
    ).toBeTruthy();
  });
  it('shows every active run and no indicator for a work item without one', async () => {
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={boardClient()} />
      </MemoryRouter>,
    );
    const active = await screen.findByRole('listitem', { name: 'Alpha' });
    const inactive = screen.getByRole('listitem', { name: 'Beta' });
    expect(within(active).getByText('pr-review Starting')).toBeTruthy();
    expect(within(active).getByText('implement Running')).toBeTruthy();
    expect(within(active).getByTestId('active-run-dot-run-pr-review').dataset.activeRun).toBe(
      'true',
    );
    expect(within(inactive).queryByText(/running/i)).toBeNull();
  });

  it('rejects active runs with an invalid phase from the board API', () => {
    expect(() =>
      decodeBoardCard({
        workItemKey: 'wk_invalid',
        workItemId: 'work-invalid',
        objective: 'Invalid phase',
        condition: 'active',
        dwellSince: asOf,
        runCount: 1,
        totalTokens: 0,
        totalCostUsd: 0,
        totalDurationMs: 0,
        activeRuns: {
          'run-invalid': {
            action: 'implement',
            startedAt: asOf,
            elapsedMs: 1,
            phase: 'queued',
          },
        },
      }),
    ).toThrow(/phase/);
  });
  it('shows the last run outcome returned by the board API', async () => {
    const client = new WakeApiClient(async (input) => {
      const body = String(input).includes('/board')
        ? {
            items: [
              {
                workItemKey: 'wk_failed',
                workItemId: 'work-failed',
                objective: 'Failed work',
                condition: 'error',
                dwellSince: asOf,
                runCount: 1,
                lastRunOutcome: 'failed',
                totalTokens: 0,
                totalCostUsd: 0,
                totalDurationMs: 0,
              },
            ],
            conditionCounts: { error: 1 },
            page: { nextCursor: null, hasMore: false },
            meta: { asOf },
          }
        : { data: { dispatchPaused: false, updatedAt: asOf }, meta: { asOf } };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={client} />
      </MemoryRouter>,
    );

    const outcome = await screen.findByText('failed');
    expect(outcome.className).toContain('chip');
    expect(outcome.className).toContain('chipOutline');
    expect(outcome.className).toContain('bad');
  });
  it('uses a distinct icon and colour for a clarification outcome', async () => {
    const client = new WakeApiClient(async (input) => {
      const body = String(input).includes('/board')
        ? {
            items: [
              {
                workItemKey: 'wk_clarification',
                workItemId: 'work-clarification',
                objective: 'Clarification needed',
                condition: 'needs-input',
                dwellSince: asOf,
                runCount: 1,
                lastRunOutcome: 'NEEDS_CLARIFICATION',
                totalTokens: 0,
                totalCostUsd: 0,
                totalDurationMs: 0,
              },
            ],
            conditionCounts: { 'needs-input': 1 },
            page: { nextCursor: null, hasMore: false },
            meta: { asOf },
          }
        : { data: { dispatchPaused: false, updatedAt: asOf }, meta: { asOf } };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={client} />
      </MemoryRouter>,
    );

    const outcome = await screen.findByText('needs clarification');
    expect(outcome.className).toContain('info');
    expect(outcome.querySelector('path')?.getAttribute('d')).toContain('a1.9');
  });
  it('does not show the last run outcome badge when it is done', async () => {
    const client = new WakeApiClient(async (input) => {
      const body = String(input).includes('/board')
        ? {
            items: [
              {
                workItemKey: 'wk_done',
                workItemId: 'work-done',
                objective: 'Done work',
                condition: 'finished',
                dwellSince: asOf,
                runCount: 1,
                lastRunOutcome: 'done',
                totalTokens: 0,
                totalCostUsd: 0,
                totalDurationMs: 0,
              },
            ],
            conditionCounts: { finished: 1 },
            page: { nextCursor: null, hasMore: false },
            meta: { asOf },
          }
        : { data: { dispatchPaused: false, updatedAt: asOf }, meta: { asOf } };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={client} />
      </MemoryRouter>,
    );

    const card = await screen.findByRole('listitem', { name: 'Done work' });
    expect(within(card).queryByText('done')).toBeNull();
  });
  it('shows an awaiting approval status for work in the Needs Input column', async () => {
    const client = new WakeApiClient(async (input) => {
      const url = String(input);
      const body = url.includes('/board')
        ? {
            items: [
              {
                workItemKey: 'wk_approval',
                workItemId: 'work-approval',
                objective: 'Approval required',
                condition: 'needs-input',
                awaitingApproval: true,
                dwellSince: asOf,
                runCount: 1,
                totalTokens: 0,
                totalCostUsd: 0,
                totalDurationMs: 0,
              },
            ],
            conditionCounts: { 'needs-input': 1 },
            page: { nextCursor: null, hasMore: false },
            meta: { asOf },
          }
        : { data: { dispatchPaused: false, updatedAt: asOf }, meta: { asOf } };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={client} />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: 'Needs Input (1)' })).toBeTruthy();
    expect(screen.getByText('awaiting approval')).toBeTruthy();
  });

  it('shows a frozen indicator only for a frozen work item', async () => {
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={boardClient()} />
      </MemoryRouter>,
    );

    const frozen = await screen.findByRole('listitem', { name: 'Alpha' });
    const unfrozen = screen.getByRole('listitem', { name: 'Beta' });

    const indicator = within(frozen).getByTitle(
      'Automatic progress is paused while this work item is frozen',
    );
    expect(indicator.textContent).toContain('frozen');
    expect(indicator.className).toContain('chip');
    expect(indicator.className).toContain('chipOutline');
    expect(indicator.className).toContain('cold');
    expect(within(unfrozen).queryByText('frozen')).toBeNull();
  });

  it('shows a needs-extension badge only for an extension-eligible work item', async () => {
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={boardClient()} />
      </MemoryRouter>,
    );

    const eligible = await screen.findByRole('listitem', { name: 'Alpha' });
    const ineligible = screen.getByRole('listitem', { name: 'Beta' });

    expect(within(eligible).getByTitle('A gate-budget extension is needed').textContent).toContain(
      'Needs extension',
    );
    expect(within(ineligible).queryByText('Needs extension')).toBeNull();
  });

  it('requests only the work item collection, never a second collection to join', async () => {
    const seen: string[] = [];
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={boardClient((url) => seen.push(url))} />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Ready (2)' });
    expect(seen.filter((url) => url.includes('/workflow-instances'))).toEqual([]);
    expect(seen.filter((url) => url.includes('/resources'))).toEqual([]);
  });

  it('collapses the finished column, hides its cards, and persists the choice', async () => {
    const user = userEvent.setup();
    window.localStorage.clear();
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={boardClient()} />
      </MemoryRouter>,
    );
    const toggle = await screen.findByRole('button', { name: 'Collapse Finished' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await user.click(toggle);

    expect(screen.queryByRole('link', { name: 'Gamma' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Expand Finished' }).getAttribute('aria-expanded'),
    ).toBe('false');
    expect(window.localStorage.getItem('wake:board:collapsed-columns')).toBe('["finished"]');
  });

  it('restores collapsed columns from storage on first render', async () => {
    window.localStorage.setItem('wake:board:collapsed-columns', '["finished"]');
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={boardClient()} />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('button', { name: 'Expand Finished' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Gamma' })).toBeNull();
    window.localStorage.clear();
  });

  it('only makes the finished column collapsible on desktop', async () => {
    window.localStorage.setItem('wake:board:collapsed-columns', '["ready"]');
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={boardClient()} />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('button', { name: 'Collapse Finished' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Collapse Ready' })).toBeNull();
    expect(within(screen.getByRole('main')).getByRole('link', { name: /Alpha/ })).toBeTruthy();
    window.localStorage.clear();
  });

  it('shows no swimlane headers by default', async () => {
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={boardClient()} />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Ready (2)' });
    expect(screen.queryByText(/delivery \(\d/)).toBeNull();
  });

  it('groups cards into alphabetically ordered swimlanes by workflow', async () => {
    const user = userEvent.setup();
    const client = new WakeApiClient(async (input) => {
      const url = String(input);
      const body = url.includes('/board')
        ? {
            items: [
              {
                workItemKey: 'wk_zebra',
                workItemId: 'work-zebra',
                objective: 'Zebra work',
                condition: 'ready',
                workflowName: 'zebra-flow',
                dwellSince: asOf,
                runCount: 1,
                totalTokens: 0,
                totalCostUsd: 0,
                totalDurationMs: 0,
              },
              {
                workItemKey: 'wk_apple',
                workItemId: 'work-apple',
                objective: 'Apple work',
                condition: 'ready',
                workflowName: 'apple-flow',
                dwellSince: asOf,
                runCount: 1,
                totalTokens: 0,
                totalCostUsd: 0,
                totalDurationMs: 0,
              },
            ],
            conditionCounts: { ready: 2 },
            page: { nextCursor: null, hasMore: false },
            meta: { asOf },
          }
        : { data: { dispatchPaused: false, updatedAt: asOf }, meta: { asOf } };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={client} />
      </MemoryRouter>,
    );
    await screen.findByRole('listitem', { name: 'Zebra work' });
    await user.selectOptions(screen.getByLabelText('Group by'), 'workflowName');

    const laneButtons = screen
      .getAllByRole('button')
      .map((node) => node.textContent?.replace(/[▸▾]/g, ''))
      .filter((text) => text === 'apple-flow (1)' || text === 'zebra-flow (1)');
    expect(laneButtons).toEqual(['apple-flow (1)', 'zebra-flow (1)']);
  });

  it('buckets items missing a workflow or stage under a fallback swimlane', async () => {
    const user = userEvent.setup();
    const client = new WakeApiClient(async (input) => {
      const url = String(input);
      const body = url.includes('/board')
        ? {
            items: [
              {
                workItemKey: 'wk_unset',
                workItemId: 'work-unset',
                objective: 'Unassigned work',
                condition: 'ready',
                dwellSince: asOf,
                runCount: 1,
                totalTokens: 0,
                totalCostUsd: 0,
                totalDurationMs: 0,
              },
            ],
            conditionCounts: { ready: 1 },
            page: { nextCursor: null, hasMore: false },
            meta: { asOf },
          }
        : { data: { dispatchPaused: false, updatedAt: asOf }, meta: { asOf } };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={client} />
      </MemoryRouter>,
    );
    await screen.findByRole('listitem', { name: 'Unassigned work' });
    await user.selectOptions(screen.getByLabelText('Group by'), 'stage');

    expect(await screen.findByRole('heading', { name: 'No stage (1)' })).toBeTruthy();
  });

  it('groups by repository alphabetically with a trailing fallback group', async () => {
    const user = userEvent.setup();
    window.localStorage.clear();
    const card = (key: string, repository?: string) => ({
      workItemKey: `wk_${key}`,
      workItemId: `work-${key}`,
      objective: `${key} work`,
      condition: 'ready',
      ...(repository === undefined ? {} : { repository }),
      dwellSince: asOf,
      runCount: 1,
      totalTokens: 0,
      totalCostUsd: 0,
      totalDurationMs: 0,
    });
    const client = new WakeApiClient(async (input) => {
      const body = String(input).includes('/board')
        ? {
            items: [
              card('none'),
              card('z', 'org/zeta'),
              card('a1', 'org/alpha'),
              { ...card('child', 'org/alpha'), parentWorkItemKey: 'wk_a1', runCount: 0 },
            ],
            conditionCounts: { ready: 4 },
            page: { nextCursor: null, hasMore: false },
            meta: { asOf },
          }
        : { data: { dispatchPaused: false, updatedAt: asOf }, meta: { asOf } };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={client} />
      </MemoryRouter>,
    );
    await screen.findByRole('listitem', { name: 'z work' });
    await user.selectOptions(screen.getByLabelText('Group by'), 'repository');

    const lanes = screen
      .getAllByRole('button')
      .map((node) => node.textContent?.replace(/[▸▾]/g, ''))
      .filter((text) => /\(\d+\)$/.test(text ?? '') && /org\/|No repository/.test(text ?? ''));
    expect(lanes).toEqual(['org/alpha (2)', 'org/zeta (1)', 'No repository (1)']);
    const parent = screen.getByRole('listitem', { name: 'a1 work' });
    const child = screen.getByRole('listitem', { name: 'child work' });
    expect(parent.closest('section')).toBe(child.closest('section'));
    expect(window.localStorage.getItem('wake:board:group-by')).toBe('repository');
    window.localStorage.clear();
  });

  it('decodes the optional repository on board cards', () => {
    const base = {
      workItemKey: 'wk_r',
      workItemId: 'work-r',
      objective: 'Repo',
      condition: 'ready',
      dwellSince: asOf,
      runCount: 0,
      totalTokens: 0,
      totalCostUsd: 0,
      totalDurationMs: 0,
      activeRuns: {},
    };
    expect(decodeBoardCard({ ...base, repository: 'org/a' }).repository).toBe('org/a');
    expect(decodeBoardCard(base)).not.toHaveProperty('repository');
  });

  it('persists the selected grouping and restores it on the next render', async () => {
    const user = userEvent.setup();
    window.localStorage.clear();
    const { unmount } = render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={boardClient()} />
      </MemoryRouter>,
    );
    await screen.findByRole('listitem', { name: 'Alpha' });
    await user.selectOptions(screen.getByLabelText('Group by'), 'stage');
    expect(window.localStorage.getItem('wake:board:group-by')).toBe('stage');
    unmount();

    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={boardClient()} />
      </MemoryRouter>,
    );
    const select = await screen.findByLabelText<HTMLSelectElement>('Group by');
    expect(select.value).toBe('stage');
    window.localStorage.clear();
  });

  it('collapses a swimlane from its heading and restores it for the same grouping', async () => {
    const user = userEvent.setup();
    window.localStorage.clear();
    const { unmount } = render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={boardClient()} />
      </MemoryRouter>,
    );
    await screen.findByRole('listitem', { name: 'Alpha' });
    await user.selectOptions(screen.getByLabelText('Group by'), 'workflowName');

    const laneToggle = screen.getByRole('button', { name: 'delivery (3)' });
    expect(laneToggle.getAttribute('aria-expanded')).toBe('true');
    await user.click(laneToggle);
    expect(screen.queryByRole('link', { name: 'Alpha' })).toBeNull();
    expect(screen.getByRole('button', { name: 'delivery (3)' }).getAttribute('aria-expanded')).toBe(
      'false',
    );
    expect(window.localStorage.getItem('wake:board:collapsed-swimlanes')).toBe(
      JSON.stringify([JSON.stringify(['workflowName', 'delivery'])]),
    );
    unmount();

    render(
      <MemoryRouter initialEntries={['/board']}>
        <App client={boardClient()} />
      </MemoryRouter>,
    );
    expect(
      (await screen.findByRole('button', { name: 'delivery (3)' })).getAttribute('aria-expanded'),
    ).toBe('false');
    expect(screen.queryByRole('link', { name: 'Alpha' })).toBeNull();
    window.localStorage.clear();
  });
});

it('shows a failed workflow indicator and safe reason on its board card', async () => {
  render(
    <MemoryRouter initialEntries={['/board']}>
      <App
        client={boardClient(undefined, [
          {
            workItemKey: 'wk_failed',
            workItemId: 'work-failed',
            objective: 'Failed merge',
            condition: 'error',
            displayStatus: 'failed',
            blockReason: 'unconfigured outcome blocked',
            dwellSince: asOf,
            runCount: 1,
            totalTokens: 0,
            totalCostUsd: 0,
            totalDurationMs: 0,
          },
        ])}
      />
    </MemoryRouter>,
  );
  const card = await screen.findByRole('listitem', { name: 'Failed merge' });
  expect(within(card).getByText('failed')).toBeTruthy();
  expect(within(card).getByText('unconfigured outcome blocked')).toBeTruthy();
  expect(within(card).queryByText('github-error')).toBeNull();
});
