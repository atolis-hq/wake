import { z } from 'zod';
import type { WorkflowDashboardQuery } from '../contracts/analytics-dashboard.js';
import {
  DashboardPanelValue,
  DashboardResolutionValue,
  DashboardResourceValue,
  DashboardWindowValue,
} from '../contracts/transport-values.js';
import type { ApiHttpResponse } from '../http-server.js';
import type { ApiApplications } from './applications.js';
import { invalidQuery, ok, problem, unavailable } from './responses.js';

const querySchema = z
  .object({
    window: z.enum(DashboardWindowValue).default(DashboardWindowValue.Week),
    resolution: z.enum(DashboardResolutionValue).default(DashboardResolutionValue.Auto),
    resource: z.enum(DashboardResourceValue).default(DashboardResourceValue.Duration),
    panel: z.enum(DashboardPanelValue).optional(),
    to: z
      .string()
      .refine(validInstant, 'to must be a valid UTC RFC 3339 instant ending in Z')
      .optional(),
    workflow: z
      .string()
      .min(1)
      .max(256)
      .refine(validWorkflow, 'workflow must be a nonempty workflow name without control characters')
      .optional(),
  })
  .strict();

export async function readWorkflowDashboard(
  applications: ApiApplications,
  url: URL,
  signal?: AbortSignal,
): Promise<ApiHttpResponse> {
  const query = parseQuery(url);
  if ('status' in query) return query;
  const dashboards = applications.observability.dashboards;
  if (dashboards === undefined) return unavailable('dashboards');
  if (!(await dashboards.ready()))
    return problem(
      503,
      'Analytics unavailable',
      'Analytics read models are catching up. Retry shortly.',
      {
        code: 'analytics-not-ready',
        retryable: true,
      },
    );
  return ok(await dashboards.workflows({ ...query, ...(signal === undefined ? {} : { signal }) }));
}

function parseQuery(url: URL): WorkflowDashboardQuery | ApiHttpResponse {
  const allowed = new Set(Object.keys(querySchema.shape));
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1)
      return invalidQuery(`Unknown or repeated query parameter: ${key}`, key);
  }
  const parsed = querySchema.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return invalidQuery(issue.message, issue.path.join('.'));
  }
  // Optional zod properties may explicitly include undefined; transport queries omit them.
  const { window, resolution, resource, panel, to, workflow } = parsed.data;
  return {
    window,
    resolution,
    resource,
    ...(panel === undefined ? {} : { panel }),
    ...(to === undefined ? {} : { to }),
    ...(workflow === undefined ? {} : { workflow }),
  };
}

function validWorkflow(value: string) {
  return (
    value.trim() !== '' &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}

function validInstant(value: string) {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z$/.exec(value);
  if (match === null || Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4]) > 59)
    return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === match[1];
}
