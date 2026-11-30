import { projectionConsumer, type EventJournal } from '@atolis-hq/eventing';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import * as analytics from '../../../src/analytics/index.js';
import { createAnalyticsDashboard } from '../../../src/bootstrap/analytics-dashboard.js';
import { createCompositionRoot, type CompositionRoot } from '../../../src/bootstrap/index.js';
import { createSurfaceApiApplications } from '../../../src/bootstrap/surface-api-applications.js';
import { executionProjection } from '../../../src/execution/index.js';
import { workflowCompletionFactProjection } from '../../../src/orchestration/index.js';
import {
  createApiDispatcher,
  createSurfaceHttpServer,
  type WorkflowDashboardQuery,
} from '../../../src/surfaces/index.js';
import {
  analyticsNow,
  configureAnalyticsHome,
  seedAnalytics,
} from '../../support/analytics-home.js';

const endpoint = '/api/v1/observability/dashboards/workflows';
const query = { window: '7d', to: analyticsNow, resolution: 'auto', resource: 'duration' } as const;
afterEach(() => vi.restoreAllMocks());

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function homeFixture(
  use: (root: CompositionRoot, forbidJournalReads: () => void) => Promise<void>,
) {
  const home = await mkdtemp(join(tmpdir(), 'wake-dashboard-api-'));
  let forbid = false;
  const decorateJournal = (journal: EventJournal): EventJournal =>
    new Proxy(journal, {
      get(target, property, receiver) {
        const value: unknown = Reflect.get(target, property, receiver);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          if (
            forbid &&
            (String(property).startsWith('read') ||
              property === 'scanAll' ||
              property === 'latestGlobalPosition')
          )
            throw new Error(`Request accessed journal.${String(property)}`);
          return Reflect.apply(value, target, args);
        };
      },
    });
  try {
    await configureAnalyticsHome(home);
    const root = await createCompositionRoot(home, { decorateJournal });
    await seedAnalytics(root.journal, 3);
    await use(root, () => {
      forbid = true;
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

it('reaches maintained dashboards through production composition and HTTP, with scoped readiness and no request journal access', async () => {
  await homeFixture(async (root, forbidJournalReads) => {
    const dispatcher = createApiDispatcher(createSurfaceApiApplications(root, () => analyticsNow));
    expect(await dispatcher.dispatch('GET', endpoint, undefined)).toMatchObject({
      status: 503,
      body: { code: 'analytics-not-ready' },
    });
    await root.projectionSubscriptions.catchUpOnce();
    await root.checkpoints.reset(projectionConsumer(workflowCompletionFactProjection));
    forbidJournalReads();
    const server = createSurfaceHttpServer({
      dispatcher,
      credentials: {
        accessKey: 'fixture',
        sessionPassword: Buffer.alloc(32, 7).toString('base64url'),
        createdAt: analyticsNow,
      },
      auth: { disabled: true, redeemGrant: async () => false },
    });
    try {
      const response = await server.inject({
        method: 'GET',
        url: `${endpoint}?window=7d&resource=tokens`,
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        data: {
          window: {
            id: '7d',
            from: '2026-07-25T12:30:00.000Z',
            to: analyticsNow,
            bucketMs: 21_600_000,
          },
          workflows: ['default'],
          filters: { workflow: null, resource: 'tokens', resolution: 'auto' },
          summary: {
            runs: 3,
            evaluated: 3,
            successRate: 1,
            failureRate: 0,
            tokens: { total: 36, contributingCount: 3, partialCount: 3 },
            usd: { total: 0.03, contributingCount: 3 },
            duration: { median: 3_600_000 },
          },
          stages: [{ workflow: 'default', activity: 'agent', runs: 3 }],
        },
        meta: { asOf: expect.any(String), position: root.knownJournalPosition() },
      });
      await root.checkpoints.reset(projectionConsumer(executionProjection));
      expect(
        (await server.inject({ method: 'GET', url: `${endpoint}?panel=summary` })).statusCode,
      ).toBe(503);
    } finally {
      await server.close();
    }
  });
});

it('rejects malformed, unknown and repeated dashboard parameters with the established 422 field violations', async () => {
  await homeFixture(async (root) => {
    const dispatcher = createApiDispatcher(createSurfaceApiApplications(root, () => analyticsNow));
    for (const [raw, path] of [
      ['window=3d', 'window'],
      ['window=', 'window'],
      ['resolution=hour', 'resolution'],
      ['resource=cost', 'resource'],
      ['workflow=', 'workflow'],
      ['workflow=%20', 'workflow'],
      ['workflow=%00', 'workflow'],
      ['panel=all', 'panel'],
      ['panel=stages&panel=summary', 'panel'],
      ['window=7d&window=1d', 'window'],
      ['surprise=1', 'surprise'],
      ['to=2026-02-30T12:00:00Z', 'to'],
      ['to=2026-11-29', 'to'],
      ['to=2026-11-29T25:00:00Z', 'to'],
      ['to=2026-11-29T12:00:00%2B01:00', 'to'],
      ['to=not-a-date', 'to'],
    ]) {
      expect(await dispatcher.dispatch('GET', `${endpoint}?${raw}`, undefined)).toMatchObject({
        status: 422,
        body: { code: 'invalid-query', violations: [{ path, message: expect.any(String) }] },
      });
    }
  });
});

it('shares namespace reads across simultaneous panels while delayed/failing stages leave summary and outcomes usable', async () => {
  await homeFixture(async (root, forbidJournalReads) => {
    await root.projectionSubscriptions.catchUpOnce();
    forbidJournalReads();
    const list = vi.spyOn(root.projections, 'list');
    const realQuery = analytics.queryWorkflowDashboard;
    const stageGate = deferred();
    let stageFinished = false;
    vi.spyOn(analytics, 'queryWorkflowDashboard').mockImplementation(async (...args) => {
      if (args[3].panel === 'stages') {
        await stageGate.promise;
        throw new Error('stage aggregation failed');
      }
      return realQuery(...args);
    });
    const dispatcher = createApiDispatcher(createSurfaceApiApplications(root, () => analyticsNow));
    const get = (panel: string) =>
      dispatcher.dispatch('GET', `${endpoint}?panel=${panel}&to=${analyticsNow}`, undefined);
    const stages = get('stages').then(
      () => {
        stageFinished = true;
      },
      (error: unknown) => {
        stageFinished = true;
        return error;
      },
    );
    const [summary, outcomes, resources] = await Promise.all([
      get('summary'),
      get('outcomes'),
      get('resources'),
    ]);
    expect(stageFinished).toBe(false);
    expect(summary).toMatchObject({
      status: 200,
      body: { data: { panel: 'summary', summary: { runs: 3 } } },
    });
    expect(outcomes).toMatchObject({
      status: 200,
      body: { data: { panel: 'outcomes', buckets: expect.any(Array) } },
    });
    expect(resources).toMatchObject({
      status: 200,
      body: { data: { panel: 'resources', buckets: expect.any(Array) } },
    });
    expect(summary!.body).not.toHaveProperty('data.buckets');
    expect(outcomes!.body).not.toHaveProperty('data.stages');
    expect(resources!.body).not.toHaveProperty('data.summary');
    expect(list.mock.calls.map(([name]) => name).sort()).toEqual(['execution', 'orchestration']);
    stageGate.resolve();
    expect(await stages).toEqual(new Error('stage aggregation failed'));
    expect(await get('summary')).toMatchObject({ status: 200 });
  });
});

it('cancels only the requesting panel and retries failed shared materialization without poisoned cache entries', async () => {
  await homeFixture(async (root, forbidJournalReads) => {
    await root.projectionSubscriptions.catchUpOnce();
    forbidJournalReads();
    const original = root.projections.list.bind(root.projections);
    const gate = deferred();
    const entered = deferred();
    const list = vi.spyOn(root.projections, 'list').mockImplementation(async (...args) => {
      if (args[0] === executionProjection.name) {
        entered.resolve();
        await gate.promise;
      }
      return original(...args);
    });
    const dashboards = createAnalyticsDashboard(root, () => analyticsNow);
    const controller = new AbortController();
    const cancelled = dashboards
      .workflows({ ...query, panel: 'stages', signal: controller.signal })
      .catch((error: unknown) => error);
    const outcomes = dashboards.workflows({ ...query, panel: 'outcomes' });
    await entered.promise;
    controller.abort(new Error('panel superseded'));
    expect(await cancelled).toEqual(new Error('panel superseded'));
    gate.resolve();
    expect(await outcomes).toMatchObject({ data: { panel: 'outcomes' } });
    expect(list.mock.calls).toHaveLength(2);
    expect(await dashboards.workflows({ ...query, panel: 'stages' })).toMatchObject({
      data: { panel: 'stages' },
    });
    expect(list.mock.calls).toHaveLength(2);
    list.mockRestore();
    const failing = vi
      .spyOn(root.projections, 'list')
      .mockRejectedValueOnce(new Error('temporary read failure'));
    const retryable = createAnalyticsDashboard(root, () => analyticsNow);
    await expect(retryable.workflows({ ...query, panel: 'summary' })).rejects.toThrow(
      'temporary read failure',
    );
    expect(await retryable.workflows({ ...query, panel: 'summary' })).toMatchObject({
      data: { panel: 'summary', summary: { runs: 3 } },
    });
    expect(failing.mock.calls).toHaveLength(4);
  });
});

it('bounds snapshot retention to two extracted populations and expires it after five seconds', async () => {
  await homeFixture(async (root, forbidJournalReads) => {
    await root.projectionSubscriptions.catchUpOnce();
    forbidJournalReads();
    const list = vi.spyOn(root.projections, 'list');
    const inspect = vi.spyOn(analytics, 'queryWorkflowDashboard');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const dashboards = createAnalyticsDashboard(root, () => analyticsNow);
    const get = (to: string) =>
      dashboards.workflows({ ...query, to, panel: 'summary' } satisfies WorkflowDashboardQuery);
    await get(analyticsNow);
    expect(Array.isArray(inspect.mock.calls[0]![0])).toBe(true);
    expect([...inspect.mock.calls[0]![0]][0]).not.toHaveProperty('events');
    await get(analyticsNow.replace('.000Z', 'Z'));
    expect(list).toHaveBeenCalledTimes(2);
    await get('2026-08-01T12:31:00Z');
    await get('2026-08-01T12:32:00Z');
    await get(analyticsNow);
    expect(list).toHaveBeenCalledTimes(8);
    clock.mockReturnValue(6001);
    await get(analyticsNow);
    expect(list).toHaveBeenCalledTimes(10);
  });
});
