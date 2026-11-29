import { describe, expect, it } from 'vitest';
import type {
  AcceptedCommandResponse,
  ApiCommandResult,
  AuditEventResponse,
  RunTranscriptResponse,
  WebhookSetupResponse,
  WorkItemResponse,
  WorkItemTranscriptResponse,
} from '../../../src/surfaces/api/contracts/index.js';
import type {
  ApiApplications,
  ApiCollectionPage,
  ApiResourceResult,
  CollectionQuery,
} from '../../../src/surfaces/api/routes/index.js';
import { createApiDispatcher } from '../../../src/surfaces/api/routes/index.js';

describe('API domain routes', () => {
  it('serves operator-only webhook setup instructions when the provider exposes them', async () => {
    const dispatcher = createApiDispatcher(
      applications({
        webhooks: async () =>
          resource({
            adapters: [
              {
                adapter: 'github',
                provider: 'github',
                hooks: [
                  {
                    scope: 'atolis-hq/wake',
                    endpoint: 'https://wake.example/webhooks/github',
                    events: ['issues'],
                    secret: 'secret',
                  },
                ],
              },
            ],
          }),
      }),
    );

    expect(
      (await dispatcher.dispatch('GET', '/api/v1/system/webhooks', undefined))?.body,
    ).toMatchObject({
      data: { adapters: [{ hooks: [{ secret: 'secret' }] }] },
    });
  });

  it('serves definition diagrams and an optional work-item instance overlay from one endpoint', async () => {
    const diagrams = [
      {
        id: 'dark-factory',
        label: 'Dark Factory',
        direction: 'left-to-right' as const,
        stages: [{ id: 'refine', label: 'Refine', children: [] }],
        transitions: [],
      },
    ];
    const requests: Array<string | undefined> = [];
    const dispatcher = createApiDispatcher({
      ...applications(),
      workflowDiagrams: {
        get: async (workItemKey?: string) => {
          requests.push(workItemKey);
          return resource({ diagrams });
        },
      },
    } as ApiApplications);

    expect(
      (await dispatcher.dispatch('GET', '/api/v1/workflow-diagrams', undefined))?.body,
    ).toMatchObject({ data: { diagrams: [{ id: 'dark-factory' }] } });
    expect(
      (
        await dispatcher.dispatch(
          'GET',
          '/api/v1/workflow-diagrams?workItemKey=wk_d29yay1kZW1v',
          undefined,
        )
      )?.body,
    ).toMatchObject({ data: { diagrams: [{ id: 'dark-factory' }] } });
    expect(requests).toEqual([undefined, 'wk_d29yay1kZW1v']);
  });

  it('serves a name-and-role workflow list and per-workflow detail', async () => {
    const dispatcher = createApiDispatcher({
      ...applications(),
      workflows: {
        list: async () =>
          resource({
            workflows: [
              { name: 'main', role: 'root' as const },
              { name: 'review', role: 'child' as const },
            ],
          }),
        get: async (name: string) => (name === 'review' ? resource({ name }) : undefined),
      },
    } as unknown as ApiApplications);

    expect((await dispatcher.dispatch('GET', '/api/v1/workflows', undefined))?.body).toMatchObject({
      data: {
        workflows: [
          { name: 'main', role: 'root' },
          { name: 'review', role: 'child' },
        ],
      },
    });
    expect(
      (await dispatcher.dispatch('GET', '/api/v1/workflows/review', undefined))?.body,
    ).toMatchObject({ data: { name: 'review' } });
    expect((await dispatcher.dispatch('GET', '/api/v1/workflows/missing', undefined))?.status).toBe(
      404,
    );
  });

  it('reads a work item transcript group without exposing storage details', async () => {
    const key = 'wk_d29yay1kZW1v';
    const dispatcher = createApiDispatcher(
      applications({
        work: {
          transcript: async (receivedKey, groupId) => {
            expect(receivedKey).toBe(key);
            expect(groupId).toBe('session--codex--opaque-group');
            return resource({
              groupId,
              available: true,
              entries: [
                {
                  occurredAt: '2026-07-31T10:00:00.000Z',
                  channel: 'input',
                  text: 'Investigate the failure',
                  runId: 'run-1',
                  groupId,
                  durationMs: 1_000,
                },
              ],
            });
          },
        },
      }),
    );

    const response = await dispatcher.dispatch(
      'GET',
      `/api/v1/work-items/${key}/transcripts/session--codex--opaque-group`,
      undefined,
    );

    expect(response?.status).toBe(200);
    const encoded = JSON.stringify(response?.body);
    expect(encoded).not.toContain('C:\\private');
    expect(encoded).not.toContain('provider-session');
  });

  it('retains the run transcript deep link by resolving its containing group', async () => {
    const dispatcher = createApiDispatcher(
      applications({
        execution: {
          transcript: async (runId) =>
            resource({
              runId,
              groupId: 'run--opaque-group',
              available: true,
              entries: [
                {
                  occurredAt: '2026-07-31T10:00:00.000Z',
                  channel: 'agent',
                  text: 'DONE',
                  runId,
                  groupId: 'run--opaque-group',
                },
              ],
            }),
        },
      }),
    );

    expect(
      (await dispatcher.dispatch('GET', '/api/v1/runs/run-1/transcript', undefined))?.body,
    ).toMatchObject({
      data: { groupId: 'run--opaque-group', entries: [{ runId: 'run-1' }] },
    });
  });

  it('keeps missing transcript artifacts unavailable rather than reconstructing them', async () => {
    const dispatcher = createApiDispatcher(
      applications({
        execution: {
          transcript: async (runId) => resource({ runId, available: false, entries: [] }),
        },
      }),
    );

    expect(
      (await dispatcher.dispatch('GET', '/api/v1/runs/run-1/transcript', undefined))?.body,
    ).toMatchObject({
      data: { available: false, entries: [] },
    });
  });

  it('keeps an expired work-item transcript group unavailable instead of returning a 404', async () => {
    const dispatcher = createApiDispatcher(
      applications({
        work: {
          transcript: async (_key, groupId) => resource({ groupId, available: false, entries: [] }),
        },
      }),
    );

    const response = await dispatcher.dispatch(
      'GET',
      '/api/v1/work-items/wk_d29yay1kZW1v/transcripts/run--expired',
      undefined,
    );

    expect(response?.status).toBe(200);
    expect(response?.body).toMatchObject({ data: { available: false, entries: [] } });
  });

  it('uses the newest contributing sample for resource metadata instead of serialization time', async () => {
    const dispatcher = createApiDispatcher({
      ...applications(),
      now: () => '2026-07-31T11:00:00.000Z',
      controlPlane: {
        status: async () =>
          resource({ dispatchPaused: false, updatedAt: '2026-07-31T10:00:00.000Z' }),
      },
    });

    const response = await dispatcher.dispatch('GET', '/api/v1/control-plane/status', undefined);

    expect(response?.body).toMatchObject({
      data: { updatedAt: '2026-07-31T10:00:00.000Z' },
      meta: { asOf: '2026-07-31T10:00:00.000Z' },
    });
  });

  it('groups read operations by domain and returns RFC9457 problem details for an unknown route', async () => {
    const dispatcher = createApiDispatcher(applications());
    expect(
      (await dispatcher.dispatch('GET', '/api/v1/control-plane/status', undefined))?.status,
    ).toBe(200);
    const unknown = await dispatcher.dispatch('GET', '/api/v1/board', undefined);
    expect(unknown?.contentType).toBe('application/problem+json');
  });

  it('leaves browser routes to the asset host while retaining API 404 problems', async () => {
    const dispatcher = createApiDispatcher(applications());

    expect(await dispatcher.dispatch('GET', '/board', undefined)).toBeUndefined();
    expect((await dispatcher.dispatch('GET', '/api/v1/missing', undefined))?.status).toBe(404);
  });

  it.each(['freeze', 'unfreeze', 'delete', 'retry'] as const)(
    'delegates the work %s command with a stable idempotency key',
    async (name) => {
      const calls: Array<{ name: string; key: string; idempotencyKey: string }> = [];
      const dispatcher = createApiDispatcher(
        applications({
          work: {
            freeze: async (key, command) => {
              calls.push({ name: 'freeze', key, idempotencyKey: command.idempotencyKey });
              return commandResult(command.idempotencyKey);
            },
            unfreeze: async (key, command) => {
              calls.push({ name: 'unfreeze', key, idempotencyKey: command.idempotencyKey });
              return commandResult(command.idempotencyKey);
            },
            delete: async (key, command) => {
              calls.push({ name: 'delete', key, idempotencyKey: command.idempotencyKey });
              return commandResult(command.idempotencyKey);
            },
            retry: async (key, command) => {
              calls.push({ name: 'retry', key, idempotencyKey: command.idempotencyKey });
              return commandResult(command.idempotencyKey);
            },
          },
        }),
      );

      const response = await dispatcher.dispatch(
        'POST',
        `/api/v1/work-items/work%2Fdemo/commands/${name}`,
        { idempotencyKey: 'operator-42' },
      );

      expect(response?.status).toBe(name === 'delete' || name === 'retry' ? 202 : 200);
      expect(calls).toEqual([{ name, key: 'work/demo', idempotencyKey: 'operator-42' }]);
    },
  );

  it('records a control-plane conversation message with a stable idempotency key', async () => {
    const calls: Array<{ key: string; idempotencyKey: string; body: string }> = [];
    const dispatcher = createApiDispatcher(
      applications({
        work: {
          message: async (key, command) => {
            calls.push({ key, ...command });
            return commandResult(command.idempotencyKey);
          },
        },
      }),
    );

    const response = await dispatcher.dispatch(
      'POST',
      '/api/v1/work-items/work%2Fdemo/commands/message',
      { idempotencyKey: 'operator-message-1', body: 'Please continue.' },
    );

    expect(response).toMatchObject({ status: 202 });
    expect(calls).toEqual([
      { key: 'work/demo', idempotencyKey: 'operator-message-1', body: 'Please continue.' },
    ]);
  });
});

