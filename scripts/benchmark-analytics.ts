import { FileEventJournal } from '@atolis-hq/eventing-filesystem';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createCompositionRoot } from '../src/bootstrap/index.js';
import { createSurfaceApiApplications } from '../src/bootstrap/surface-api-applications.js';
import { createRunOutcomesReport, queryRunAnalytics } from '../src/execution/index.js';
import { reportWindow, ReportWindowId } from '../src/kernel/index.js';
import {
  queryDeliveryActivity,
  queryWorkCompletionSummary,
  readCompletionFacts,
} from '../src/orchestration/index.js';
import { analyticsFilesystemFixture } from '../test/support/analytics-filesystem-fixture.js';
import { analyticsNow, configureAnalyticsHome } from '../test/support/analytics-home.js';

// Deliberately keep the former request composition here as the baseline, including
// its shared completion scan and concurrent run/delivery scans.
async function baseline(journal: FileEventJournal) {
  const query = { window: reportWindow(ReportWindowId.ThreeDays, analyticsNow) };
  const facts = await readCompletionFacts(journal, query);
  await Promise.all([
    queryRunAnalytics(journal, query),
    queryWorkCompletionSummary(journal, query, facts),
    queryDeliveryActivity(journal, query, facts),
  ]);
}
async function measure(action: () => Promise<unknown>) {
  const start = performance.now();
  await action();
  return Math.round((performance.now() - start) * 10) / 10;
}
const count = Number(process.argv[2] ?? 1000);
for (const history of [20_000, 100_000]) {
  const home = await mkdtemp(join(tmpdir(), 'wake-analytics-benchmark-'));
  try {
    await configureAnalyticsHome(home);
    console.error(`Preparing filesystem fixture: ${count} recent runs, ${history} old events`);
    const historicalRuns = history === 100_000 ? 4000 : 0;
    const dataRoot = join(home, '.wake');
    const fixtureBuildMs = await measure(() =>
      analyticsFilesystemFixture(dataRoot, count, historicalRuns, history),
    );
    let root = await createCompositionRoot(home);
    const clock = { now: () => new Date(analyticsNow) };
    const oldSummary = new FileEventJournal(root.paths.dataRoot, clock);
    const oldReport = new FileEventJournal(root.paths.dataRoot, clock);
    const query = { window: reportWindow(ReportWindowId.ThreeDays, analyticsNow) };
    console.error('Measuring journal baseline');
    const baselineSummaryCold = await measure(() => baseline(oldSummary));
    const baselineSummaryWarm = await measure(() => baseline(oldSummary));
    const oldOutcomes = createRunOutcomesReport(oldReport);
    const baselineReportCold = await measure(() => oldOutcomes.query(query));
    const baselineReportWarm = await measure(() => oldOutcomes.query(query));

    console.error('Measuring restored models');
    // New composition has a fresh FileProjectionStore cache, backed by persisted facts.
    root = await createCompositionRoot(home);
    let reports = createSurfaceApiApplications(root, () => analyticsNow).observability.reports!;
    if (!(await reports.ready!())) throw new Error('Models did not restore ready');
    const summaryCold = await measure(() => reports.summary(ReportWindowId.ThreeDays));
    const summaryWarm = await measure(() => reports.summary(ReportWindowId.ThreeDays));
    // Independent cold store, so the summary cannot warm the report measurement.
    root = await createCompositionRoot(home);
    reports = createSurfaceApiApplications(root, () => analyticsNow).observability.reports!;
    const reportCold = await measure(() =>
      reports.report('run-outcomes-over-time', ReportWindowId.ThreeDays),
    );
    const reportWarm = await measure(() =>
      reports.report('run-outcomes-over-time', ReportWindowId.ThreeDays),
    );
    console.log(
      JSON.stringify({
        runs: count,
        historicalEvents: history,
        historicalRuns,
        totalEvents: await root.journal.latestGlobalPosition(),
        baselineSummaryCold,
        baselineSummaryWarm,
        baselineReportCold,
        baselineReportWarm,
        fixtureBuildMs,
        summaryCold,
        summaryWarm,
        reportCold,
        reportWarm,
      }),
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}
