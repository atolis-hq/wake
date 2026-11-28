import type { ApiHttpResponse } from '../http-server.js';
import type { ApiApplications } from './applications.js';
import { invalidQuery, problem, unavailable } from './responses.js';

const usagePath = '/api/v1/runners/usage';
const refreshPath = '/api/v1/runners/usage/commands/refresh';

/** Live provider usage. Cached in memory, never journalled. */
export async function dispatchRunnerUsage(
  applications: ApiApplications,
  method: string,
  url: URL,
): Promise<ApiHttpResponse | undefined> {
  if (url.pathname !== usagePath && url.pathname !== refreshPath) return undefined;
  const service = applications.runnerUsage;
  if (!service) return unavailable('runner usage');
  if (url.search !== '') return invalidQuery('Runner usage routes do not accept query parameters');
  const reply = (data: unknown): ApiHttpResponse => ({
    status: 200,
    body: { data, meta: { asOf: applications.now() } },
    headers: { 'cache-control': 'no-store' },
  });
  if (url.pathname === usagePath && (method === 'GET' || method === 'HEAD'))
    return reply(await service.list());
  if (url.pathname === refreshPath && method === 'POST') return reply(await service.refresh());
  return problem(404, 'Not Found', `No route for ${url.pathname}`);
}
