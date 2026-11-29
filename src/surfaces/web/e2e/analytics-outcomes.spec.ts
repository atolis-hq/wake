import { expect, test } from '@playwright/test';
import { RunReportId, RunReportOutcome } from '../../../execution/index.js';
import { ReportWindowId } from '../../../kernel/index.js';

test('distinguishes window totals and peak bucket on Analytics', async ({ page }) => {
  await page.request.post('/api/v1/auth/login', { data: { accessKey: 'e2e-access-key' } });
  const window = {
    id: ReportWindowId.ThreeDays,
    from: '2026-07-29T00:00:00.000Z',
    to: '2026-08-01T00:00:00.000Z',
    bucketMs: 21_600_000,
  };
  const report = { id: RunReportId.Outcomes, title: 'Run outcomes over time' };
  await page.route('**/api/v1/observability/**', async (route) => {
    const url = new URL(route.request().url());
    const data = url.pathname.endsWith('/summary')
      ? {
          window,
          runs: 5,
          completed: 3,
          failed: 2,
          blockedOrAwaitingApproval: 0,
          totalTokens: 0,
          totalCostUsd: 0,
          medianRunDurationMs: null,
          workItemsDone: 0,
          acceptedChildResults: 0,
          correctiveActivations: 0,
          medianEndToEndDurationMs: null,
        }
      : !url.search
        ? [report]
        : {
            report,
            window,
            series: [
              { id: RunReportOutcome.Completed, title: 'Completed' },
              { id: RunReportOutcome.Failed, title: 'Failed' },
            ],
            totals: { completed: 3, failed: 2 },
            buckets: [
              {
                from: window.from,
                to: '2026-07-29T06:00:00.000Z',
                values: { completed: 2, failed: 1 },
              },
              {
                from: '2026-07-29T06:00:00.000Z',
                to: '2026-07-29T12:00:00.000Z',
                values: { completed: 1, failed: 1 },
              },
            ],
          };
    await route.fulfill({ json: { data, meta: { asOf: window.to } } });
  });
  await page.goto('/observability');
  await page
    .getByRole('combobox', { name: 'Window', exact: true })
    .selectOption(ReportWindowId.ThreeDays);
  await expect(page.getByText('Selected window totals:')).toBeVisible();
  await expect(page.getByText('Completed: 3', { exact: true })).toBeVisible();
  await expect(page.getByText('Failed: 2', { exact: true })).toBeVisible();
  await expect(page.getByRole('img', { name: report.title })).toContainText('Peak bucket: 3 runs');
  await expect(page.getByRole('group', { name: 'Runs', exact: true })).toContainText('5');
  await page.getByText('Bucket values', { exact: true }).click();
  await expect(page.getByRole('table', { name: `${report.title} by bucket` })).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= globalThis.innerWidth),
  ).toBe(true);
});
