import { ConnectionSetupError } from '../../../connections/index.js';
import type { ApiHttpResponse } from '../http-server.js';
import type { ApiApplications } from './applications.js';
import { invalidQuery, invalidRequest, isObject, problem, unavailable } from './responses.js';

type Connections = NonNullable<ApiApplications['connections']>;

type Resource = (data: unknown, status?: number) => ApiHttpResponse;

export async function dispatchConnection(
  applications: ApiApplications,
  method: string,
  url: URL,
  body: unknown,
): Promise<ApiHttpResponse | undefined> {
  if (url.pathname !== '/api/v1/connections' && !url.pathname.startsWith('/api/v1/connections/'))
    return undefined;
  const service = applications.connections;
  if (!service) return unavailable('connections');
  if (url.search !== '') return invalidQuery('Connection routes do not accept query parameters');
  const resource: Resource = (data, status = 200) => ({
    status,
    body: { data, meta: { asOf: applications.now() } },
    headers: { 'cache-control': 'no-store' },
  });
  if (method === 'GET' || method === 'HEAD') return readConnection(service, url.pathname, resource);
  if (method !== 'POST') return notFound();
  if (!validCommand(body))
    return invalidRequest(
      'idempotencyKey',
      'A non-empty idempotency key of at most 200 characters is required',
    );
  try {
    return await commandConnection(service, url.pathname, body.idempotencyKey, resource);
  } catch (error) {
    return problem(
      409,
      'Conflict',
      error instanceof ConnectionSetupError
        ? error.message
        : 'Connection setup is unavailable. Check the credential store and retry.',
    );
  }
}

function validCommand(body: unknown): body is { idempotencyKey: string } {
  return (
    isObject(body) &&
    Object.keys(body).every((key) => key === 'idempotencyKey') &&
    typeof body.idempotencyKey === 'string' &&
    body.idempotencyKey.trim().length > 0 &&
    body.idempotencyKey.length <= 200
  );
}

function readConnection(
  service: Connections,
  pathname: string,
  resource: Resource,
): ApiHttpResponse {
  if (pathname === '/api/v1/connections') return resource(service.list());
  const id = /^\/api\/v1\/connections\/sessions\/([a-zA-Z0-9-]+)$/.exec(pathname)?.[1];
  if (!id) return notFound();
  const session = service.get(id);
  return session
    ? resource(session)
    : problem(
        404,
        'Not Found',
        'Setup session expired or was interrupted by a server restart. Check the connection before retrying.',
      );
}

async function commandConnection(
  service: Connections,
  pathname: string,
  key: string,
  resource: Resource,
): Promise<ApiHttpResponse> {
  const command = /^\/api\/v1\/connections\/([a-zA-Z0-9-]+)\/commands\/(check|connect)$/.exec(
    pathname,
  );
  if (command)
    return command[2] === 'check'
      ? resource(await service.check(command[1]!))
      : resource(await service.start(command[1]!, key), 202);
  const id = /^\/api\/v1\/connections\/sessions\/([a-zA-Z0-9-]+)\/commands\/cancel$/.exec(
    pathname,
  )?.[1];
  if (!id) return notFound();
  const session = await service.cancel(id);
  return session ? resource(session) : notFound();
}

function notFound() {
  return problem(404, 'Not Found', 'Setup session is no longer available.');
}
