import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DashboardPanelId } from '../../api/contracts/analytics-dashboard.js';
import { WakeApiClient } from '../src/api/client.js';
import { ApiClientContext } from '../src/api/context.js';
import { storageKey } from '../src/features/analytics-dashboard/dashboard-state.js';
import { WorkflowPerformancePreview } from '../src/features/analytics-dashboard/workflow-performance.js';
import {
  fixtureEnvelope,
  fixtureQueryFromUrl,
  panelFixture,
  type DashboardScenario,
} from './fixtures/workflow-dashboard.js';

beforeAll(() => {
  // Recharts measures its container; jsdom has no layout engine.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

interface Call {
  readonly panel: DashboardPanelId;
  readonly params: URLSearchParams;
}
let calls: Call[];
let scenario: DashboardScenario;
/** Per-panel behaviour: a promise holds the response; an Error fails it. */
let hold: Partial<Record<DashboardPanelId, Promise<void>>>;
let fail: Partial<Record<DashboardPanelId, 'error' | 'building'>>;

const problem = (status: number, code?: string) =>
  new Response(
    JSON.stringify({
      type: 'about:blank',
      title: 'Unavailable',
      status,
      ...(code ? { code } : {}),
    }),
    { status },
  );

const fetcher: typeof fetch = async (input) => {
  const url = new URL(String(input), 'http://wake.test');
  const { panel, query } = fixtureQueryFromUrl(url);
  calls.push({ panel, params: url.searchParams });
  await hold[panel];
  const failure = fail[panel];
  if (failure === 'error') return problem(500);
  if (failure === 'building') return problem(503, 'analytics-not-ready');
  return new Response(JSON.stringify(fixtureEnvelope(panelFixture(panel, query, scenario))));
};

function Location() {
  return <output data-testid="search">{useLocation().search}</output>;
}

let clock: number;
function mount(initial = '/observability/preview') {
  render(
    <MemoryRouter initialEntries={[initial]}>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ApiClientContext.Provider value={new WakeApiClient(fetcher)}>
          <WorkflowPerformancePreview now={() => new Date(clock)} />
          <Location />
        </ApiClientContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}
const panel = (name: string) => within(screen.getByRole('region', { name }));
/** Panels replace their loading region when data arrives, so always re-query the live node. */
const until = <Result,>(name: string, query: (scope: ReturnType<typeof panel>) => Result) =>
  waitFor(() => query(panel(name)));
const stagesTable = () =>
  screen.findByRole('table', { name: 'Runs by stage and activity', hidden: true });
const callsFor = (panel: DashboardPanelId) => calls.filter((call) => call.panel === panel);

beforeEach(() => {
  calls = [];
  hold = {};
  fail = {};
  scenario = 'partial-usd';
  clock = Date.parse('2026-11-29T12:00:00.500Z');
  localStorage.clear();
});
afterEach(cleanup);

describe('Workflow performance preview', () => {
  it('renders each panel from its own request with one captured absolute end', async () => {
    mount();
    await until('Summary', (p) => p.getByRole('group', { name: 'Runs started' }));
    for (const name of ['Failure rate', 'Blocked + Waiting', 'Median run duration'])
      expect(panel('Summary').getByRole('group', { name })).toBeTruthy();
    await until('Outcomes and reliability', (p) =>
      p.getByRole('button', { name: 'Show data table' }),
    );
    await until('Resource trend', (p) => p.getByRole('button', { name: 'Show data table' }));
    await stagesTable();

    expect(calls.map((call) => call.panel).sort()).toEqual([
      'outcomes',
      'resources',
      'stages',
      'summary',
    ]);
    expect(new Set(calls.map((call) => call.params.get('to')))).toEqual(
      new Set(['2026-11-29T12:00:00.000Z']),
    );
    // Each panel sends only what it depends on.
    expect(callsFor('summary')[0]!.params.has('resource')).toBe(false);
    expect(callsFor('summary')[0]!.params.has('resolution')).toBe(false);
    expect(callsFor('outcomes')[0]!.params.has('resource')).toBe(false);
    expect(callsFor('stages')[0]!.params.has('resolution')).toBe(false);
    expect(callsFor('resources')[0]!.params.get('resource')).toBe('duration');
    expect(callsFor('summary')[0]!.params.get('window')).toBe('7d');
  });

  it('states the selection and data freshness once, on the page', async () => {
    mount();
    await waitFor(() => expect(screen.getByText(/Data updated/)).toBeTruthy());
    expect(screen.getByText(/168 hours to/)).toBeTruthy();
    // Panels stay quiet about their cohort unless they are showing a previous result.
    expect(panel('Summary').queryByText(/Previous result/)).toBeNull();
  });

  it('keeps the other panels and the controls usable while stages is slow', async () => {
    let release!: () => void;
    hold.stages = new Promise<void>((resolve) => (release = resolve));
    mount();
    await until('Summary', (p) => p.getByRole('group', { name: 'Runs started' }));
    await until('Outcomes and reliability', (p) =>
      p.getByRole('button', { name: 'Show data table' }),
    );
    expect(panel('Stages and activities').getByText('Loading stages and activities…')).toBeTruthy();

    const summaryCalls = callsFor('summary').length;
    const outcomeCalls = callsFor('outcomes').length;
    await userEvent.click(panel('Resource trend').getByRole('radio', { name: 'Reported USD' }));
    expect(
      panel('Stages and activities').getByRole('radio', { name: 'Reported USD' }),
    ).toHaveProperty('checked', true);
    await waitFor(() => expect(callsFor('resources').at(-1)!.params.get('resource')).toBe('usd'));
    // Resource only affects resource panels, which keeps summary and outcomes from refetching.
    expect(callsFor('summary')).toHaveLength(summaryCalls);
    expect(callsFor('outcomes')).toHaveLength(outcomeCalls);
    expect(JSON.parse(localStorage.getItem(storageKey)!)).toEqual({ resource: 'usd' });
    release();
    await stagesTable();
  });

  it('isolates a failing panel with its own retry', async () => {
    fail.stages = 'error';
    mount();
    await until('Summary', (p) => p.getByRole('group', { name: 'Runs started' }));
    await until('Stages and activities', (p) => p.getByRole('alert'));
    expect(panel('Summary').queryByRole('alert')).toBeNull();
    expect(panel('Outcomes and reliability').queryByRole('alert')).toBeNull();
    const before = calls.length;
    fail.stages = undefined;
    await userEvent.click(panel('Stages and activities').getByRole('button', { name: 'Retry' }));
    await stagesTable();
    expect(calls.length).toBe(before + 1);
    expect(calls.at(-1)!.panel).toBe('stages');
  });

  it('presents analytics that are still building as retryable, not failed', async () => {
    fail.summary = 'building';
    mount();
    await until('Summary', (p) => p.getByText(/still building/));
    expect(panel('Summary').getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(panel('Summary').queryByRole('alert')).toBeNull();
  });

  it('never presents the previous cohort under a newly selected workflow', async () => {
    mount();
    await stagesTable();
    let release!: () => void;
    hold.stages = new Promise<void>((resolve) => (release = resolve));
    await userEvent.selectOptions(screen.getByLabelText('Executing workflow'), 'bug-fix');
    // The all-workflows rows must be gone, not shown beneath the new selection.
    await until('Stages and activities', (p) => p.getByText('Loading stages and activities…'));
    expect(panel('Stages and activities').queryByRole('table', { hidden: true })).toBeNull();
    // Panels that did resolve describe exactly the workflow they cover.
    await waitFor(() => expect(callsFor('summary').at(-1)!.params.get('workflow')).toBe('bug-fix'));
    release();
    await until('Stages and activities', (p) => p.getAllByText('bug-fix · implement-change'));
    expect(panel('Stages and activities').queryAllByText(/feature-delivery/)).toHaveLength(0);
  });

  it('does not show a previous cohort when its replacement fails', async () => {
    mount();
    await stagesTable();
    fail.stages = 'error';
    await userEvent.click(screen.getByRole('radio', { name: '30 days' }));
    await until('Stages and activities', (p) => p.getByRole('alert'));
    expect(panel('Stages and activities').queryByText(/Showing the previous result/)).toBeNull();
    expect(panel('Stages and activities').queryByRole('table', { hidden: true })).toBeNull();
  });

  it('keeps the last result, labelled, when a same-cohort refresh fails', async () => {
    mount();
    await stagesTable();
    fail.stages = 'error';
    clock += 60_000;
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await until('Stages and activities', (p) => p.getByText(/Showing the previous result/));
    expect(
      panel('Stages and activities').getByRole('table', {
        name: 'Runs by stage and activity',
        hidden: true,
      }),
    ).toBeTruthy();
  });

  it('captures a new end only on Refresh, never on a control change', async () => {
    mount();
    await stagesTable();
    clock += 3_600_000;
    await userEvent.click(screen.getByRole('radio', { name: '24 hours' }));
    await waitFor(() => expect(callsFor('summary')).toHaveLength(2));
    expect(callsFor('summary')[1]!.params.get('to')).toBe('2026-11-29T12:00:00.000Z');
    expect(screen.getByTestId('search').textContent).toBe('?window=1d');
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(callsFor('summary')).toHaveLength(3));
    expect(callsFor('summary')[2]!.params.get('to')).toBe('2026-11-29T13:00:00.000Z');
  });

  it('keeps a URL-selected workflow selectable when the window has no runs', async () => {
    scenario = 'no-data';
    mount('/observability/preview?workflow=release&window=30d');
    const runs = await waitFor(() => panel('Summary').getByRole('group', { name: 'Runs started' }));
    expect(within(runs).getByText('0')).toBeTruthy();
    expect(panel('Summary').getByRole('group', { name: 'Failure rate' }).textContent).toContain(
      'No data',
    );
    const select = screen.getByLabelText('Executing workflow') as HTMLSelectElement;
    expect(select.value).toBe('release');
    expect(callsFor('summary')[0]!.params.get('workflow')).toBe('release');
    await until('Summary', (p) => p.getByText('No runs started in this window.'));
  });

  it('uses saved resource and resolution but lets the URL override them', async () => {
    localStorage.setItem(
      storageKey,
      JSON.stringify({ resource: 'tokens', resolution: 'detailed' }),
    );
    mount('/observability/preview?resource=usd');
    await until('Resource trend', (p) => p.getByRole('button', { name: 'Show data table' }));
    const request = callsFor('resources')[0]!.params;
    expect(request.get('resource')).toBe('usd');
    expect(request.get('resolution')).toBe('detailed');
    expect(screen.getByRole('radio', { name: 'Detailed' })).toHaveProperty('checked', true);
  });

  it('labels partial USD coverage and a recorded zero without inventing data', async () => {
    mount('/observability/preview?resource=usd');
    await until('Resource trend', (p) => p.getByText(/\(partial\)/));
    expect(
      panel('Resource trend').getByText(/USD reported for .* of .* eligible runs/),
    ).toBeTruthy();
    fireEvent.click(panel('Resource trend').getByRole('button', { name: 'Show data table' }));
    const table = panel('Resource trend').getAllByRole('table', { hidden: true })[0]!;
    expect(within(table).getAllByText('$0.00').length).toBeGreaterThan(0);
    expect(within(table).getAllByText('No data').length).toBeGreaterThan(0);
  });

  it('never presents partial token counters as a complete total', async () => {
    mount('/observability/preview?resource=tokens');
    await until('Resource trend', (p) => p.getByText(/\(partial\)/));
    expect(panel('Resource trend').getByText(/Reported subtotal/)).toBeTruthy();
    await until('Stages and activities', (p) => p.getAllByText(/partial counters/));
  });

  it('reports every outcome in the chart data table', async () => {
    mount();
    await until('Outcomes and reliability', (p) =>
      p.getByRole('button', { name: 'Show data table' }),
    );
    fireEvent.click(
      panel('Outcomes and reliability').getByRole('button', { name: 'Show data table' }),
    );
    const scope = panel('Outcomes and reliability');
    for (const label of [
      'Done',
      'Integrated',
      'Rejected',
      'Blocked',
      'Waiting',
      'Execution failed',
      'Activity failed',
      'Active',
      'Cancelled',
      'Ambiguous',
      'Other',
    ])
      expect(scope.getAllByText(label, { selector: 'th', exact: true })).toHaveLength(1);
  });
});
