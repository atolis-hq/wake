import type {
  DashboardResolution,
  DashboardResourceMetric,
  DashboardWindowId,
} from '../../../../api/contracts/analytics-dashboard.js';
import {
  DashboardResolutionValue,
  DashboardResourceValue,
  DashboardWindowValue,
} from '../../../../api/contracts/transport-values.js';
import {
  dashboardResolutions,
  dashboardResources,
  dashboardWindows,
} from '../../api/dashboard-decoders.js';

export const defaultWindow: DashboardWindowId = DashboardWindowValue.Week;

export const defaultResource: DashboardResourceMetric = DashboardResourceValue.Duration;

export const defaultResolution: DashboardResolution = DashboardResolutionValue.Auto;

/** URL parameter names, which deliberately match the API's query parameters. */
const paramShape = { window: true, workflow: true, resource: true, resolution: true };

export const param = Object.fromEntries(Object.keys(paramShape).map((key) => [key, key])) as {
  readonly [Name in keyof typeof paramShape]: Name;
};

/** Versioned so a future change of meaning can ignore older saved preferences. */
export const storageKey = 'wake.analytics.workflow-performance.v1';

export interface StoredPreferences {
  readonly resource?: DashboardResourceMetric;
  readonly resolution?: DashboardResolution;
}

export interface DashboardSettings {
  readonly window: DashboardWindowId;
  readonly workflow: string | undefined;
  readonly resource: DashboardResourceMetric;
  readonly resolution: DashboardResolution;
}

const pick = <Value extends string>(values: readonly Value[], value: unknown) =>
  values.find((candidate) => candidate === value);

export function readStoredPreferences(
  storage: Pick<Storage, 'getItem'> | undefined,
): StoredPreferences {
  try {
    const raw = storage?.getItem(storageKey);
    if (raw === null || raw === undefined) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return {};
    const record = parsed as Record<string, unknown>;
    const resource = pick(dashboardResources, record.resource);
    const resolution = pick(dashboardResolutions, record.resolution);
    return {
      ...(resource === undefined ? {} : { resource }),
      ...(resolution === undefined ? {} : { resolution }),
    };
  } catch {
    return {};
  }
}

export function writeStoredPreferences(
  storage: Pick<Storage, 'setItem'> | undefined,
  preferences: StoredPreferences,
): void {
  try {
    storage?.setItem(storageKey, JSON.stringify(preferences));
  } catch {
    // Storage can be unavailable or full; preferences are a convenience only.
  }
}

/** Explicit URL settings win over saved preferences, which win over defaults. */
export function resolveSettings(
  search: URLSearchParams,
  stored: StoredPreferences,
): DashboardSettings {
  const workflow = search.get(param.workflow);
  return {
    window: pick(dashboardWindows, search.get(param.window)) ?? defaultWindow,
    workflow: workflow === null || workflow === '' ? undefined : workflow,
    resource:
      pick(dashboardResources, search.get(param.resource)) ?? stored.resource ?? defaultResource,
    resolution:
      pick(dashboardResolutions, search.get(param.resolution)) ??
      stored.resolution ??
      defaultResolution,
  };
}

/** One absolute `to` per refresh, so every panel and control change shares the same bounds. */
export const captureTo = (now: Date): string =>
  new Date(Math.floor(now.getTime() / 1000) * 1000).toISOString();
