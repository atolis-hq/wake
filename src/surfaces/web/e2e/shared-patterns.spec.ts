import { expect, test } from '@playwright/test';
import {
  ConnectionStatusValue,
  SetupInteractionKindValue,
  SetupPhaseValue,
  type ConnectionView,
} from '../../api/contracts/connections.js';
import { TriggerStatus, type TriggerResponse } from '../../api/contracts/index.js';

const asOf = '2026-11-28T16:00:00.000Z';
const trigger: TriggerResponse = {
  triggerId: 'oversight',
  activeInvocation: null,
  status: TriggerStatus.Enabled,
  definition: { id: 'oversight', workflow: 'inspect', on: { cron: '0 * * * *' } },
  paused: false,
  pauseReason: null,
  nextOccurrence: null,
  pending: [],
  latestSkip: null,
  invocations: [
    {
      claimedAt: asOf,
      workItemKey: 'wk_d29yaw',
      claim: {
        triggerId: 'oversight',
        coordinationKey: 'oversight',
        workflowName: 'inspect',
        workflowInstanceId: 'flow',
        workItemId: 'work',
        source: { kind: 'cron', slot: asOf },
        sources: [
          { kind: 'cron', slot: asOf },
          {
            kind: 'manual',
            commandId: 'manual-request',
            operator: 'operator-with-a-long-name-'.repeat(8),
          },
        ],
      },
    },
  ],
};

const connections: ConnectionView[] = ['github-cli', 'codex-cli'].map((id, index) => ({
  id,
  label: id,
  environment: 'Sandbox (/home/wake)',
  canConnect: true,
  check: { status: ConnectionStatusValue.Unknown, detail: 'Not checked', checkedAt: asOf },
  session: {
    id: `session-${id}`,
    connectionId: id,
    phase: SetupPhaseValue.AwaitingApproval,
    startedAt: asOf,
    challenge: {
      kind: SetupInteractionKindValue.DeviceCode,
      url: 'https://github.com/login/device',
      code: `ABCD-123${index}`,
    },
  },
}));

test.beforeEach(async ({ page }) => {
  const login = await page.request.post('/api/v1/auth/login', {
    data: { accessKey: 'e2e-access-key' },
  });
  expect(login.ok()).toBeTruthy();
  await page.route('**/api/v1/triggers/oversight', (route) =>
    route.fulfill({ json: { data: trigger, meta: { asOf } } }),
  );
});

test('inactive tab panels stay hidden and out of the keyboard sequence', async ({ page }) => {
  await page.goto('/triggers/oversight');
  const overview = page.getByRole('tab', { name: 'Overview', exact: true });
  await expect(overview).toHaveAttribute('aria-selected', 'true');
  const panels = page.locator('[role="tabpanel"]');
  await expect(panels).toHaveCount(3);
  for (const panel of await panels.all()) {
    if ((await panel.getAttribute('hidden')) !== null) {
      await expect(panel).toBeHidden();
      await expect(panel).toHaveCSS('display', /^none$/);
    }
  }
  await overview.focus();
  // Traverse the active panel and its controls, then pass its inactive siblings.
  for (let index = 0; index < 10; index++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.closest('[hidden]') === null)).toBe(
      true,
    );
  }
  await overview.focus();
  await page.keyboard.press('ArrowRight');
  const invocations = page.getByRole('tab', { name: /Invocations/ });
  await expect(invocations).toBeFocused();
  await expect(invocations).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel')).toHaveCount(1);
  await expect(page.getByRole('tabpanel')).toHaveAttribute(
    'aria-labelledby',
    (await invocations.getAttribute('id')) ?? '',
  );
});

test('invocation source details expand at desktop and phone widths', async ({ page }) => {
  await page.goto('/triggers/oversight?tab=invocations');
  const table = page.getByRole('table', { name: 'Invocation history' });
  const list = page.getByRole('list', { name: 'Invocation history' });
  const visible = table.or(list);
  await expect(visible).toBeVisible();
  await expect(visible.locator('pre')).toHaveCount(0);
  await visible
    .locator('summary')
    .filter({ hasText: /^Details$/ })
    .click();
  await expect(visible.locator('pre')).toContainText('"kind": "cron"');
  await expect(visible.locator('pre')).toContainText(asOf);
  const payload = visible.locator('pre');
  await expect(payload).toHaveCSS('white-space', 'pre');
  expect(await payload.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  expect(
    (await payload.boundingBox())!.x + (await payload.boundingBox())!.width,
  ).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await visible
    .locator('summary')
    .filter({ hasText: /^Details$/ })
    .click();
  await expect(visible.locator('pre')).toHaveCount(0);
});

test('active connection setup stays readable inside narrow cards', async ({ page }, testInfo) => {
  await page.route('**/api/v1/connections', (route) =>
    route.fulfill({ json: { data: connections, meta: { asOf } } }),
  );
  await page.goto('/configuration?tab=connections');
  for (const width of testInfo.project.name === 'desktop' ? [900, 1440] : [390]) {
    await page.setViewportSize({ width, height: 1000 });
    const setup = page.getByRole('region', { name: 'Setup for github-cli' });
    const heading = setup.getByRole('heading', { name: 'Approve access in your browser' });
    await expect(heading).toBeVisible();
    const setupBounds = await setup.boundingBox();
    const headingBounds = await heading.boundingBox();
    expect(headingBounds!.width).toBeGreaterThan(200);
    if (setupBounds!.width < 512) {
      expect(headingBounds!.width).toBeGreaterThan(setupBounds!.width * 0.85);
    }
    const link = await setup.getByRole('link', { name: 'Open approval page' }).boundingBox();
    const code = await setup.getByText('ABCD-1230', { exact: true }).boundingBox();
    if (setupBounds!.width < 512) {
      expect(code!.y).toBeGreaterThan(link!.y + link!.height);
    }
    expect(await setup.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
      true,
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  }
});
