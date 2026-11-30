import { describe, expect, it } from 'vitest';
import {
  DashboardResolutionValue,
  DashboardResourceValue,
  DashboardWindowValue,
} from '../../api/contracts/transport-values.js';
import {
  captureTo,
  readStoredPreferences,
  resolveSettings,
  storageKey,
  writeStoredPreferences,
} from '../src/features/analytics-dashboard/dashboard-state.js';

const search = (query: string) => new URLSearchParams(query);
const storage = (value: string | null) => ({ getItem: () => value });

describe('dashboard settings', () => {
  it('defaults to 7 days, run duration and automatic resolution', () => {
    expect(resolveSettings(search(''), {})).toEqual({
      window: DashboardWindowValue.Week,
      workflow: undefined,
      resource: 'duration',
      resolution: DashboardResolutionValue.Auto,
    });
  });

  it('lets explicit URL settings override saved preferences, which override defaults', () => {
    const saved = {
      resource: DashboardResourceValue.Tokens,
      resolution: DashboardResolutionValue.Detailed,
    } as const;
    expect(resolveSettings(search(''), saved)).toMatchObject(saved);
    expect(resolveSettings(search('resource=usd'), saved)).toMatchObject({
      resource: DashboardResourceValue.Usd,
      resolution: DashboardResolutionValue.Detailed,
    });
    expect(resolveSettings(search('window=30d&workflow=bug-fix&resolution=auto'), saved)).toEqual({
      window: DashboardWindowValue.Month,
      workflow: 'bug-fix',
      resource: 'tokens',
      resolution: DashboardResolutionValue.Auto,
    });
  });

  it('ignores invalid URL values instead of sending them to the API', () => {
    expect(
      resolveSettings(search('window=1y&resource=money&resolution=fine&workflow='), {}),
    ).toEqual({
      window: DashboardWindowValue.Week,
      workflow: undefined,
      resource: 'duration',
      resolution: DashboardResolutionValue.Auto,
    });
  });

  it('tolerates corrupt, partial or unavailable storage', () => {
    expect(readStoredPreferences(storage('not json'))).toEqual({});
    expect(readStoredPreferences(storage('null'))).toEqual({});
    expect(readStoredPreferences(storage('{"resource":"usd","resolution":"bogus"}'))).toEqual({
      resource: 'usd',
    });
    expect(
      readStoredPreferences({
        getItem: () => {
          throw new Error('denied');
        },
      }),
    ).toEqual({});
    expect(readStoredPreferences(undefined)).toEqual({});
  });

  it('writes a versioned key', () => {
    const written: [string, string][] = [];
    writeStoredPreferences(
      { setItem: (key, value) => written.push([key, value]) },
      { resource: 'usd' },
    );
    expect(storageKey).toMatch(/\.v1$/);
    expect(written).toEqual([[storageKey, '{"resource":"usd"}']]);
  });

  it('captures one whole-second UTC instant', () => {
    expect(captureTo(new Date('2026-11-29T12:34:56.789Z'))).toBe('2026-11-29T12:34:56.000Z');
  });
});
