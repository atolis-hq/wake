import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  const login = await page.request.post('/api/v1/auth/login', {
    data: { accessKey: 'e2e-access-key' },
  });
  expect(login.ok()).toBeTruthy();
  const response = await page.request.post('/__wake-e2e/reset');
  expect(response.ok()).toBeTruthy();
});

test('operates Wake through the real HTTP Surface and packaged application', async ({
  page,
}, testInfo) => {
  await page.goto('/board');
  await expect(page.getByRole('heading', { name: /^Ready \(\d+\)$/ })).toBeVisible();
  await expect(page.getByText('Dispatch active')).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: /Demo Wake/ })).toHaveAttribute(
    'href',
    /^\/work\/wk_/,
  );

  await page
    .getByRole('main')
    .getByRole('link', { name: /Demo Wake/ })
    .click();
  await expect(page).toHaveURL(/\/work\/wk_/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Demo Wake' })).toBeVisible();

  await page.reload();
  await expect(page).toHaveURL(/\/work\/wk_/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Demo Wake' })).toBeVisible();
  await page.goto('/events');
  const firstEvent = page.getByRole('button', { name: /work.created/ });
  await expect(firstEvent).toBeVisible();
  await page.getByRole('button', { name: 'Pause live view' }).click();
  const appended = await page.request.post('/__wake-e2e/event');
  expect(appended.ok()).toBeTruthy();
  await expect(page.getByRole('button', { name: /new event/ })).toBeVisible({ timeout: 7_000 });
  await page.getByRole('button', { name: 'Resume live view' }).click();
  const thirdEvent = page.getByRole('button', { name: /runner.refreshed/ });
  await expect(thirdEvent).toBeVisible();

  await page.goto('/health');
  await page.getByRole('tab', { name: 'Runner availability' }).click();
  const runners = page.getByRole('list', { name: 'Runner availability' });
  await page.getByRole('button', { name: 'Refresh health' }).click();
  await expect(runners).toContainText('available');
  await runners.getByRole('button', { name: /^Actions for/ }).click();
  // OverflowMenu uses a dialog on phones and a menu on desktop.
  if (testInfo.project.name === 'mobile')
    await page.getByRole('dialog').getByRole('button', { name: 'Pause', exact: true }).click();
  else await page.getByRole('menuitem', { name: 'Pause', exact: true }).click();
  await expect(runners).toContainText('paused');
  await runners.getByRole('button', { name: 'Unpause' }).click();
  await expect(runners).toContainText('available');

  if (testInfo.project.name === 'desktop') {
    await page
      .getByRole('navigation', { name: 'Primary' })
      .getByRole('link', { name: 'Board' })
      .focus();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Work items', exact: true })).toBeFocused();
  }
  const results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.filter(
      (violation) => violation.impact === 'critical' || violation.impact === 'serious',
    ),
  ).toEqual([]);
});

test('keeps the restyled board operable and free of serious accessibility faults', async ({
  page,
}, testInfo) => {
  await page.goto('/board');
  await expect(page.getByRole('heading', { name: /^Ready \(\d+\)$/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Finished \(\d+\)$/ })).toBeVisible();

  const column = testInfo.project.name === 'desktop' ? 'Finished' : 'Ready';
  const collapse = page.getByRole('button', { name: `Collapse ${column}` });
  await collapse.click();
  await expect(page.getByRole('button', { name: `Expand ${column}` })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: `Expand ${column}` })).toBeVisible();

  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(
    results.violations.filter(
      (violation) => violation.impact === 'critical' || violation.impact === 'serious',
    ),
  ).toEqual([]);
});
