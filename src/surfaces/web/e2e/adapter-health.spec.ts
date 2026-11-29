import { expect, test, type APIRequestContext } from '@playwright/test';

let cookies: Awaited<ReturnType<APIRequestContext['storageState']>>['cookies'];

test.beforeAll(async ({ request }) => {
  const response = await request.post('/api/v1/auth/login', {
    data: { accessKey: 'e2e-access-key' },
  });
  expect(response.ok()).toBe(true);
  cookies = (await request.storageState()).cookies;
});

test.beforeEach(async ({ context }) => {
  await context.addCookies(cookies);
});

for (const width of [360, 390, 1280]) {
  for (const count of [1, 3]) {
    test(`adapter health uses readable fields at ${width}px with ${count} checks`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      const adapters = Array.from({ length: count }, (_, index) => ({
        adapter: `github-pull-requests-with-a-long-adapter-name-${index}`,
        provider: 'github',
        scope: `organisation-with-a-long-name/repository-with-a-long-name-${index}`,
        channel: index === 0 ? 'poll' : 'deliver',
        status: index === 0 ? 'ok' : 'degraded',
        successCount: 12 + index,
        failureCount: index,
        detail: index === 0 ? undefined : `Delivery failed: ${'long-unbroken-message'.repeat(8)}`,
      }));
      await page.route('**/api/v1/system/health', async (route) => {
        await route.fulfill({
          json: {
            data: { status: 'ok', version: 'test', checkedAt: '2026-10-11T00:00:00Z', adapters },
            meta: { asOf: '2026-10-11T00:00:00Z' },
          },
        });
      });
      await page.goto('/health');
      await page.getByRole('tab', { name: 'Adapter health' }).click();
      const cards = page.getByRole('list', { name: 'Adapter health' }).getByRole('listitem');
      await expect(cards).toHaveCount(count);
      for (const [index, adapter] of adapters.entries()) {
        const card = cards.nth(index);
        await expect(card.getByRole('heading')).toHaveText(`${adapter.scope} · ${adapter.channel}`);
        await expect(card).toContainText(adapter.adapter);
        await expect(card).toContainText(adapter.status);
        await expect(card.locator('dd')).toHaveText([
          adapter.adapter,
          String(adapter.successCount),
          String(adapter.failureCount),
        ]);
        if (adapter.detail !== undefined) {
          await expect(card.getByText(adapter.detail)).toBeHidden();
          await card.getByText('Details', { exact: true }).click();
          await expect(card.getByText(adapter.detail)).toBeVisible();
        }
        expect(
          await card.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
        ).toBe(true);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    });
  }
}