describe('API validation and conflict routes', () => {
  it('strictly validates and bounds collection queries with opaque cursors', async () => {
    const dispatcher = createApiDispatcher(
      applications({
        workItems: Array.from({ length: 4 }, (_, index) => ({
          workItemKey: `wk_${index}`,
          workItemId: `work-${index}`,
          objective: `Work ${index}`,
          state: 'open',
          relatedWorkItems: [],
        })),
      }),
    );

    const first = await dispatcher.dispatch('GET', '/api/v1/work-items?limit=2', undefined);
    expect(first?.status).toBe(200);
    expect(first?.body).toMatchObject({
      items: [{ workItemId: 'work-0' }, { workItemId: 'work-1' }],
      page: { hasMore: true, total: 4 },
      meta: { asOf: '2026-07-31T10:00:00.000Z' },
    });
    const cursor = (first?.body as { page: { nextCursor: string } }).page.nextCursor;
    expect(cursor).toMatch(/^c_/);
    const second = await dispatcher.dispatch(
      'GET',
      `/api/v1/work-items?limit=2&cursor=${cursor}`,
      undefined,
    );
    expect(second?.body).toMatchObject({
      items: [{ workItemId: 'work-2' }, { workItemId: 'work-3' }],
      page: { hasMore: false, nextCursor: null },
    });

    for (const query of ['limit=0', 'limit=201', 'limit=two', 'cursor=42', 'unknown=true']) {
      const invalid = await dispatcher.dispatch('GET', `/api/v1/work-items?${query}`, undefined);
      expect(invalid?.status, query).toBe(422);
      expect(invalid?.contentType, query).toBe('application/problem+json');
    }
  });
});

