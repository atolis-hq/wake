import { ReportWindowId } from '../../../kernel/index.js';
import type { ApiHttpResponse } from '../http-server.js';
import { readWorkflowDashboard } from './analytics-dashboard.js';
import type { ApiApplications, CollectionQuery } from './applications.js';
import { collection, parseCollectionQuery } from './pagination.js';
import {
  ApiPathError,
  decodePathSegment,
  found,
  invalidPath,
  invalidQuery,
  noQuery,
  ok,
  problem,
  unavailable,
} from './responses.js';

const collectionRoutes = new Map<string, ReadonlySet<string>>([
  ['/api/v1/work-items', new Set(['cursor', 'limit', 'search', 'state'])],
  ['/api/v1/resources', new Set(['cursor', 'limit'])],
  ['/api/v1/workflow-instances', new Set(['cursor', 'limit', 'state'])],
  ['/api/v1/runs', new Set(['cursor', 'limit', 'state'])],
  ['/api/v1/runners', new Set(['cursor', 'limit'])],
  ['/api/v1/events', new Set(['cursor', 'limit', 'workItemKey'])],
  ['/api/v1/board', new Set(['cursor', 'limit'])],
]);

const reportRoutes = new Set([
  '/api/v1/observability/reports',
  '/api/v1/observability/summary',
  '/api/v1/observability/dashboards/workflows',
]);

export async function dispatchRead(
  applications: ApiApplications,
  method: string,
  url: URL,
  signal?: AbortSignal,
): Promise<ApiHttpResponse | undefined> {
  if (method !== 'GET' && method !== 'HEAD') return undefined;
  if (reportRoutes.has(url.pathname)) return readReports(applications, url, signal);
  if (url.pathname === '/api/v1/triggers') return noQuery(url, () => readTriggers(applications));
  const resource = await readSingleton(applications, url);
  if (resource !== undefined) return resource;
  const page = await readCollection(applications, url);
  if (page !== undefined) return page;
  if (url.search !== '') return invalidQuery('This resource does not accept query parameters');
  const trigger = /^\/api\/v1\/triggers\/([^/]+)$/.exec(url.pathname);
  if (trigger !== null) {
    const id = decodePathSegment(trigger[1]!);
    if (id instanceof ApiPathError) return invalidPath(id.message);
    return applications.triggers === undefined
      ? unavailable('triggers')
      : found(await applications.triggers.detail(id));
  }
  return readDetail(applications, url.pathname);
}

async function readSingleton(
  applications: ApiApplications,
  url: URL,
): Promise<ApiHttpResponse | undefined> {
  switch (url.pathname) {
    case '/api/v1/control-plane/status':
      return noQuery(url, async () => ok(await applications.controlPlane.status()));
    case '/api/v1/observability/metrics':
      return readMetrics(applications, url);
    case '/api/v1/status':
      return applications.status === undefined
        ? unavailable('status')
        : noQuery(url, async () => ok(await applications.status!.get()));
    case '/api/v1/system/health':
      return noQuery(url, async () => ok(await applications.system.health()));
    case '/api/v1/system/configuration':
      return noQuery(url, async () => ok(await applications.system.configuration()));
    case '/api/v1/system/commands':
      return noQuery(url, async () => ok(await applications.system.commands()));
    case '/api/v1/system/webhooks':
      return applications.system.webhooks === undefined
        ? unavailable('webhooks')
        : noQuery(url, async () => ok(await applications.system.webhooks!()));
    case '/api/v1/workflow-diagrams':
      return readWorkflowDiagrams(applications, url);
    default:
      return readWorkflowList(applications, url);
  }
}

async function readWorkflowList(
  applications: ApiApplications,
  url: URL,
): Promise<ApiHttpResponse | undefined> {
  if (url.pathname !== '/api/v1/workflows') return undefined;
  return applications.workflows === undefined
    ? unavailable('workflows')
    : noQuery(url, async () => ok(await applications.workflows!.list()));
}

