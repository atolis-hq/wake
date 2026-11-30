import { describe, expect, it } from 'vitest';
import {
  DashboardResolutionValue,
  DashboardWindowValue,
} from '../../api/contracts/transport-values.js';
import { dashboardOutcomes } from '../src/api/dashboard-decoders.js';
import {
  apportion,
  panelFixture,
  type DashboardScenario,
  type FixtureQuery,
} from './fixtures/workflow-dashboard.js';

const to = '2026-11-29T12:00:00.000Z';
const queries: readonly FixtureQuery[] = [
  { window: DashboardWindowValue.Week, to },
  { window: DashboardWindowValue.Day, to },
  { window: DashboardWindowValue.Month, to, resolution: DashboardResolutionValue.Detailed },
  { window: DashboardWindowValue.Week, to, workflow: 'bug-fix' },
  { window: DashboardWindowValue.Week, to, workflow: 'feature-delivery' },
  { window: DashboardWindowValue.Week, to, workflow: 'a-workflow-without-defined-stages' },
];

describe('workflow dashboard fixtures reconcile across panels', () => {
  it.each([
    ['partial-usd', queries],
    ['no-data', queries.slice(0, 1)],
  ] as const)('%s: stages, outcome buckets and summary describe one cohort', (scenario, set) => {
    for (const query of set) {
      const summary = panelFixture('summary', query, scenario as DashboardScenario).summary;
      const outcomes = panelFixture('outcomes', query, scenario as DashboardScenario).buckets;
      const stages = panelFixture('stages', query, scenario as DashboardScenario).stages;
      const label = JSON.stringify(query);

      expect(
        stages.reduce((sum, row) => sum + row.runs, 0),
        label,
      ).toBe(summary.runs);
      expect(
        outcomes.reduce((sum, bucket) => sum + bucket.runs, 0),
        label,
      ).toBe(summary.runs);
      for (const outcome of dashboardOutcomes) {
        const expected = summary.outcomes[outcome];
        expect(
          stages.reduce((sum, row) => sum + row.outcomes[outcome], 0),
          `${label} ${outcome}`,
        ).toBe(expected);
        expect(
          outcomes.reduce((sum, bucket) => sum + bucket.outcomes[outcome], 0),
          `${label} ${outcome}`,
        ).toBe(expected);
      }
      // Shares are each stage's runs over all selected runs and sum to one.
      for (const row of stages)
        expect(row.runShare, label).toBeCloseTo(row.runs / summary.runs, 10);
      if (summary.runs > 0)
        expect(
          stages.reduce((sum, row) => sum + row.runShare, 0),
          label,
        ).toBeCloseTo(1, 10);
      else expect(stages, label).toEqual([]);
      // Duration observations split exactly; every stage's evaluated count matches its outcomes.
      expect(
        stages.reduce((sum, row) => sum + row.duration.contributingCount, 0),
        label,
      ).toBe(summary.duration.contributingCount);
      for (const row of stages) expect(row.evaluated + row.excluded, label).toBe(row.runs);
    }
  });

  it('apportions exactly by weights', () => {
    expect(apportion(171, [5, 4, 3, 4, 2]).reduce((a, b) => a + b, 0)).toBe(171);
    expect(apportion(0, [1, 2])).toEqual([0, 0]);
    expect(apportion(7, [1, 1, 1])).toEqual([3, 2, 2]);
  });
});
