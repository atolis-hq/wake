import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import type {
  DashboardPanelId,
  DashboardResourceMetric,
} from '../../../../api/contracts/analytics-dashboard.js';
import { ApiProblem } from '../../api/client.js';
import { useApiClient } from '../../api/context.js';
import type { DashboardPanelResponse } from '../../api/dashboard-decoders.js';
import { queryKeys } from '../../api/query-keys.js';
import { refreshPolicy } from '../../api/refresh-policy.js';
import type { DashboardSettings } from './dashboard-state.js';

/** Which controls a panel's request depends on; the others must not refetch it. */
const dependencies = {
  summary: { resolution: false, resource: false },
  outcomes: { resolution: true, resource: false },
  resources: { resolution: true, resource: true },
  stages: { resolution: false, resource: true },
} as const satisfies Record<DashboardPanelId, { resolution: boolean; resource: boolean }>;

export interface DashboardPanelContext {
  readonly settings: DashboardSettings;
  /** Changes the measure shared by the resource trend and stages table. */
  readonly setResource: (resource: DashboardResourceMetric) => void;
  /** One captured absolute instant shared by every panel until the next refresh. */
  readonly to: string;
  /** Reports the available workflow names and the data's last-updated instant to the page. */
  readonly onMeta: (meta: { readonly workflows: readonly string[]; readonly asOf: string }) => void;
}

const populationOf = (key: readonly unknown[]) => {
  const { window, workflow } = key[4] as { window?: string; workflow?: string };
  return `${window}|${workflow ?? ''}`;
};
const samePopulation = (a: readonly unknown[], b: readonly unknown[]) =>
  populationOf(a) === populationOf(b);

/** The request parameters a panel actually depends on. */
const paramsFor = (panel: DashboardPanelId, settings: DashboardSettings, to: string) => ({
  window: settings.window,
  to,
  workflow: settings.workflow,
  resolution: dependencies[panel].resolution ? settings.resolution : undefined,
  resource: dependencies[panel].resource ? settings.resource : undefined,
});

interface Shown<Data> {
  readonly cohort: string;
  readonly data: Data;
  readonly asOf: string;
}

/**
 * The result to show: the current response, else the last good one for the same population
 * (a failed refresh keeps it, labelled as previous). Another population never qualifies.
 */
function useShown<Data>(
  current: { readonly data: Data; readonly asOf: string } | undefined,
  isPlaceholder: boolean,
  cohort: string,
): { readonly data: Data; readonly asOf: string } | undefined {
  const lastGood = useRef<Shown<Data> | undefined>(undefined);
  if (current !== undefined && !isPlaceholder) lastGood.current = { cohort, ...current };
  if (current !== undefined) return current;
  return lastGood.current?.cohort === cohort ? lastGood.current : undefined;
}

/** An independent request per panel; a slow or failing panel never gates another. */
export function useDashboardPanel<Panel extends DashboardPanelId>(
  panel: Panel,
  { settings, to, onMeta }: DashboardPanelContext,
) {
  const client = useApiClient();
  const params = paramsFor(panel, settings, to);
  const key = queryKeys.observability.dashboardPanel(panel, params);
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => client.observability.workflowDashboardPanel(panel, params, signal),
    // Analytical views are explicit-refresh only (see refreshPolicy.observability).
    refetchInterval: refreshPolicy.observability,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: Infinity,
    // Previous data stands in only for the same population; a new window or workflow must
    // never show the old cohort's figures under the newly selected controls.
    placeholderData: (previous, previousQuery) =>
      previousQuery !== undefined && samePopulation(previousQuery.queryKey, key)
        ? previous
        : undefined,
  });
  const shown = useShown<DashboardPanelResponse<Panel>>(
    query.data === undefined ? undefined : { data: query.data.data, asOf: query.data.meta.asOf },
    query.isPlaceholderData,
    `${settings.window}|${settings.workflow ?? ''}`,
  );
  const data = shown?.data;
  const names = data?.workflows;
  const asOf = shown?.asOf;
  useEffect(() => {
    if (names !== undefined && asOf !== undefined) onMeta({ workflows: names, asOf });
  }, [names, asOf, onMeta]);
  return {
    data,
    /** Freshness of the maintained read model that produced the shown result. */
    asOf,
    error: query.error,
    /** True when a result is shown while a newer one loads. */
    updating: query.isFetching && data !== undefined,
    /** The shown result is not for the current request (refresh pending or failed). */
    stale: data !== undefined && (query.isPlaceholderData || query.error !== null),
    /** Not-ready is a retryable building state, not a failure. */
    building:
      query.error instanceof ApiProblem && query.error.problem.code === 'analytics-not-ready',
    refetch: () => void query.refetch(),
  };
}
