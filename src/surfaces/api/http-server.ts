import rateLimit from '@fastify/rate-limit';
import secureSession from '@fastify/secure-session';
import Fastify, { type FastifyInstance, type FastifyReply, type RouteHandlerMethod } from 'fastify';
import { verifyAccessKey, type SurfaceCredentials } from '../auth/credentials.js';
import { SurfaceCookieSecurity, SurfaceSessionAttribute } from '../auth/vocabulary.js';
import type { AssetSource } from '../web-host/asset-source.js';
import { problemDetails } from './problem-details.js';
import { BrowserRouteOutcome, routeBrowserRequest } from './router.js';

const operatorSessionLifetimeSeconds = 2 * 365 * 24 * 60 * 60;

declare module '@fastify/secure-session' {
  interface SessionData {
    operator?: boolean;
  }
}

export interface ApiHttpResponse {
  readonly status: number;
  readonly body: unknown;
  readonly contentType?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

/** A transport-only dispatcher supplied by Bootstrap composition. */
export interface ApiDispatcher {
  dispatch(
    method: string,
    pathname: string,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<ApiHttpResponse | undefined>;
}

export interface SurfaceHttpServerOptions {
  readonly dispatcher: ApiDispatcher;
  readonly operatorInstructionsMaxWriteBytes?: number;
  readonly credentials: SurfaceCredentials;
  readonly assets?: AssetSource;
  readonly auth?: {
    readonly disabled: boolean;
    readonly redeemGrant: (grant: string) => Promise<boolean>;
  };
  readonly webhookReceiver?: (
    body: Buffer,
    headers: Readonly<Record<string, string | string[] | undefined>>,
  ) => Promise<number>;
}

/**
 * The production HTTP surface. Public login routes are declared separately;
 * every operational API route is protected in its own Fastify scope before
 * Fastify parses the request body.
 */
export function createSurfaceHttpServer(options: SurfaceHttpServerOptions): FastifyInstance {
  const app = Fastify({ bodyLimit: 64 * 1024, logger: { level: 'error' }, trustProxy: true });
  app.register(rateLimit, { global: false });
  const authDisabled = options.auth?.disabled === true;
  app.register(secureSession, {
    key: Buffer.from(options.credentials.sessionPassword, 'base64url'),
    cookieName: 'wake_session',
    expiry: operatorSessionLifetimeSeconds,
    cookie: {
      httpOnly: true,
      maxAge: operatorSessionLifetimeSeconds,
      sameSite: 'lax',
      secure: SurfaceCookieSecurity.Auto,
      path: '/',
    },
  });
  app.setErrorHandler((error, request, reply) => {
    request.log.error({ err: error }, 'Wake HTTP request failed');
    if (isFastifyBodyLimitError(error))
      return sendFastifyJson(
        reply,
        {
          status: 413,
          body: problemDetails(413, 'Payload Too Large', 'The request body is too large.', {
            code: 'payload-too-large',
          }),
          contentType: 'application/problem+json',
        },
        false,
      );
    if (error instanceof SyntaxError || isFastifyMalformedJsonError(error))
      return sendFastifyJson(reply, errorResult(new MalformedJsonError()), false);
    return sendFastifyJson(reply, errorResult(error), false);
  });
  if (options.webhookReceiver !== undefined) {
    app.register(
      (webhooks, _pluginOptions, done) => {
        webhooks.removeAllContentTypeParsers();
        webhooks.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, callback) =>
          callback(null, body),
        );
        webhooks.post<{ Body: Buffer }>(
          '/github',
          { bodyLimit: 64 * 1024 },
          async (request, reply) => {
            const status = await options.webhookReceiver!(request.body, request.headers);
            return reply.code(status).send();
          },
        );
        done();
      },
      { prefix: '/webhooks' },
    );
  }

