import { expect, test, type APIRequestContext } from '@playwright/test';
import { RunReportOutcome } from '../../../execution/index.js';
import { ReportWindowId } from '../../../kernel/index.js';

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
const now = '2026-08-01T12:30:00.000Z';
const window = {
  id: ReportWindowId.Day,
  from: '2026-07-31T12:30:00.000Z',
  to: now,
  bucketMs: 3_600_000,
};
const catalogue = [
  { id: 'first', title: 'First report' },
  { id: 'second', title: 'Second report' },
];
const summary = {
  window,
  runs: 5,
  completed: 5,
  blockedOrAwaitingApproval: 0,
  failed: 0,
  totalTokens: 100,
  totalCostUsd: 1,
  medianRunDurationMs: 1000,
  workItemsDone: 2,
  acceptedChildResults: 0,
  correctiveActivations: 0,
  medianEndToEndDurationMs: 2000,
};
const envelope = (data: unknown) => ({ data, meta: { asOf: now } });
const report = (id: string) => ({
  report: catalogue.find((r) => r.id === id),
  window,
  series: [{ id: RunReportOutcome.Completed, title: 'Completed' }],
  totals: { completed: 5 },
  buckets: [{ from: window.from, to: now, values: { completed: 5 } }],
});

test('report selection stays usable while the unchanged summary is pending', async ({ page }) => {
  let summaryCalls = 0;
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route('**/api/v1/observability/reports*', async (route) => {
    const id = new URL(route.request().url()).searchParams.get('report');
    await route.fulfill({ json: envelope(id ? report(id) : catalogue) });
  });
  await page.route('**/api/v1/observability/summary*', async (route) => {
    summaryCalls++;
    await pending;
    await route.fulfill({ json: envelope(summary) });
  });
  try {
    await page.goto('/observability');
    await expect(page.getByRole('img', { name: 'First report' })).toBeVisible();
    await expect(page.getByText('Loading summary…')).toBeVisible();
    await page.getByRole('combobox', { name: 'Report', exact: true }).selectOption('second');
    await expect(page.getByRole('img', { name: 'Second report' })).toBeVisible();
    expect(summaryCalls).toBe(1);
    finish();
    await expect(page.getByRole('group', { name: 'Runs', exact: true })).toContainText('5');
    await expect(page.getByText('Loading summary…')).toHaveCount(0);
    expect(summaryCalls).toBe(1);
    await page.getByRole('combobox', { name: 'Report', exact: true }).focus();
    await expect(page.getByRole('combobox', { name: 'Report', exact: true })).toBeFocused();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  } finally {
    finish();
  }
});

test('summary and report failures retry independently', async ({ page }) => {
  let summaries = 0,
    reports = 0;
  await page.route('**/api/v1/observability/reports*', async (route) => {
    const id = new URL(route.request().url()).searchParams.get('report');
    if (!id) {
      await route.fulfill({ json: envelope(catalogue) });
      return;
    }
    reports++;
    if (reports === 1)
      await route.fulfill({
        status: 503,
        json: { type: 'about:blank', title: 'Report unavailable', status: 503 },
      });
    else await route.fulfill({ json: envelope(report(id)) });
  });
  await page.route('**/api/v1/observability/summary*', async (route) => {
    summaries++;
    await route.fulfill({ json: envelope(summary) });
  });
  await page.goto('/observability');
  await expect(page.getByRole('group', { name: 'Runs', exact: true })).toBeVisible();
  await expect(page.getByText('Report unavailable')).toBeVisible();
  const summaryCount = summaries;
  await page
    .getByRole('region', { name: 'Selected report' })
    .getByRole('button', { name: 'Retry' })
    .click();
  await expect(page.getByRole('img', { name: 'First report' })).toBeVisible();
  expect(summaries).toBe(summaryCount);
});