async function readWorkflowDiagrams(
  applications: ApiApplications,
  url: URL,
): Promise<ApiHttpResponse> {
  const allowed = new Set(['workItemKey']);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1)
      return invalidQuery(`Unknown or repeated query parameter: ${key}`, key);
  }
  if (applications.workflowDiagrams === undefined) return unavailable('workflow-diagrams');
  return ok(
    await applications.workflowDiagrams.get(url.searchParams.get('workItemKey') ?? undefined),
  );
}

async function readMetrics(applications: ApiApplications, url: URL): Promise<ApiHttpResponse> {
  const allowed = new Set(['days']);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1)
      return invalidQuery(`Unknown or repeated query parameter: ${key}`, key);
  }
  const raw = url.searchParams.get('days');
  const days = raw === null ? 7 : Number(raw);
  if (!/^[1-9]\d*$/.test(raw ?? '7') || !Number.isSafeInteger(days) || days > 31)
    return invalidQuery('days must be an integer from 1 to 31', 'days');
  return ok(await applications.observability.metrics({ days }));
}

async function readCollection(
  applications: ApiApplications,
  url: URL,
): Promise<ApiHttpResponse | undefined> {
  const allowed = collectionRoutes.get(url.pathname);
  if (allowed === undefined) return undefined;
  const query = parseCollectionQuery(url.searchParams, allowed);
  if ('status' in query) return query;
  return collectionResult(applications, url.pathname, query);
}

async function collectionResult(
  applications: ApiApplications,
  pathname: string,
  query: CollectionQuery,
): Promise<ApiHttpResponse> {
  switch (pathname) {
    case '/api/v1/work-items':
      return collection(await applications.work.list(query), query);
    case '/api/v1/resources':
      return collection(await applications.resources.list(query), query);
    case '/api/v1/workflow-instances':
      return collection(await applications.orchestration.list(query), query);
    case '/api/v1/runs':
      return collection(await applications.execution.list(query), query);
    case '/api/v1/runners':
      return applications.execution.runners === undefined
        ? unavailable('runners')
        : collection(await applications.execution.runners(query), query);
    case '/api/v1/board': {
      if (applications.board === undefined) return unavailable('board');
      const board = await applications.board.list(query);
      const response = collection(board, query);
      return {
        ...response,
        body: { ...(response.body as object), conditionCounts: board.conditionCounts },
      };
    }
    default:
      return collection(await applications.events.list(query), query);
  }
}

async function readDetail(
  applications: ApiApplications,
  pathname: string,
): Promise<ApiHttpResponse | undefined> {
  const workSubresource = await readWorkSubresource(applications, pathname);
  if (workSubresource !== undefined) return workSubresource;
  const transcript = /^\/api\/v1\/runs\/([^/]+)\/transcript$/.exec(pathname)?.[1];
  if (transcript !== undefined) return readTranscript(applications, transcript);
  const work = /^\/api\/v1\/work-items\/([^/]+)$/.exec(pathname)?.[1];
  if (work !== undefined) return readWork(applications, work);
  const workflow = /^\/api\/v1\/workflows\/([^/]+)$/.exec(pathname)?.[1];
  if (workflow !== undefined) {
    const name = decodePathSegment(workflow);
    if (name instanceof ApiPathError) return invalidPath(name.message);
    return applications.workflows === undefined
      ? unavailable('workflows')
      : found(await applications.workflows.get(name));
  }
  const run = /^\/api\/v1\/runs\/([^/]+)$/.exec(pathname)?.[1];
  return run === undefined ? undefined : readRun(applications, run);
}

async function readWorkSubresource(applications: ApiApplications, pathname: string) {
  const workTranscript = /^\/api\/v1\/work-items\/([^/]+)\/transcripts\/([^/]+)$/.exec(pathname);
  if (workTranscript?.[1] !== undefined && workTranscript[2] !== undefined)
    return readWorkTranscript(applications, workTranscript[1], workTranscript[2]);
  const artifact = /^\/api\/v1\/work-items\/([^/]+)\/artifacts\/([^/]+)$/.exec(pathname);
  if (artifact?.[1] !== undefined && artifact[2] !== undefined)
    return readWorkArtifact(applications, artifact[1], artifact[2]);
  return undefined;
}

