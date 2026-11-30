import { describe, expect, it } from 'vitest';
import {
  describeBucket,
  describeCoverage,
  formatDuration,
  formatPercent,
  formatResource,
  isPartial,
  recognizedOutcomes,
} from '../src/features/analytics-dashboard/dashboard-format.js';
import { measurementOf, outcomeStatistics } from './fixtures/workflow-dashboard.js';

describe('dashboard formatting', () => {
  it('shows No data for a missing measurement and keeps a recorded zero', () => {
    expect(formatResource('usd', null)).toBe('No data');
    expect(formatResource('tokens', null)).toBe('No data');
    expect(formatPercent(null)).toBe('No data');
    expect(formatResource('usd', 0)).toBe('$0.00');
    expect(formatResource('tokens', 0)).toBe('0');
    expect(formatPercent(0)).toBe('0%');
    expect(formatDuration(0)).toBe('0 ms');
  });

  it('formats durations compactly', () => {
    expect(formatDuration(12_300)).toBe('12.3 s');
    expect(formatDuration(252_000)).toBe('4m 12s');
    expect(formatDuration(3_900_000)).toBe('1h 05m');
    expect(formatDuration(119_900)).toBe('2m 00s');
    expect(formatDuration(59_990)).toBe('1m 00s');
    expect(formatResource('usd', 0.00004)).toBe('<$0.0001');
  });

  it('states coverage against the eligible population and flags partial reporting', () => {
    const partial = measurementOf([0.1, 0.2], 5);
    expect(describeCoverage('usd', partial)).toBe(
      'USD reported for 2 of 5 eligible runs, 3 missing',
    );
    expect(isPartial(partial)).toBe(true);
    expect(isPartial(measurementOf([0], 1))).toBe(false);
    expect(
      describeCoverage('duration', measurementOf([1], 3, { invalid: 1, notApplicable: 2 })),
    ).toBe('duration reported for 1 of 3 eligible runs, 1 missing, 1 invalid, 2 not applicable');
  });

  it('names bucket sizes', () => {
    expect([900_000, 3_600_000, 21_600_000, 86_400_000].map(describeBucket)).toEqual([
      '15 minutes',
      '1 hour',
      '6 hours',
      '1 day',
    ]);
  });
});

describe('rejection rate basis', () => {
  it('excludes execution failures from the rejection denominator but not from failure rate', () => {
    const mixed = outcomeStatistics({ 'Execution failed': 1, Rejected: 1 });
    expect(mixed.failureRate).toBe(0.5);
    expect(mixed.rejectionRate).toBe(1);
    expect(recognizedOutcomes(mixed)).toBe(1);
    const onlyFailed = outcomeStatistics({ 'Execution failed': 2 });
    expect(onlyFailed.failureRate).toBe(1);
    expect(onlyFailed.rejectionRate).toBeNull();
  });
});
