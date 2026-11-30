import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import {
  fixtureEnvelope,
  fixtureQueryFromUrl,
  panelFixture,
  type DashboardScenario,
} from '../test/fixtures/workflow-dashboard.js';

type PanelName = ReturnType<typeof fixtureQueryFromUrl>['panel'];

let cookies: Awaited<ReturnType<APIRequestContext['storageState']>>['cookies'];
test.beforeAll(async ({ request }) => {
  expect(
    (await request.post('/api/v1/auth/login', { data: { accessKey: 'e2e-access-key' } })).ok(),
  ).toBe(true);
  cookies = (await request.storageState()).cookies;
});
test.beforeEach(async ({ context }) => {
  await context.addCookies(cookies);
});

interface Behaviour {
  scenario?: DashboardScenario;
  /** A panel's response is withheld until this resolves. */
  hold?: Partial<Record<PanelName, Promise<void>>>;
  fail?: Partial<Record<PanelName, number>>;
}

/** Deterministic DEMO responses for the maintained-data endpoint; never production data. */
async function mockDashboard(page: Page, behaviour: Behaviour = {}) {
  const requests: { panel: PanelName; params: URLSearchParams }[] = [];
  await page.route('**/api/v1/observability/dashboards/workflows*', async (route) => {
    const url = new URL(route.request().url());
    const { panel, query } = fixtureQueryFromUrl(url);
    requests.push({ panel, params: url.searchParams });
    await behaviour.hold?.[panel];
    const status = behaviour.fail?.[panel];
    if (status !== undefined) {
      await route.fulfill({
        status,
        contentType: 'application/problem+json',
        json: {
          type: 'about:blank',
          title: 'Analytics unavailable',
          status,
          ...(status === 503 ? { code: 'analytics-not-ready', retryable: true } : {}),
        },
      });
      return;
    }
    await route.fulfill({
      json: fixtureEnvelope(panelFixture(panel, query, behaviour.scenario)),
    });
  });
  return requests;
}

const noHorizontalOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= globalThis.innerWidth);
const panel = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

/** The stage table is a table when wide and a list of rows when narrow. */
const stageRows = (page: Page) =>
  panel(page, 'Stages and activities').getByRole(
    test.info().project.name === 'mobile' ? 'list' : 'table',
    { name: 'Runs by stage and activity' },
  );