describe('API event pagination', () => {
  it('returns and accepts an opaque continuation cursor at the event stream tail', async () => {
    const positions: Array<number | undefined> = [];
    const dispatcher = createApiDispatcher(
      applications({
        eventsList: async (query) => {
          positions.push(query.cursor?.position);
          const position = (query.cursor?.position ?? 0) + 1;
          return {
            items: [
              {
                id: `event-${position}`,
                type: 'work.created',
                occurredAt: '2026-07-31T10:00:00.000Z',
                position,
              },
            ],
            continuationPosition: position,
            meta: { asOf: instant, position },
          };
        },
      }),
    );

    const first = await dispatcher.dispatch('GET', '/api/v1/events', undefined);
    expect(first?.body).toMatchObject({ page: { hasMore: false } });
    const cursor = (first?.body as { page: { nextCursor: string } }).page.nextCursor;
    expect(cursor).toMatch(/^c_/);
    await dispatcher.dispatch('GET', `/api/v1/events?cursor=${cursor}`, undefined);
    expect(positions).toEqual([undefined, 1]);
  });
});

describe('API command conflicts', () => {
  it('delegates an explicit ambiguous-run resolution with its operator idempotency key', async () => {
    const calls: Array<{ runId: string; idempotencyKey: string; status: string; reason: string }> =
      [];
    const base = applications();
    const dispatcher = createApiDispatcher({
      ...base,
      execution: {
        ...base.execution,
        resolveAmbiguousRun: async (runId, command) => {
          calls.push({
            runId,
            idempotencyKey: command.idempotencyKey,
            status: command.status,
            reason: command.status === 'failed' ? command.reason : '',
          });
          return commandResult(command.idempotencyKey);
        },
      },
    } as ApiApplications);

    const response = await dispatcher.dispatch(
      'POST',
      '/api/v1/runs/run%2Fambiguous/commands/resolve',
      {
        idempotencyKey: 'operator-42',
        status: 'failed',
        reason: 'The external process cannot be verified.',
      },
    );

    expect(response?.status).toBe(202);
    expect(calls).toEqual([
      {
        runId: 'run/ambiguous',
        idempotencyKey: 'operator-42',
        status: 'failed',
        reason: 'The external process cannot be verified.',
      },
    ]);
  });

  it('delegates a successful ambiguous-run resolution with its outcome', async () => {
    const calls: unknown[] = [];
    const base = applications();
    const dispatcher = createApiDispatcher({
      ...base,
      execution: {
        ...base.execution,
        resolveAmbiguousRun: async (_runId, command) => {
          calls.push(command);
          return commandResult(command.idempotencyKey);
        },
      },
    });

    const response = await dispatcher.dispatch(
      'POST',
      '/api/v1/runs/run-ambiguous/commands/resolve',
      { idempotencyKey: 'operator-43', status: 'succeeded', outcome: { kind: 'done' } },
    );

    expect(response?.status).toBe(202);
    expect(calls).toEqual([
      { idempotencyKey: 'operator-43', status: 'succeeded', outcome: { kind: 'done' } },
    ]);
  });

  it.each([
    {},
    { idempotencyKey: 'operator-42' },
    { idempotencyKey: 'operator-42', status: 'succeeded' },
    { idempotencyKey: 'operator-42', status: 'failed', reason: '' },
    { idempotencyKey: 'operator-42', status: 'failed', reason: 'reason', extra: true },
  ])('rejects an invalid ambiguous-run resolution request %#', async (body) => {
    const response = await createApiDispatcher(applications()).dispatch(
      'POST',
      '/api/v1/runs/run-ambiguous/commands/resolve',
      body,
    );

    expect(response?.status).toBe(422);
    expect(response?.body).toMatchObject({ code: 'invalid-request' });
  });

  it('dispatches explicit runner pause and unpause commands', async () => {
    const calls: string[] = [];
    const base = applications();
    const dispatcher = createApiDispatcher({
      ...base,
      execution: {
        ...base.execution,
        pauseRunner: async (runnerId, command) => {
          calls.push(`pause:${runnerId}:${command.idempotencyKey}`);
          return commandResult(command.idempotencyKey);
        },
        unpauseRunner: async (runnerId, command) => {
          calls.push(`unpause:${runnerId}:${command.idempotencyKey}`);
          return commandResult(command.idempotencyKey);
        },
      },
    } as ApiApplications);

    for (const name of ['pause', 'unpause'] as const)
      expect(
        (
          await dispatcher.dispatch('POST', `/api/v1/runners/sonnet/commands/${name}`, {
            idempotencyKey: 'operator-42',
          })
        )?.status,
      ).toBe(202);
    expect(calls).toEqual(['pause:sonnet:operator-42', 'unpause:sonnet:operator-42']);
  });

  it('keeps every required unavailable command route explicit and conflicting', async () => {
    const dispatcher = createApiDispatcher(applications());
    for (const path of [
      '/api/v1/control-plane/commands/pause-dispatch',
      '/api/v1/control-plane/commands/resume-dispatch',
      '/api/v1/work-items/wk_demo/commands/freeze',
      '/api/v1/work-items/wk_demo/commands/unfreeze',
      '/api/v1/work-items/wk_demo/commands/delete',
      '/api/v1/work-items/wk_demo/commands/retry',
      '/api/v1/work-items/wk_demo/commands/extend',
      '/api/v1/runners/runner-1/commands/unpause',
    ]) {
      const response = await dispatcher.dispatch('POST', path, { idempotencyKey: 'operator-42' });
      expect(response?.status, path).toBe(409);
      expect(response?.body, path).toMatchObject({ code: 'command-unavailable' });
    }
  });

  it('rejects the removed control-plane tick route', async () => {
    const response = await createApiDispatcher(applications()).dispatch(
      'POST',
      '/api/v1/control-plane/commands/tick',
      { idempotencyKey: 'operator-42' },
    );
    expect(response?.status).toBe(404);
  });

  it('rejects the removed generic control-plane pause and resume routes', async () => {
    const dispatcher = createApiDispatcher(applications());
    for (const name of ['pause', 'resume']) {
      const response = await dispatcher.dispatch('POST', `/api/v1/control-plane/commands/${name}`, {
        idempotencyKey: 'operator-42',
      });
      expect(response?.status).toBe(404);
    }
  });

  it('clears a failed maintenance lease only when the caller supplies its observed attempt', async () => {
    const calls: string[] = [];
    const dispatcher = createApiDispatcher({
      ...applications(),
      controlPlane: {
        status: async () =>
          resource({
            dispatchPaused: false,
            updatedAt: instant,
            maintenanceLease: { attemptId: 'attempt-1', phase: 'failed', startedAt: instant },
          }),
        clearMaintenance: async ({ attemptId, idempotencyKey }) => {
          calls.push(`${attemptId}:${idempotencyKey}`);
          return commandResult(idempotencyKey);
        },
      },
    });

    const response = await dispatcher.dispatch(
      'POST',
      '/api/v1/control-plane/commands/clear-maintenance',
      { idempotencyKey: 'operator-42', attemptId: 'attempt-1' },
    );

    expect(response?.status).toBe(202);
    expect(calls).toEqual(['attempt-1:operator-42']);
  });

  it('returns the retry application conflict as a 409 problem', async () => {
    const dispatcher = createApiDispatcher(
      applications({
        work: {
          retry: async () => ({
            conflict: true,
            code: 'retry-ineligible',
            detail: 'Workflow is not retry eligible',
          }),
        },
      }),
    );

    const response = await dispatcher.dispatch(
      'POST',
      '/api/v1/work-items/wk_demo/commands/retry',
      { idempotencyKey: 'operator-42' },
    );

    expect(response?.status).toBe(409);
    expect(response?.body).toMatchObject({
      code: 'retry-ineligible',
      detail: 'Workflow is not retry eligible',
    });
  });

  it('returns the extend application conflict as a 409 problem', async () => {
    const dispatcher = createApiDispatcher(
      applications({
        work: {
          extend: async () => ({
            conflict: true,
            code: 'extend-ineligible',
            detail: 'Workflow is not blocked on a gate budget exhaustion',
          }),
        },
      }),
    );

    const response = await dispatcher.dispatch(
      'POST',
      '/api/v1/work-items/wk_demo/commands/extend',
      { idempotencyKey: 'operator-42' },
    );

    expect(response?.status).toBe(409);
    expect(response?.body).toMatchObject({
      code: 'extend-ineligible',
      detail: 'Workflow is not blocked on a gate budget exhaustion',
    });
  });
});

