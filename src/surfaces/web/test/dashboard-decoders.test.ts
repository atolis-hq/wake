import { describe, expect, it } from 'vitest';
import {
  DashboardResourceValue,
  DashboardWindowValue,
} from '../../api/contracts/transport-values.js';
import { decodeDashboardPanel } from '../src/api/dashboard-decoders.js';
import { panelFixture } from './fixtures/workflow-dashboard.js';

const query = {
  window: DashboardWindowValue.Week,
  to: '2026-11-29T12:00:00.000Z',
  resource: DashboardResourceValue.Usd,
} as const;
const clone = <Value>(value: Value): Value => JSON.parse(JSON.stringify(value)) as Value;

describe('dashboard panel decoders', () => {
  it.each(['summary', 'outcomes', 'resources', 'stages'] as const)(
    'round-trips the typed %s fixture',
    (panel) => {
      const fixture = panelFixture(panel, query);
      expect(decodeDashboardPanel(panel)(clone(fixture))).toEqual(fixture);
    },
  );

  it('preserves null measurements and explicit zeros', () => {
    const empty = panelFixture('resources', query, 'no-data');
    const decoded = decodeDashboardPanel('resources')(clone(empty));
    expect(decoded.buckets[0]?.usd.total).toBeNull();
    const withZero = panelFixture('resources', query).buckets.find((b) => b.usd.total === 0);
    expect(withZero).toBeDefined();
    expect(
      decodeDashboardPanel('resources')(clone(panelFixture('resources', query))).buckets,
    ).toContainEqual(
      expect.objectContaining({ usd: expect.objectContaining({ total: 0, contributingCount: 2 }) }),
    );
  });

  it('rejects a response for a different panel', () => {
    expect(() => decodeDashboardPanel('stages')(clone(panelFixture('summary', query)))).toThrow(
      /panel/,
    );
  });

  it('rejects missing outcome kinds, bad rates, negative measurements and unknown units', () => {
    const summary = clone(panelFixture('summary', query)) as unknown as {
      summary: {
        outcomes: Record<string, number>;
        failureRate: number | null;
        duration: { total: number | null };
      };
      filters: { resource: string };
    };
    const decode = decodeDashboardPanel('summary');
    const broken = (change: (value: typeof summary) => void) => {
      const copy = clone(summary);
      change(copy);
      return () => decode(copy);
    };
    expect(broken((v) => delete v.summary.outcomes.Integrated)).toThrow(/outcomes.Integrated/);
    expect(broken((v) => (v.summary.failureRate = 1.5))).toThrow(/failureRate/);
    expect(broken((v) => (v.summary.duration.total = -1))).toThrow(/duration.total/);
    expect(broken((v) => (v.filters.resource = 'money'))).toThrow(/filters.resource/);
  });
});