test('is reachable from Analytics and leaves Reports as the default', async ({ page }) => {
  await mockDashboard(page);
  await page.route('**/api/v1/observability/reports*', (route) =>
    route.fulfill({ json: fixtureEnvelope([]) }),
  );
  await page.goto('/observability');
  await expect(page.getByRole('tab', { name: 'Reports' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('link', { name: /Workflow performance dashboard/ }).click();
  await expect(page).toHaveURL(/\/observability\/preview$/);
  await expect(page.getByRole('heading', { name: 'Workflow performance', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Analytics' }).first()).toBeVisible();
  await expect(panel(page, 'Summary').getByRole('group', { name: 'Runs started' })).toBeVisible();
});

test('renders every panel from the maintained API with accessible controls', async ({ page }) => {
  const requests = await mockDashboard(page);
  await page.goto('/observability/preview');
  const summary = panel(page, 'Summary');
  for (const label of ['Runs started', 'Failure rate', 'Blocked + Waiting', 'Median run duration'])
    await expect(summary.getByRole('group', { name: label })).toBeVisible();
  await expect(panel(page, 'Outcomes and reliability').getByRole('figure')).toHaveCount(1);
  await expect(panel(page, 'Resource trend').getByRole('figure')).toBeVisible();
  await expect(stageRows(page)).toBeVisible();
  // Recharts drew real SVG with plotted data.
  await expect(
    panel(page, 'Outcomes and reliability').locator('.recharts-bar-rectangle').first(),
  ).toBeVisible();
  await expect(panel(page, 'Resource trend').locator('.recharts-line-curve')).toBeVisible();
  expect(await noHorizontalOverflow(page)).toBe(true);
  expect(new Set(requests.map((request) => request.params.get('to'))).size).toBe(1);
  // Default 7 days, exactly 168 hours.
  await expect(page.getByRole('radio', { name: '7 days' })).toBeChecked();
  await expect(page.getByText(/168 hours to/)).toBeVisible();

  // Keyboard reaches each control in reading order and shows focus.
  await page.getByRole('radio', { name: '7 days' }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('radio', { name: 'Auto' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(
    page.getByRole('combobox', { name: 'Executing workflow', exact: true }),
  ).toBeFocused();

  // Chart data tables are reachable and show real rows.
  const outcomes = panel(page, 'Outcomes and reliability');
  await outcomes.getByRole('button', { name: 'Show data table' }).click();
  await expect(outcomes.getByRole('table', { name: 'Outcomes by time bucket' })).toBeVisible();
  for (const name of ['Integrated', 'Execution failed', 'Ambiguous'])
    await expect(outcomes.getByRole('columnheader', { name })).toBeAttached();
  expect(await noHorizontalOverflow(page)).toBe(true);
});

test('cards match height, and popovers overlay without moving the layout', async ({ page }) => {
  await mockDashboard(page);
  await page.goto('/observability/preview');
  const outcomes = panel(page, 'Outcomes and reliability');
  const trend = panel(page, 'Resource trend');
  await expect(outcomes.getByRole('figure')).toBeVisible();
  await expect(trend.getByRole('figure')).toBeVisible();
  const before = await Promise.all([outcomes.boundingBox(), trend.boundingBox()]);
  if (test.info().project.name !== 'mobile') {
    // Side by side: equal height and top edge.
    expect(before[0]!.y).toBeCloseTo(before[1]!.y, 0);
    expect(before[0]!.height).toBeCloseTo(before[1]!.height, 0);
  }
  const stages = panel(page, 'Stages and activities');
  const stagesTop = (await stages.boundingBox())!.y;
  await panel(page, 'Summary').locator('summary[aria-label="More statistics"]').click();
  await expect(page.getByText('Strict Done rate').first()).toBeVisible();
  expect((await stages.boundingBox())!.y).toBe(stagesTop);
  await page.keyboard.press('Escape');
  await expect(page.getByText('Strict Done rate').first()).toBeHidden();
  await outcomes.locator('summary[aria-label="About outcomes and failure rate"]').click();
  await expect(
    page.getByText(/Failure rate is execution plus activity failures/).first(),
  ).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(
    page.getByText(/Failure rate is execution plus activity failures/).first(),
  ).toBeHidden();
  // Switching to the table keeps the card the same height class: it scrolls instead of growing.
  await outcomes.getByRole('button', { name: 'Show data table' }).click();
  expect((await outcomes.boundingBox())!.height).toBeLessThan(before[0]!.height + 160);
  expect(await noHorizontalOverflow(page)).toBe(true);
});

test('controls refetch only the panels they affect and keep one captured end', async ({ page }) => {
  const requests = await mockDashboard(page);
  await page.goto('/observability/preview?window=1d');
  await expect(stageRows(page)).toBeVisible();
  const initial = requests.length;
  await panel(page, 'Resource trend').getByRole('radio', { name: 'Reported USD' }).click();
  await expect(panel(page, 'Resource trend')).toBeVisible();
  if (test.info().project.name !== 'mobile')
    await expect(stageRows(page)).toContainText('Reported USD total');
  const added = requests
    .slice(initial)
    .map((request) => request.panel)
    .sort();
  expect(added).toEqual(['resources', 'stages']);
  expect(new Set(requests.map((request) => request.params.get('to'))).size).toBe(1);

  await page
    .getByRole('combobox', { name: 'Executing workflow', exact: true })
    .selectOption('bug-fix');
  await expect(page).toHaveURL(/workflow=bug-fix/);
  await expect(page.getByRole('combobox', { name: 'Executing workflow', exact: true })).toHaveValue(
    'bug-fix',
  );
  await expect(stageRows(page)).not.toContainText('feature-delivery');
  await page.getByRole('radio', { name: 'Detailed' }).click();
  await expect(panel(page, 'Outcomes and reliability').getByText(/every 15 minutes/)).toBeVisible();
  expect(await noHorizontalOverflow(page)).toBe(true);

  // Preferences persist; the URL carries window and workflow only.
  await page.reload();
  await expect(
    panel(page, 'Resource trend').getByRole('radio', { name: 'Reported USD' }),
  ).toBeChecked();
  // The same measure control repeated on the stages card stays bound to it.
  await expect(
    panel(page, 'Stages and activities').getByRole('radio', { name: 'Reported USD' }),
  ).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Detailed' })).toBeChecked();
  expect(new URL(page.url()).search).toBe('?window=1d&workflow=bug-fix');
});

test('a held stages response does not block summary, charts or controls', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await mockDashboard(page, { hold: { stages: held } });
  await page.goto('/observability/preview');
  try {
    await expect(panel(page, 'Summary').getByRole('group', { name: 'Runs started' })).toBeVisible();
    await expect(panel(page, 'Outcomes and reliability').getByRole('figure')).toHaveCount(1);
    await expect(panel(page, 'Resource trend').getByRole('figure')).toBeVisible();
    await expect(
      panel(page, 'Stages and activities').getByText('Loading stages and activities…'),
    ).toBeVisible();
    await page.getByRole('radio', { name: '30 days' }).click();
    await expect(page.getByText(/720 hours to/)).toBeVisible();
    await expect(panel(page, 'Outcomes and reliability').getByText(/every day/)).toBeVisible();
    // The old cohort's stage rows never appeared beneath the new selection.
    await expect(stageRows(page)).toHaveCount(0);
  } finally {
    release();
  }
  await expect(stageRows(page)).toBeVisible();
});

test('a failing stages response is local and retries independently', async ({ page }) => {
  const behaviour: Behaviour = { fail: { stages: 500 } };
  const requests = await mockDashboard(page, behaviour);
  await page.goto('/observability/preview');
  await expect(panel(page, 'Summary').getByRole('group', { name: 'Runs started' })).toBeVisible();
  const stages = panel(page, 'Stages and activities');
  await expect(stages.getByRole('alert')).toContainText('Analytics unavailable');
  await expect(panel(page, 'Summary').getByRole('alert')).toHaveCount(0);
  await expect(panel(page, 'Outcomes and reliability').getByRole('figure')).toHaveCount(1);
  const before = requests.length;
  delete behaviour.fail;
  await stages.getByRole('button', { name: 'Retry' }).click();
  await expect(stageRows(page)).toBeVisible();
  expect(requests.slice(before).map((request) => request.panel)).toEqual(['stages']);
});

test('shows building, no data and partial coverage states', async ({ page }) => {
  await mockDashboard(page, { fail: { summary: 503 } });
  await page.goto('/observability/preview');
  await expect(panel(page, 'Summary').getByText(/still building/)).toBeVisible();
  await expect(panel(page, 'Outcomes and reliability').getByRole('figure')).toHaveCount(1);

  const partial = await page.context().newPage();
  await mockDashboard(partial);
  await partial.goto('/observability/preview?resource=usd');
  const trend = panel(partial, 'Resource trend');
  // Partial coverage is in the info detail; the icon itself is tinted to signal it.
  await expect(trend.getByRole('figure')).toBeVisible();
  await trend.locator('summary[aria-label="About this measure"]').click();
  await expect(trend.getByText(/\(partial\)/)).toBeVisible();
  await expect(trend.getByText(/USD reported for \d+ of \d+ eligible runs/)).toBeVisible();

  const empty = await page.context().newPage();
  await mockDashboard(empty, { scenario: 'no-data' });
  await empty.goto('/observability/preview?workflow=release');
  await expect(panel(empty, 'Summary').getByRole('group', { name: 'Failure rate' })).toContainText(
    'No data',
  );
  await expect(panel(empty, 'Summary').getByText('No runs started in this window.')).toBeVisible();
  await expect(
    empty.getByRole('combobox', { name: 'Executing workflow', exact: true }),
  ).toHaveValue('release');
  expect(await noHorizontalOverflow(empty)).toBe(true);
});

/**
 * Reproducible review captures of deterministic DEMO data (fixed clock, typed fixtures):
 *   WAKE_PREVIEW_SCREENSHOTS=/path npm run test:e2e -- e2e/workflow-performance.spec.ts
 */
const screenshotDirectory = process.env.WAKE_PREVIEW_SCREENSHOTS;
test('captures deterministic review screenshots', async ({ page }) => {
  test.skip(screenshotDirectory === undefined, 'Set WAKE_PREVIEW_SCREENSHOTS to capture');
  const project = test.info().project.name;
  const capture = async (target: Page, name: string) => {
    // The shell scrolls inside its own frame, so give it a tall viewport instead of fullPage.
    const size = target.viewportSize()!;
    await target.setViewportSize({ width: size.width, height: project === 'mobile' ? 3300 : 2700 });
    await target.waitForTimeout(400);
    // Crop to the content: the last element on the page, not the tall viewport.
    const last = await target.getByText('How these figures are defined').boundingBox();
    await target.screenshot({
      path: `${screenshotDirectory}/${project}-${name}.png`,
      clip: { x: 0, y: 0, width: size.width, height: Math.ceil(last!.y + last!.height + 32) },
    });
    await target.setViewportSize(size);
  };
  await page.clock.setFixedTime('2026-11-29T12:00:00.000Z');
  await mockDashboard(page);
  await page.goto('/observability/preview?resource=usd');
  await expect(stageRows(page)).toBeVisible();
  await expect(panel(page, 'Resource trend').getByRole('figure')).toBeVisible();
  await capture(page, 'workflow-performance-usd');
  await panel(page, 'Resource trend').getByRole('radio', { name: 'Tokens' }).click();
  await expect(panel(page, 'Resource trend').getByRole('figure')).toBeVisible();
  await capture(page, 'workflow-performance-tokens');
  await panel(page, 'Resource trend').getByRole('radio', { name: 'Duration' }).click();
  await expect(panel(page, 'Resource trend')).toBeVisible();
  await expect(stageRows(page)).toBeVisible();
  await page.getByRole('radio', { name: 'Detailed' }).click();
  await page.getByRole('radio', { name: 'Auto' }).click();
  await expect(panel(page, 'Outcomes and reliability').getByText(/every 6 hours/)).toBeVisible();
  await capture(page, 'workflow-performance-duration');
  const empty = await page.context().newPage();
  await empty.clock.setFixedTime('2026-11-29T12:00:00.000Z');
  await mockDashboard(empty, { scenario: 'no-data' });
  await empty.goto('/observability/preview');
  await expect(panel(empty, 'Summary').getByText('No runs started in this window.')).toBeVisible();
  await capture(empty, 'workflow-performance-no-data');
  await panel(page, 'Resource trend').getByRole('radio', { name: 'Reported USD' }).click();
  await panel(page, 'Outcomes and reliability')
    .getByRole('button', { name: 'Show data table' })
    .click();
  await panel(page, 'Summary').locator('summary[aria-label="More statistics"]').click();
  await expect(page.getByText('Strict Done rate').first()).toBeVisible();
  await capture(page, 'workflow-performance-open-states');
});