async function readWorkArtifact(
  applications: ApiApplications,
  keySegment: string,
  revisionSegment: string,
): Promise<ApiHttpResponse> {
  const key = decodePathSegment(keySegment);
  const revisionId = decodePathSegment(revisionSegment);
  if (key instanceof ApiPathError) return invalidPath(key.message);
  if (revisionId instanceof ApiPathError) return invalidPath(revisionId.message);
  if (applications.work.artifact === undefined) return unavailable('artifact');
  const artifact = await applications.work.artifact(key, revisionId);
  if (artifact === undefined) return found(undefined);
  return {
    status: 200,
    body: artifact.bytes,
    contentType: artifact.mediaType,
    headers: {
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(artifact.filename)}`,
      'content-length': String(artifact.bytes.byteLength),
    },
  };
}

async function readWorkTranscript(
  applications: ApiApplications,
  keySegment: string,
  groupSegment: string,
) {
  const key = decodePathSegment(keySegment);
  const groupId = decodePathSegment(groupSegment);
  if (key instanceof ApiPathError) return invalidPath(key.message);
  if (groupId instanceof ApiPathError) return invalidPath(groupId.message);
  if (applications.work.transcript === undefined) return unavailable('transcript');
  return found(await applications.work.transcript(key, groupId));
}

async function readTranscript(applications: ApiApplications, segment: string) {
  const runId = decodePathSegment(segment);
  if (runId instanceof ApiPathError) return invalidPath(runId.message);
  if (applications.execution.transcript === undefined)
    return unavailable('transcript', await applications.execution.get?.(runId));
  return found(await applications.execution.transcript(runId));
}

async function readWork(applications: ApiApplications, segment: string) {
  const key = decodePathSegment(segment);
  return key instanceof ApiPathError
    ? invalidPath(key.message)
    : found(await applications.work.detail(key));
}

async function readRun(applications: ApiApplications, segment: string) {
  const runId = decodePathSegment(segment);
  return runId instanceof ApiPathError
    ? invalidPath(runId.message)
    : found(await applications.execution.get?.(runId));
}

async function readReports(
  applications: ApiApplications,
  url: URL,
  signal?: AbortSignal,
): Promise<ApiHttpResponse> {
  if (url.pathname === '/api/v1/observability/dashboards/workflows')
    return readWorkflowDashboard(applications, url, signal);
  const reports = applications.observability.reports;
  if (reports === undefined) return unavailable('reports');
  const summary = url.pathname.endsWith('/summary');
  const allowed = new Set(summary ? ['window'] : ['window', 'report']);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1)
      return invalidQuery(`Unknown or repeated query parameter: ${key}`, key);
  }
  if (!summary && url.search === '')
    return ok({ data: reports.catalogue(), meta: { asOf: applications.now() } });
  const raw = url.searchParams.get('window');
  const window = Object.values(ReportWindowId).find((id) => id === raw);
  if (window === undefined) return invalidQuery('window must be 1d, 3d, 5d or 7d', 'window');
  if (summary) return readyReport(reports, () => reports.summary(window, signal));
  const report = url.searchParams.get('report');
  if (!registeredReport(reports, report))
    return invalidQuery('Unknown report identifier', 'report');
  return readyReport(reports, () => reports.report(report, window, signal), report);
}

async function readTriggers(applications: ApiApplications): Promise<ApiHttpResponse> {
  return applications.triggers === undefined
    ? unavailable('triggers')
    : ok(await applications.triggers.list());
}

async function reportsReady(
  reports: NonNullable<ApiApplications['observability']['reports']>,
  id?: string,
) {
  return reports.ready === undefined || (await reports.ready(id));
}

function registeredReport(
  reports: NonNullable<ApiApplications['observability']['reports']>,
  report: string | null,
): report is string {
  return report !== null && reports.catalogue().some(({ id }) => id === report);
}

async function readyReport(
  reports: NonNullable<ApiApplications['observability']['reports']>,
  read: () => Promise<unknown>,
  id?: string,
): Promise<ApiHttpResponse> {
  if (!(await reportsReady(reports, id)))
    return problem(
      503,
      'Analytics unavailable',
      'Analytics read models are catching up. Retry shortly.',
      { code: 'analytics-not-ready', retryable: true },
    );
  return ok(await read());
}