  app.get('/api/v1/auth/session', async (request, reply) => {
    if (authDisabled) return { authenticated: true };
    if (request.session.get(SurfaceSessionAttribute.Operator) === true)
      return { authenticated: true };
    return reply.code(401).send({ status: 401, title: 'Unauthorized' });
  });
  if (!authDisabled)
    app.post<{ Body: { accessKey?: unknown } }>(
      '/api/v1/auth/login',
      { bodyLimit: 1024, config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
      async (request, reply) => {
        const key = typeof request.body?.accessKey === 'string' ? request.body.accessKey : '';
        if (!verifyAccessKey(key, options.credentials.accessKey))
          return reply.code(401).send({ status: 401, title: 'Unauthorized' });
        request.session.set(SurfaceSessionAttribute.Operator, true);
        return { authenticated: true };
      },
    );
  if (!authDisabled)
    app.post<{ Body: { grant?: unknown } }>(
      '/api/v1/auth/redeem',
      { bodyLimit: 1024, config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
      async (request, reply) => {
        const grant = typeof request.body?.grant === 'string' ? request.body.grant : '';
        if (options.auth === undefined || !(await options.auth.redeemGrant(grant)))
          return reply.code(401).send({ status: 401, title: 'Unauthorized' });
        request.session.set(SurfaceSessionAttribute.Operator, true);
        return { authenticated: true };
      },
    );

  app.register(
    (protectedApi, _pluginOptions, done) => {
      protectedApi.addHook('onRequest', async (request, reply) => {
        if (!authDisabled && request.session.get(SurfaceSessionAttribute.Operator) !== true)
          return reply.code(401).send({ status: 401, title: 'Unauthorized' });
        if (request.url.startsWith('/api/v1/connections')) {
          reply.header('cache-control', 'no-store');
          const origin = request.headers.origin;
          if (
            request.method === 'POST' &&
            (request.headers['sec-fetch-site'] === 'cross-site' ||
              (origin !== undefined &&
                origin !== new URL(`${request.protocol}://${request.host}`).origin))
          )
            return reply.code(403).send({ status: 403, title: 'Forbidden' });
        }
      });
      const dispatchProtected: RouteHandlerMethod = async (request, reply) => {
        const controller = new AbortController();
        const abort = () => controller.abort();
        const close = () => {
          if (!reply.raw.writableFinished) abort();
        };
        request.raw.once('aborted', abort);
        reply.raw.once('close', close);
        let result: ApiHttpResponse | undefined;
        try {
          result = await options.dispatcher.dispatch(
            request.method,
            request.raw.url ?? request.url,
            request.body,
            controller.signal,
          );
        } catch (error) {
          if (controller.signal.aborted) return reply;
          throw error;
        } finally {
          request.raw.off('aborted', abort);
          reply.raw.off('close', close);
        }
        if (controller.signal.aborted) return reply;
        if (result === undefined)
          return sendFastifyJson(
            reply,
            {
              status: 404,
              body: problemDetails(404, 'Not Found', `No route for ${request.url}`),
              contentType: 'application/problem+json',
            },
            request.method === 'HEAD',
          );
        return sendFastifyJson(reply, result, request.method === 'HEAD');
      };
      protectedApi.post(
        '/triggers/:triggerId/commands/instructions',
        {
          bodyLimit: 6 * (options.operatorInstructionsMaxWriteBytes ?? 25 * 1024 * 1024) + 4096,
        },
        dispatchProtected,
      );
      protectedApi.all('/*', dispatchProtected);
      done();
    },
    { prefix: '/api/v1' },
  );

  app.route({
    method: ['GET', 'HEAD'],
    url: '/*',
    handler: async (request, reply) => {
      const pathname = new URL(request.raw.url ?? request.url, 'http://wake.local').pathname;
      const head = request.method === 'HEAD';
      const asset = await options.assets?.get(pathname);
      if (asset !== undefined) return sendFastifyAsset(reply, asset, head);
      if (routeBrowserRequest(request.method, pathname) === BrowserRouteOutcome.Spa) {
        const index = await options.assets?.get('/index.html');
        if (index !== undefined)
          return sendFastifyAsset(
            reply,
            { ...index, contentType: 'text/html; charset=utf-8' },
            head,
          );
      }
      return reply
        .code(404)
        .type('text/plain; charset=utf-8')
        .send(head ? undefined : 'Not Found');
    },
  });
  return app;
}

function errorResult(error: unknown): ApiHttpResponse {
  if (error instanceof MalformedJsonError)
    return {
      status: 400,
      body: problemDetails(400, 'Bad Request', 'The request body is not valid JSON.', {
        code: 'malformed-json',
      }),
      contentType: 'application/problem+json',
    };
  if (isUpstreamProviderError(error))
    return {
      status: 502,
      body: problemDetails(
        502,
        'Bad Gateway',
        'Wake could not complete the request because an external provider call failed (e.g. GitHub rate-limited or was unreachable). Retrying shortly usually resolves this.',
        { code: 'upstream-provider-error' },
      ),
      contentType: 'application/problem+json',
    };
  return {
    status: 500,
    body: problemDetails(500, 'Internal Server Error', 'Wake could not complete the request.'),
    contentType: 'application/problem+json',
  };
}

// Duck-types an octokit RequestError (or any similarly-shaped upstream HTTP
// client failure) by its `.status` field — the same detection already used
// for GitHub 404s in integrations/github/provider.ts's verifyArtifact. A
// synchronous command that happens to run while an external provider is
// rate-limited or unreachable should surface as a
// distinguishable gateway failure, not an opaque "Internal Server Error"
// indistinguishable from an actual Wake bug.
function isUpstreamProviderError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    typeof error.status === 'number' &&
    error.status >= 400
  );
}

class MalformedJsonError extends Error {}

function sendFastifyJson(reply: FastifyReply, result: ApiHttpResponse, head: boolean) {
  reply.code(result.status);
  reply.headers(result.headers ?? {});
  reply.type(result.contentType ?? 'application/json; charset=utf-8');
  return reply.send(head ? undefined : result.body);
}

function sendFastifyAsset(
  reply: FastifyReply,
  asset: {
    readonly body: Uint8Array;
    readonly contentType: string;
    readonly headers: Readonly<Record<string, string>>;
  },
  head: boolean,
) {
  reply.code(200);
  reply.headers(asset.headers);
  reply.header('content-length', asset.body.byteLength);
  reply.type(asset.contentType);
  return reply.send(head ? undefined : asset.body);
}

function isFastifyBodyLimitError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'FST_ERR_CTP_BODY_TOO_LARGE'
  );
}

function isFastifyMalformedJsonError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'FST_ERR_CTP_INVALID_JSON_BODY'
  );
}