function applications(
  overrides: {
    readonly work?: Partial<{
      transcript(
        key: string,
        groupId: string,
      ): Promise<ApiResourceResult<WorkItemTranscriptResponse>>;
      freeze(
        key: string,
        command: { readonly idempotencyKey: string },
      ): Promise<AcceptedCommandResponse>;
      unfreeze(
        key: string,
        command: { readonly idempotencyKey: string },
      ): Promise<AcceptedCommandResponse>;
      delete(
        key: string,
        command: { readonly idempotencyKey: string },
      ): Promise<AcceptedCommandResponse>;
      retry(key: string, command: { readonly idempotencyKey: string }): Promise<ApiCommandResult>;
      extend(key: string, command: { readonly idempotencyKey: string }): Promise<ApiCommandResult>;
      message(
        key: string,
        command: {
          readonly idempotencyKey: string;
          readonly body: string;
          readonly continuation?: boolean;
        },
      ): Promise<ApiCommandResult>;
    }>;
    readonly execution?: Partial<{
      transcript(runId: string): Promise<ApiResourceResult<RunTranscriptResponse>>;
    }>;
    readonly workItems?: readonly WorkItemResponse[];
    readonly eventsList?: (
      query: CollectionQuery,
    ) => Promise<ApiCollectionPage<AuditEventResponse>>;
    readonly webhooks?: () => Promise<ApiResourceResult<WebhookSetupResponse>>;
  } = {},
) {
  return {
    now: () => '2026-07-31T10:00:00.000Z',
    controlPlane: {
      status: async () =>
        resource({ dispatchPaused: false, updatedAt: '2026-07-31T10:00:00.000Z' }),
    },
    work: {
      list: async (query: CollectionQuery) => workItemsPage(overrides.workItems ?? [], query),
      detail: async () => undefined,
      ...overrides.work,
    },
    resources: { list: async () => page([]) },
    orchestration: { list: async () => page([]) },
    workflowDiagrams: { get: async () => resource({ diagrams: [] }) },
    execution: { list: async () => page([]), ...overrides.execution },
    events: { list: overrides.eventsList ?? (async () => page([])) },
    observability: {
      metrics: async () =>
        resource({
          collectedAt: '2026-07-31T10:00:00.000Z',
          window: { days: 7, from: '2026-07-25', to: '2026-07-31' },
          values: {},
        }),
    },
    system: {
      health: async () =>
        resource({
          status: 'ok' as const,
          version: '0.1.0-test',
          checkedAt: '2026-07-31T10:00:00.000Z',
        }),
      configuration: async () => resource({ configuration: {} }),
      commands: async () => resource({ adapters: [] }),
      ...(overrides.webhooks === undefined ? {} : { webhooks: overrides.webhooks }),
    },
  };
}

const instant = '2026-07-31T10:00:00.000Z';

function resource<T>(data: T) {
  return { data, meta: { asOf: instant } };
}

function page<T>(items: readonly T[]): ApiCollectionPage<T> {
  return { items, total: items.length, meta: { asOf: instant } };
}

function workItemsPage(
  items: readonly WorkItemResponse[],
  query: CollectionQuery,
): ApiCollectionPage<WorkItemResponse> {
  const offset = query.cursor?.position ?? 0;
  const visible = items.slice(offset, offset + query.limit);
  return {
    ...page(visible),
    total: items.length,
    ...(offset + visible.length < items.length ? { nextPosition: offset + visible.length } : {}),
  };
}

function commandResult(idempotencyKey: string): AcceptedCommandResponse {
  return {
    commandId: `command:${idempotencyKey}`,
    idempotencyKey,
    acceptedAt: '2026-07-31T10:00:00.000Z',
    status: 'accepted',
  };
}

it('preserves the explicit continuation intent in the typed message request', async () => {
  const calls: unknown[] = [];
  const dispatcher = createApiDispatcher(
    applications({
      work: {
        message: async (_key, command) => {
          calls.push(command);
          return commandResult('continue-1');
        },
      },
    }),
  );
  const response = await dispatcher.dispatch(
    'POST',
    '/api/v1/work-items/wk_demo/commands/message',
    { idempotencyKey: 'continue-1', body: '/changes Required instructions.', continuation: true },
  );
  expect(response).toMatchObject({ status: 202 });
  expect(calls).toEqual([
    { idempotencyKey: 'continue-1', body: '/changes Required instructions.', continuation: true },
  ]);
});

it('rejects a malformed continuation intent at the HTTP boundary', async () => {
  const response = await createApiDispatcher(applications()).dispatch(
    'POST',
    '/api/v1/work-items/wk_demo/commands/message',
    { idempotencyKey: 'continue-1', body: '/changes Instructions.', continuation: 'true' },
  );
  expect(response).toMatchObject({ status: 422 });
});
