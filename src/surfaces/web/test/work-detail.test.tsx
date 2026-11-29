import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WakeApiClient } from '../src/api/client.js';
import { ApiClientContext } from '../src/api/context.js';
import { queryKeys } from '../src/api/query-keys.js';
import { App } from '../src/app/app.js';
import { WorkDetail } from '../src/features/work/work.js';

const asOf = '2026-07-31T10:00:00.000Z';

function detailClient(
  primary: Record<string, unknown> | null = null,
  commandResponse: Response | undefined = undefined,
  requests: Array<{ readonly url: string; readonly init: RequestInit | undefined }> = [],
  transcripts: {
    readonly groups: readonly Record<string, unknown>[];
    readonly entries: readonly Record<string, unknown>[];
    readonly available?: boolean;
    readonly byGroup?: Readonly<
      Record<
        string,
        { readonly entries: readonly Record<string, unknown>[]; readonly available?: boolean }
      >
    >;
    readonly waitFor?: Promise<void>;
    readonly error?: boolean;
  } = { groups: [], entries: [] },
  lastRunOutcome: string | undefined = 'DONE',
  canCreateConversationEntries = false,
  conversationEntries: readonly Record<string, unknown>[] = [],
  artifacts: readonly Record<string, unknown>[] = [],
  canContinue = false,
  delegation?: import('../../api/contracts/work.js').WorkDetailResponse['delegation'],
) {
  const work = {
    workItemKey: 'wk_a',
    workItemId: 'work-a',
    objective: 'Alpha',
    state: 'open',
    ...(lastRunOutcome === undefined ? {} : { lastRunOutcome }),
    relatedWorkItems: [],
  };
  return new WakeApiClient(async (input, init) => {
    const url = String(input);
    requests.push({ url, init });
    if (
      url.endsWith('/commands/retry') ||
      url.endsWith('/commands/extend') ||
      url.endsWith('/commands/resolve') ||
      url.endsWith('/commands/message')
    )
      return (
        commandResponse ??
        new Response(
          JSON.stringify({
            data: {
              commandId: 'command-1',
              idempotencyKey: 'key-1',
              acceptedAt: asOf,
              status: 'accepted',
            },
            meta: { asOf },
          }),
          { status: 202, headers: { 'content-type': 'application/json' } },
        )
      );
    if (url.includes('/work-items/wk_a/transcripts/')) {
      const response = await transcriptResponse(url, transcripts);
      if (response instanceof Response) return response;
      return new Response(JSON.stringify(response), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const body = url.includes('/events')
      ? {
          items: [
            {
              id: 'event-1',
              type: 'work.created',
              occurredAt: asOf,
              position: 1,
              payload: { workItemId: 'work-a' },
            },
          ],
          page: { nextCursor: null, hasMore: false },
          meta: { asOf },
        }
      : url.includes('/workflow-diagrams')
        ? {
            data: {
              diagrams: [
                {
                  id: 'delivery',
                  label: 'Delivery',
                  direction: 'left-to-right',
                  stages: [{ id: 'implement', label: 'Implement', children: [] }],
                  transitions: [],
                },
              ],
            },
            meta: { asOf },
          }
        : url.includes('/work-items/wk_a')
          ? {
              data: {
                work,
                ...(delegation === undefined ? {} : { delegation }),
                resources: [
                  {
                    resourceId: 'resource-1',
                    adapter: 'unknown-adapter',
                    kind: 'unheard-of-kind',
                    locatorLabel: 'unheard-of-kind resource-1',
                    capabilities: ['inspect', 'annotate'],
                    revision: 'rev-9',
                  },
                ],
                orchestration: {
                  primary: primary === null ? null : { workItemKey: 'wk_a', ...primary },
                  children: [],
                  diagram: { href: '/api/v1/workflow-diagrams?workItemKey=wk_a' },
                },
                execution: {
                  transcriptGroups: transcripts.groups,
                  runs: [
                    {
                      runId: 'run-1',
                      activationId: 'activation-1',
                      activity: 'agent',
                      workflowInstanceId: 'workflow-1',
                      orchestrationGroupId: 'group-1',
                      attempt: 1,
                      status:
                        primary?.blockReason ===
                        'execution-recovery-ambiguous: runner inspection unavailable'
                          ? 'ambiguous'
                          : 'succeeded',
                      active: false,
                      startedAt: asOf,
                      finishedAt: asOf,
                      sentinel:
                        primary?.blockReason ===
                        'execution-recovery-ambiguous: runner inspection unavailable'
                          ? 'AMBIGUOUS'
                          : 'DONE',
                      workflowName: 'delivery',
                      stage: 'implement',
                      runnerName: 'Codex',
                      totalTokens: 0,
                      totalCostUsd: 0,
                    },
                  ],
                },
                activities: {
                  pullRequest: {
                    resourceId: 'resource-1',
                    state: 'open',
                    headRevision: 'abc123',
                    baseRevision: 'def456',
                    checks: 'passing',
                  },
                },
                artifacts,
                conversation: {
                  entries: conversationEntries,
                  canCreateEntries: canCreateConversationEntries,
                  canContinue,
                },
              },
              meta: { asOf },
            }
          : url.includes('/work-items')
            ? { items: [work], page: { nextCursor: null, hasMore: false }, meta: { asOf } }
            : { data: { dispatchPaused: false, updatedAt: asOf }, meta: { asOf } };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
}

async function transcriptResponse(
  url: string,
  transcripts: {
    readonly entries: readonly Record<string, unknown>[];
    readonly available?: boolean;
    readonly byGroup?: Readonly<
      Record<
        string,
        { readonly entries: readonly Record<string, unknown>[]; readonly available?: boolean }
      >
    >;
    readonly waitFor?: Promise<void>;
    readonly error?: boolean;
  },
) {
  await transcripts.waitFor;
  if (transcripts.error)
    return new Response(
      JSON.stringify({ type: 'about:blank', title: 'Transcript read failed', status: 500 }),
      {
        status: 500,
        headers: { 'content-type': 'application/problem+json' },
      },
    );
  const groupId = decodeURIComponent(url.split('/').at(-1) ?? '');
  const group = transcripts.byGroup?.[groupId];
  return {
    data: {
      groupId,
      available: group?.available ?? transcripts.available ?? true,
      entries: group?.entries ?? transcripts.entries,
    },
    meta: { asOf },
  };
}

describe('work detail', () => {
  afterEach(cleanup);

  it('places the workflow above the activity timeline', async () => {
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient({
            workflowInstanceId: 'workflow-1',
            workflowName: 'delivery',
            orchestrationGroupId: 'group-1',
            status: 'active',
            currentStage: 'implement',
          })}
        />
      </MemoryRouter>,
    );

    const diagram = await screen.findByLabelText('Workflow Delivery');
    const runs = screen.getByRole('heading', { name: 'Activity timeline' });
    expect(diagram.compareDocumentPosition(runs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('presents labelled sections rather than a raw structure dump', async () => {
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App client={detailClient()} />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Alpha' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Resources' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Activity timeline' })).toBeTruthy();
  });

  it('lists artifacts other work made available to this one, apart from its own', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient(
            null,
            undefined,
            [],
            undefined,
            undefined,
            false,
            [],
            [
              {
                revisionId: 'own-1',
                producer: 'workflow-1/implement',
                path: 'notes.md',
                occurredAt: asOf,
                href: '/api/v1/work-items/wk_a/artifacts/own-1',
              },
              {
                revisionId: 'brief-1',
                producer: 'workflow-parent/plan',
                path: 'task-1.md',
                occurredAt: asOf,
                href: '/api/v1/work-items/wk_parent/artifacts/brief-1',
                source: { workItemKey: 'wk_parent', relation: 'granted' },
              },
            ],
          )}
        />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('tab', { name: 'Artifacts' }));

    expect(screen.getByText('Published artifacts')).toBeTruthy();
    expect(screen.getByText('Available from related work')).toBeTruthy();
    // The inherited artifact links to the work item that published it and says how it got here.
    const source = screen.getByRole('link', { name: 'workflow-parent/plan' });
    expect(source.getAttribute('href')).toBe('/work/wk_parent');
    expect(screen.getByText(/\(Granted\)/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'task-1.md' }).getAttribute('href')).toBe(
      '/api/v1/work-items/wk_parent/artifacts/brief-1',
    );
    expect(screen.getByRole('link', { name: 'notes.md' }).getAttribute('href')).toBe(
      '/api/v1/work-items/wk_a/artifacts/own-1',
    );
  });

  it('shows published artifact metadata and its API download link', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient(
            null,
            undefined,
            [],
            undefined,
            undefined,
            false,
            [],
            [
              {
                revisionId: 'revision-1',
                producer: 'workflow-1/refine',
                path: 'plan.MD',
                occurredAt: asOf,
                mediaType: 'text/markdown',
                byteLength: 6,
                href: '/api/v1/work-items/wk_a/artifacts/revision-1',
              },
              {
                revisionId: 'revision-2',
                producer: 'workflow-1/refine',
                path: 'data.json',
                occurredAt: asOf,
                href: '/api/v1/work-items/wk_a/artifacts/revision-2',
              },
            ],
          )}
        />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('tab', { name: 'Artifacts' }));
    const link = screen.getByRole('link', { name: 'plan.MD' });
    expect(link.getAttribute('href')).toBe('/api/v1/work-items/wk_a/artifacts/revision-1');
    expect(screen.getAllByText('workflow-1/refine')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'View data.json' })).toBeNull();
    expect(screen.getByRole('link', { name: 'data.json' }).getAttribute('href')).toBe(
      '/api/v1/work-items/wk_a/artifacts/revision-2',
    );
    expect(screen.getByText('text/markdown')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'View plan.MD' }));
    await user.click(screen.getByRole('button', { name: 'Back to artifacts' }));
    expect(screen.getByRole('link', { name: 'plan.MD' })).toBeTruthy();
  });

  it('shows an empty state when the work item has no published artifacts', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App client={detailClient()} />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('tab', { name: 'Artifacts' }));
    expect(screen.getByText('No published artifacts')).toBeTruthy();
  });

  it('places overview navigation before sidebar actions and hides resource revisions', async () => {
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App client={detailClient()} />
      </MemoryRouter>,
    );
    const title = await screen.findByRole('heading', { name: 'Alpha' });
    const tablist = screen.getByRole('tablist', { name: 'Work detail sections' });
    expect(tablist.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tablist.textContent).toContain('Overview');

    const details = screen.getByText('Work identity').closest('dl');
    expect(details?.textContent).toMatch(/Work identity.*State.*Workflow.*Stage.*Last run/);

    const resources = screen.getByRole('list', { name: 'Resources' });
    expect(resources.textContent).not.toContain('rev-9');
  });

  it('shows a distinct clarification pill from work.lastRunOutcome', async () => {
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient(
            null,
            undefined,
            [],
            { groups: [], entries: [] },
            'NEEDS_CLARIFICATION',
          )}
        />
      </MemoryRouter>,
    );

    const outcome = await screen.findByText('needs clarification');
    expect(outcome.className).toContain('info');
  });

  it('uses accessible tab and tabpanel semantics for detail sections', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App client={detailClient()} />
      </MemoryRouter>,
    );
    const tablist = await screen.findByRole('tablist', { name: 'Work detail sections' });
    const overview = screen.getByRole('tab', { name: 'Overview' });
    expect(overview.getAttribute('aria-selected')).toBe('true');
    expect(overview.getAttribute('aria-controls')).toBe(
      screen.getByRole('tabpanel', { name: 'Overview' }).id,
    );
    expect(tablist.contains(overview)).toBe(true);

    await user.click(screen.getByRole('tab', { name: 'Events' }));
    expect(screen.getByRole('tab', { name: 'Events' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Events' }).getAttribute('aria-controls')).toBe(
      screen.getByRole('tabpanel', { name: 'Events' }).id,
    );
  });

  it('omits work details from transcripts and restores them on overview', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App client={detailClient()} />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('tab', { name: 'Transcripts' }));
    expect(screen.queryByText('Work identity')).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(screen.getByText('Work identity')).toBeTruthy();
  });

  it('does not offer a message composer when control-plane messages are disabled', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App client={detailClient()} />
      </MemoryRouter>,
    );

    await user.click(await screen.findByRole('tab', { name: 'Conversation' }));
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
  });

  it('opens conversation at the latest message and preserves history position during refresh', async () => {
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1200);
    const visible = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
    const user = userEvent.setup();
    const older = {
      entryId: 'older',
      body: 'Earlier message',
      occurredAt: asOf,
      origin: 'external',
      actorId: 'operator',
      deleted: false,
      representations: [],
    };
    const newer = {
      ...older,
      entryId: 'newer',
      body: 'Latest message',
      occurredAt: '2026-07-31T10:01:00.000Z',
    };
    const client = detailClient(null, undefined, [], undefined, 'DONE', true, [newer, older]);
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      render(
        <QueryClientProvider client={cache}>
          <ApiClientContext.Provider value={client}>
            <MemoryRouter initialEntries={['/work/wk_a']}>
              <Routes>
                <Route path="/work/:workItemKey" element={<WorkDetail />} />
              </Routes>
            </MemoryRouter>
          </ApiClientContext.Provider>
        </QueryClientProvider>,
      );
      await user.click(await screen.findByRole('tab', { name: 'Conversation' }));
      const history = screen.getByRole('region', { name: 'Message history' });
      expect(history.scrollTop).toBe(1200);
      const entries = screen.getByRole('list', { name: 'Conversation' }).children;
      expect(entries[0]?.textContent).toContain('Earlier message');
      expect(entries[1]?.textContent).toContain('Latest message');
      history.scrollTop = 100;
      fireEvent.scroll(history);
      const response = await client.work.detail('wk_a');
      act(() =>
        cache.setQueryData(queryKeys.work.detail('wk_a'), {
          ...response,
          data: {
            ...response.data,
            conversation: {
              ...response.data.conversation,
              entries: [
                ...response.data.conversation.entries,
                {
                  ...newer,
                  entryId: 'incoming',
                  body: 'Incoming message',
                  occurredAt: '2026-07-31T10:02:00.000Z',
                },
              ],
            },
          },
        }),
      );
      await screen.findByText('Incoming message');
      expect(history.scrollTop).toBe(100);
      await user.click(screen.getByRole('button', { name: 'Jump to latest' }));
      expect(history.scrollTop).toBe(1200);
      expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
    } finally {
      height.mockRestore();
      visible.mockRestore();
      cache.clear();
    }
  });

  it('formats conversation messages with canonical provenance and deleted-state handling', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient(null, undefined, [], undefined, 'DONE', false, [
            {
              entryId: 'entry-external',
              body: 'External feedback',
              occurredAt: asOf,
              origin: 'external',
              actorId: 'octocat',
              sourceAdapter: 'github',
              sourceResourceId: 'resource-1',
              sourceThreadId: 'thread-1',
              deleted: false,
              representations: [],
            },
            {
              entryId: 'entry-agent',
              body: 'Agent response',
              occurredAt: '2026-07-31T10:01:00.000Z',
              origin: 'agent',
              actorId: 'agent-runner',
              runId: 'run-1',
              stage: 'implement',
              deleted: false,
              representations: [{ resourceId: 'resource-1', externalId: 'comment-42' }],
            },
            {
              entryId: 'entry-deleted',
              body: '',
              occurredAt: '2026-07-31T10:02:00.000Z',
              origin: 'external',
              actorId: 'octocat',
              deleted: true,
              representations: [],
            },
          ])}
        />
      </MemoryRouter>,
    );

    await user.click(await screen.findByRole('tab', { name: 'Conversation' }));
    expect(screen.getByRole('list', { name: 'Conversation' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Conversation' })).toBeNull();
    expect(screen.getByText('External feedback')).toBeTruthy();
    expect(screen.getByText('Agent response')).toBeTruthy();
    expect(
      screen.getByLabelText('octocat GitHub avatar').querySelector('img')?.getAttribute('src'),
    ).toBe('https://github.com/octocat.png?size=64');
    expect(screen.getByLabelText('agent-runner').textContent).toBe('AG');
    expect(screen.getAllByText('octocat')).toHaveLength(2);
    expect(screen.getByText('via github')).toBeTruthy();
    expect(screen.getByText('via external')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'run run-1' }).getAttribute('href')).toBe(
      '/runs/run-1',
    );
    expect(screen.getByText('Published to unheard-of-kind resource-1')).toBeTruthy();
    expect(screen.getByText('Message deleted')).toBeTruthy();
  });

  it('renders Markdown for all conversation origins and suppresses raw HTML', async () => {
    const user = userEvent.setup();
    const entries = ['external', 'agent', 'control-plane'].map((origin) => ({
      entryId: origin,
      body:
        '# ' +
        origin +
        ' heading\n\n**Bold** and *emphasis*\n\n[a link](https://example.com)\n\n- First item\n- Second item\n\n`inline code`\n\n```ts\nconst answer = 42;\n```\n\nPlain text remains readable.\n\n<img src="x" onerror="alert(1)">\n\n<script>alert(1)</script>',
      occurredAt: asOf,
      origin,
      actorId: origin,
      deleted: false,
      representations: [],
    }));
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient(null, undefined, [], undefined, 'DONE', false, [
            ...entries,
            { ...entries[0], entryId: 'deleted', body: '# Hidden deleted body', deleted: true },
          ])}
        />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('tab', { name: 'Conversation' }));
    const timeline = screen.getByRole('list', { name: 'Conversation' });
    for (const origin of ['external', 'agent', 'control-plane']) {
      const heading = within(timeline).getByRole('heading', {
        name: origin + ' heading',
        level: 1,
      });
      const article = heading.closest('article')!;
      expect(within(article).getByText('Bold').tagName).toBe('STRONG');
      expect(within(article).getByText('emphasis').tagName).toBe('EM');
      expect(within(article).getByRole('link', { name: 'a link' }).getAttribute('href')).toBe(
        'https://example.com',
      );
      expect(within(article).getAllByRole('listitem')).toHaveLength(2);
      expect(within(article).getByText('inline code').tagName).toBe('CODE');
      expect(within(article).getByText('const answer = 42;').parentElement?.tagName).toBe('PRE');
      expect(within(article).getByText('Plain text remains readable.')).toBeTruthy();
      expect(article.querySelector('img, script')).toBeNull();
      expect(article.textContent).not.toContain('alert(1)');
    }
    expect(within(timeline).getByText('Message deleted')).toBeTruthy();
    expect(within(timeline).queryByText('Hidden deleted body')).toBeNull();
  });

  it('merges runs and events into a compact, non-expandable activity timeline', async () => {
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App client={detailClient()} />
      </MemoryRouter>,
    );

    const timeline = await screen.findByRole('list', { name: 'Activity timeline' });
    expect(timeline.textContent).toContain('agent');
    expect(timeline.textContent).toContain('work.created');
    expect(timeline.textContent).toContain('Run');
    expect(timeline.textContent).toContain('Event');
    expect(timeline.textContent).toContain('Stage: implement');
    expect(timeline.textContent).toContain('Runner: Codex');
    expect(timeline.textContent).toContain('DONE');
    expect(within(timeline).queryByRole('button')).toBeNull();
    expect(within(timeline).getByRole('link', { name: 'agent' }).getAttribute('href')).toBe(
      '/runs/run-1',
    );
  });

  it('inserts newlines in Conversation and sends only by button activation', async () => {
    const user = userEvent.setup();
    const requests: Array<{ readonly url: string; readonly init: RequestInit | undefined }> = [];
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App client={detailClient(null, undefined, requests, undefined, 'DONE', true)} />
      </MemoryRouter>,
    );

    await user.click(await screen.findByRole('tab', { name: 'Conversation' }));
    expect(screen.queryByText('Message')).toBeNull();
    expect(screen.getByRole('tabpanel', { name: 'Conversation' })).toBeTruthy();
    const input = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
    const send = screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    await user.type(input, '   ');
    expect(send.disabled).toBe(true);
    await user.type(input, 'Please continue.');
    await user.keyboard('{Enter}');
    expect(input.value).toBe('   Please continue.\n');
    await user.keyboard('{Shift>}{Enter}{/Shift}');
    expect(input.value).toBe('   Please continue.\n\n');
    expect(requests.filter(({ url }) => url.endsWith('/commands/message'))).toHaveLength(0);
    await user.type(input, 'With more context.   ');
    await user.click(send);

    await waitFor(() =>
      expect(requests.filter(({ url }) => url.endsWith('/commands/message'))).toHaveLength(1),
    );
    expect(await screen.findByText('Queued for Wake')).toBeTruthy();
    const message = requests.find(({ url }) => url.endsWith('/commands/message'));
    expect(message?.init?.method).toBe('POST');
    expect(JSON.parse(String(message?.init?.body))).toMatchObject({
      body: 'Please continue.\n\nWith more context.',
    });
    expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toBe(
      '',
    );
  });

  it('uses APG keyboard navigation to move and activate work detail tabs', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App client={detailClient()} />
      </MemoryRouter>,
    );
    const overview = await screen.findByRole('tab', { name: 'Overview' });
    const runs = screen.getByRole('tab', { name: 'Runs' });
    const conversation = screen.getByRole('tab', { name: 'Conversation' });
    const events = screen.getByRole('tab', { name: 'Events' });
    expect(events).toBeTruthy();

    overview.focus();
    await user.keyboard('{ArrowRight}');
    await waitFor(() => expect(document.activeElement).toBe(runs));
    expect(runs.getAttribute('aria-selected')).toBe('true');

    await user.keyboard('{End}');
    await waitFor(() => expect(document.activeElement).toBe(conversation));
    expect(conversation.getAttribute('aria-selected')).toBe('true');

    await user.keyboard('{ArrowRight}');
    await waitFor(() => expect(document.activeElement).toBe(overview));
    expect(overview.getAttribute('aria-selected')).toBe('true');

    await user.keyboard('{Home}');
    await waitFor(() => expect(document.activeElement).toBe(overview));
    await user.keyboard('{ArrowLeft}');
    await waitFor(() => expect(document.activeElement).toBe(conversation));
  });

  it('places work actions below the detail panel in the overview sidebar', async () => {
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App client={detailClient()} />
      </MemoryRouter>,
    );
    const details = await screen.findByText('Work identity');
    const freeze = screen.getByRole('button', { name: 'Freeze' });
    expect(details.compareDocumentPosition(freeze) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  it('hides Retry without an eligible primary workflow', async () => {
    const { unmount } = render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App client={detailClient()} />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Alpha' });
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    unmount();

    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient({
            workflowInstanceId: 'workflow-1',
            workflowName: 'delivery',
            orchestrationGroupId: 'group-1',
            status: 'blocked',
            currentStage: 'implement',
            retryEligible: false,
          })}
        />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Alpha' });
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('posts Retry and refreshes the work detail when the primary workflow is eligible', async () => {
    const user = userEvent.setup();
    const requests: Array<{ readonly url: string; readonly init: RequestInit | undefined }> = [];
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient(
            {
              workflowInstanceId: 'workflow-1',
              workflowName: 'delivery',
              orchestrationGroupId: 'group-1',
              status: 'blocked',
              currentStage: 'implement',
              retryEligible: true,
            },
            undefined,
            requests,
          )}
        />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(requests.filter(({ url }) => url.endsWith('/commands/retry'))).toHaveLength(1),
    );
    expect(requests.filter(({ url }) => url.includes('/work-items/wk_a'))).toHaveLength(3);
    expect(requests.find(({ url }) => url.endsWith('/commands/retry'))?.init?.method).toBe('POST');
  });

  it('posts Extend when the primary workflow has an exhausted gate budget', async () => {
    const user = userEvent.setup();
    const requests: Array<{ readonly url: string; readonly init: RequestInit | undefined }> = [];
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient(
            {
              workflowInstanceId: 'workflow-1',
              workflowName: 'delivery',
              orchestrationGroupId: 'group-1',
              status: 'blocked',
              currentStage: 'implement',
              extendEligible: true,
            },
            undefined,
            requests,
          )}
        />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('button', { name: 'Extend' }));
    await waitFor(() =>
      expect(requests.filter(({ url }) => url.endsWith('/commands/extend'))).toHaveLength(1),
    );
    expect(requests.find(({ url }) => url.endsWith('/commands/extend'))?.init?.method).toBe('POST');
  });

  it('shows a Retry command failure', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient(
            {
              workflowInstanceId: 'workflow-1',
              workflowName: 'delivery',
              orchestrationGroupId: 'group-1',
              status: 'blocked',
              currentStage: 'implement',
              retryEligible: true,
            },
            new Response(
              JSON.stringify({ type: 'about:blank', title: 'Retry rejected', status: 409 }),
              {
                status: 409,
                headers: { 'content-type': 'application/problem+json' },
              },
            ),
          )}
        />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Retry rejected')).toBeTruthy();
  });

  it('shows ambiguous-run facts and resolves the run before retrying', async () => {
    const user = userEvent.setup();
    const requests: Array<{ readonly url: string; readonly init: RequestInit | undefined }> = [];
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient(
            {
              workflowInstanceId: 'workflow-1',
              workflowName: 'delivery',
              orchestrationGroupId: 'group-1',
              status: 'blocked',
              currentStage: 'implement',
              blockReason: 'execution-recovery-ambiguous: runner inspection unavailable',
            },
            undefined,
            requests,
          )}
        />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Resolve ambiguous run' })).toBeTruthy();
    expect(screen.getByText('Recorded for this work item')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Resolve and retry' }));
    await waitFor(() =>
      expect(requests.filter(({ url }) => url.endsWith('/commands/resolve'))).toHaveLength(1),
    );
    expect(requests.filter(({ url }) => url.endsWith('/commands/retry'))).toHaveLength(1);
    const resolve = requests.find(({ url }) => url.endsWith('/commands/resolve'));
    expect(resolve?.init?.method).toBe('POST');
    expect(JSON.parse(String(resolve?.init?.body))).toMatchObject({ status: 'failed' });
  });

  it('sends the operator-confirmed outcome when resolving an ambiguous run as succeeded', async () => {
    const user = userEvent.setup();
    const requests: Array<{ readonly url: string; readonly init: RequestInit | undefined }> = [];
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient(
            {
              workflowInstanceId: 'workflow-1',
              workflowName: 'delivery',
              orchestrationGroupId: 'group-1',
              status: 'blocked',
              currentStage: 'implement',
              blockReason: 'execution-recovery-ambiguous: runner inspection unavailable',
            },
            undefined,
            requests,
          )}
        />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('radio', { name: 'Succeeded' }));
    await user.click(screen.getByRole('button', { name: 'Resolve run' }));

    await waitFor(() =>
      expect(requests.filter(({ url }) => url.endsWith('/commands/resolve'))).toHaveLength(1),
    );
    expect(requests.filter(({ url }) => url.endsWith('/commands/retry'))).toHaveLength(0);
    const resolve = requests.find(({ url }) => url.endsWith('/commands/resolve'));
    expect(JSON.parse(String(resolve?.init?.body))).toMatchObject({
      status: 'succeeded',
      outcome: { kind: 'done', data: { status: 'DONE' } },
    });
  });

  it.each(['null', '[]', '{}', '{"kind":"unsupported"}'])(
    'does not submit an invalid succeeded outcome: %s',
    async (outcome) => {
      const user = userEvent.setup();
      const requests: Array<{ readonly url: string; readonly init: RequestInit | undefined }> = [];
      render(
        <MemoryRouter initialEntries={['/work/wk_a']}>
          <App
            client={detailClient(
              {
                workflowInstanceId: 'workflow-1',
                workflowName: 'delivery',
                orchestrationGroupId: 'group-1',
                status: 'blocked',
                currentStage: 'implement',
                blockReason: 'execution-recovery-ambiguous: runner inspection unavailable',
              },
              undefined,
              requests,
            )}
          />
        </MemoryRouter>,
      );
      await user.click(await screen.findByRole('radio', { name: 'Succeeded' }));
      const input = screen.getByRole('textbox', { name: 'Actual activity outcome (JSON)' });
      fireEvent.change(input, { target: { value: outcome } });

      expect(screen.getByRole('button', { name: 'Resolve run' })).toMatchObject({ disabled: true });
      expect(screen.getByRole('alert').textContent).toContain(
        'object with a supported outcome kind',
      );
      expect(requests.filter(({ url }) => url.endsWith('/commands/resolve'))).toHaveLength(0);
    },
  );

  it('renders an unknown resource kind generically, proving no kind-specific branch', async () => {
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App client={detailClient()} />
      </MemoryRouter>,
    );
    const resources = await screen.findByRole('list', { name: 'Resources' });
    expect(resources.textContent).toContain('unheard-of-kind resource-1');
    expect(resources.textContent).toContain('inspect');
    expect(resources.textContent).toContain('annotate');
    expect(screen.queryByRole('link', { name: /unheard-of-kind/ })).toBeNull();
  });

  it('links a resource with a title and resolved external URL', async () => {
    const work = {
      workItemKey: 'wk_a',
      workItemId: 'work-a',
      objective: 'Alpha',
      state: 'open',
      relatedWorkItems: [],
    };
    const client = new WakeApiClient(async (input) => {
      const url = String(input);
      const body = url.includes('/events')
        ? { items: [], page: { nextCursor: null, hasMore: false }, meta: { asOf } }
        : url.includes('/work-items/wk_a')
          ? {
              data: {
                work,
                resources: [
                  {
                    resourceId: 'resource-1',
                    adapter: 'github',
                    kind: 'issue',
                    locatorLabel: 'issue owner/repo#412',
                    title: 'Fix flaky checkout test',
                    externalUrl: 'https://github.com/owner/repo/issues/412',
                    capabilities: ['commentable'],
                  },
                ],
                orchestration: {
                  primary: null,
                  children: [],
                  diagram: { href: '/api/v1/workflow-diagrams?workItemKey=wk_a' },
                },
                execution: { runs: [], transcriptGroups: [] },
                activities: {},
                conversation: { entries: [] },
              },
              meta: { asOf },
            }
          : url.includes('/work-items')
            ? { items: [work], page: { nextCursor: null, hasMore: false }, meta: { asOf } }
            : { data: { dispatchPaused: false, updatedAt: asOf }, meta: { asOf } };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App client={client} />
      </MemoryRouter>,
    );
    const link = await screen.findByRole('link', { name: /Fix flaky checkout test/ });
    expect(link.getAttribute('href')).toBe('https://github.com/owner/repo/issues/412');
    expect(link.textContent).toContain('issue owner/repo#412');
  });

  it('renders no activity-specific section even when a pull request is present', async () => {
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App client={detailClient()} />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Resources' });
    expect(screen.queryByText(/pull request/i)).toBeNull();
    expect(screen.queryByText('abc123')).toBeNull();
    expect(screen.queryByText('def456')).toBeNull();
  });

  it('shows scoped events in the Events tab and expands their payload', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App client={detailClient()} />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Alpha' });
    await user.click(screen.getByRole('tab', { name: 'Events' }));
    expect(await screen.findByRole('button', { name: /work.created/ })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /work.created/ }));
    expect(screen.getByText(/workItemId/)).toBeTruthy();
  });

  it('renders a grouped transcript conversation with literal messages and run separators', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient(null, undefined, [], {
            groups: [
              {
                groupId: 'run--fallback',
                kind: 'run',
                latestAt: '2026-07-31T11:00:00.000Z',
                runIds: ['run-3'],
              },
              {
                groupId: 'session--opaque-identity',
                kind: 'session',
                cli: 'codex',
                latestAt: '2026-07-31T10:00:00.000Z',
                runIds: ['run-1', 'run-2'],
              },
            ],
            entries: [
              {
                occurredAt: '2026-07-31T10:02:00.000Z',
                channel: 'agent',
                text: 'Reply <b>as literal text</b>',
                runId: 'run-2',
                groupId: 'session--opaque-identity',
                durationMs: 2_000,
              },
              {
                occurredAt: '2026-07-31T10:01:00.000Z',
                channel: 'input',
                text: 'Prompt\nwith a second line',
                runId: 'run-1',
                groupId: 'session--opaque-identity',
                durationMs: 9_000,
              },
            ],
          })}
        />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('tab', { name: 'Transcripts' }));

    const groups = await screen.findByRole('list', { name: 'Transcript groups' });
    expect(groups.textContent).toMatch(/session--opaque-identity.*codex.*run-1.*run-2/);
    expect(groups.textContent).toMatch(/run--fallback/);
    expect(groups.firstElementChild?.textContent).toContain('session--opaque-identity');

    const input = await screen.findByRole('article', { name: 'Input message from run-1' });
    expect(screen.getByRole('article', { name: 'Agent message from run-2' })).toBeTruthy();
    expect(screen.getByText('Reply <b>as literal text</b>')).toBeTruthy();
    expect(screen.queryByText('as literal text', { selector: 'b' })).toBeNull();
    expect(screen.getByText('2s')).toBeTruthy();
    expect(input.textContent).not.toContain('9s');
    const inputText = input.querySelector('pre');
    expect(inputText?.textContent).toBe('Prompt\nwith a second line');
    expect(getComputedStyle(inputText!).whiteSpace).toBe('pre-wrap');
    expect(screen.getByLabelText(/exact UTC 2026-07-31T10:02:00.000Z/)).toBeTruthy();
    expect(screen.getByRole('separator', { name: 'Run run-2' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'This run only' })).toBeTruthy();

    await user.click(screen.getByRole('checkbox', { name: 'This run only' }));
    expect(screen.queryByRole('article', { name: 'Input message from run-1' })).toBeNull();
    expect(screen.getByRole('article', { name: 'Agent message from run-2' })).toBeTruthy();
  });

  it('shows an unavailable transcript group state', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient(null, undefined, [], {
            groups: [
              {
                groupId: 'run--expired',
                kind: 'run',
                latestAt: asOf,
                runIds: ['run-1'],
              },
            ],
            entries: [],
            available: false,
          })}
        />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('tab', { name: 'Transcripts' }));
    expect(await screen.findByText('Transcript unavailable')).toBeTruthy();
  });

  it('shows an empty transcript index without requesting a conversation', async () => {
    const user = userEvent.setup();
    const requests: Array<{ readonly url: string; readonly init: RequestInit | undefined }> = [];
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App client={detailClient(null, undefined, requests)} />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('tab', { name: 'Transcripts' }));
    expect(await screen.findByText('No transcript conversations')).toBeTruthy();
    expect(requests.some(({ url }) => url.includes('/transcripts/'))).toBe(false);
  });

  it('shows an empty available transcript conversation', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient(null, undefined, [], {
            groups: [{ groupId: 'run--empty', kind: 'run', latestAt: asOf, runIds: ['run-1'] }],
            entries: [],
          })}
        />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('tab', { name: 'Transcripts' }));
    expect(await screen.findByText('No transcript messages')).toBeTruthy();
  });

  it('loads the selected conversation and requests the selected opaque group', async () => {
    const user = userEvent.setup();
    const requests: Array<{ readonly url: string; readonly init: RequestInit | undefined }> = [];
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient(null, undefined, requests, {
            groups: [
              { groupId: 'session--first', kind: 'session', latestAt: asOf, runIds: ['run-1'] },
              { groupId: 'session--second', kind: 'session', latestAt: asOf, runIds: ['run-2'] },
            ],
            entries: [],
            byGroup: {
              'session--second': {
                entries: [
                  {
                    occurredAt: asOf,
                    channel: 'agent',
                    text: 'Second conversation',
                    runId: 'run-2',
                    groupId: 'session--second',
                  },
                ],
              },
            },
          })}
        />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('tab', { name: 'Transcripts' }));
    await user.click(await screen.findByRole('button', { name: /session--second/ }));
    expect(await screen.findByText('Second conversation')).toBeTruthy();
    expect(requests.some(({ url }) => url.endsWith('/transcripts/session--second'))).toBe(true);
  });

  it('shows transcript loading and an error with retry', async () => {
    const user = userEvent.setup();
    let release: (() => void) | undefined;
    const waitForTranscript = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requests: Array<{ readonly url: string; readonly init: RequestInit | undefined }> = [];
    const groups = [{ groupId: 'run--failure', kind: 'run', latestAt: asOf, runIds: ['run-1'] }];
    const { unmount } = render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient(null, undefined, requests, {
            groups,
            entries: [],
            waitFor: waitForTranscript,
          })}
        />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('tab', { name: 'Transcripts' }));
    expect(await screen.findByText(/Loading transcript/)).toBeTruthy();
    release?.();
    expect(await screen.findByText('No transcript messages')).toBeTruthy();
    unmount();

    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient(null, undefined, requests, { groups, entries: [], error: true })}
        />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('tab', { name: 'Transcripts' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Transcript read failed');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(requests.filter(({ url }) => url.endsWith('/transcripts/run--failure'))).toHaveLength(
        3,
      ),
    );
  });

  it('validates the selected run when a refreshed group index removes the selected group', async () => {
    const user = userEvent.setup();
    const groups: Record<string, unknown>[] = [
      { groupId: 'session--first', kind: 'session', latestAt: asOf, runIds: ['run-1', 'run-3'] },
      { groupId: 'session--second', kind: 'session', latestAt: asOf, runIds: ['run-2'] },
    ];
    const client = detailClient(null, undefined, [], {
      groups,
      entries: [],
      byGroup: {
        'session--first': {
          entries: [
            {
              occurredAt: asOf,
              channel: 'agent',
              text: 'First run',
              runId: 'run-1',
              groupId: 'session--first',
            },
            {
              occurredAt: '2026-07-31T10:01:00.000Z',
              channel: 'agent',
              text: 'Newest run',
              runId: 'run-3',
              groupId: 'session--first',
            },
          ],
        },
        'session--second': {
          entries: [
            {
              occurredAt: asOf,
              channel: 'agent',
              text: 'Second run',
              runId: 'run-2',
              groupId: 'session--second',
            },
          ],
        },
      },
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <QueryClientProvider client={queryClient}>
          <ApiClientContext.Provider value={client}>
            <Routes>
              <Route path="/work/:workItemKey" element={<WorkDetail />} />
            </Routes>
          </ApiClientContext.Provider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('tab', { name: 'Transcripts' }));
    await user.click(await screen.findByRole('button', { name: /session--second/ }));
    expect(await screen.findByText('Second run')).toBeTruthy();

    groups.splice(1, 1);
    await act(() =>
      queryClient.refetchQueries({ queryKey: queryKeys.work.detail('wk_a'), type: 'active' }),
    );
    expect(
      ((await screen.findByRole('combobox', { name: 'Run' })) as HTMLSelectElement).value,
    ).toBe('run-3');
    await user.click(screen.getByRole('checkbox', { name: 'This run only' }));
    expect(await screen.findByText('Newest run')).toBeTruthy();
    expect(screen.queryByText('First run')).toBeNull();
  });

  it('links each run row to its own route', async () => {
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App client={detailClient()} />
      </MemoryRouter>,
    );
    await userEvent.setup().click(await screen.findByRole('tab', { name: 'Runs' }));
    // The run title is "activity · stage"; the id lives on the run page and under Details.
    const link = (await screen.findAllByRole('link')).find(
      (candidate) => candidate.getAttribute('href') === '/runs/run-1',
    );
    expect(link?.textContent).toContain('implement');
    expect(screen.getByRole('cell', { name: 'delivery' })).toBeTruthy();
  });
});

it.each(['awaiting-human-merge', 'recovering'] as const)(
  'shows actionable merge policy guidance while %s',
  async (status) => {
    const nextAction =
      status === 'recovering'
        ? 'The PR has merged. Recovery will continue on advancement.'
        : 'Review and merge the correlated PR manually. Approval does not override this policy.';
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient({
            workflowInstanceId: 'workflow-1',
            workItemKey: 'wk_a',
            workflowName: 'main',
            orchestrationGroupId: 'group-1',
            status: 'waiting',
            currentStage: 'merge',
            mergePolicyBlock: {
              status,
              explanation: 'Automatic merge stopped because this PR changes a protected path.',
              nextAction,
              href: 'https://github.com/atolis-hq/wake/pull/877',
              policy: {
                blockedPaths: ['src/kernel/index.ts'],
                matchedPaths: ['src/kernel/index.ts'],
              },
            },
          })}
        />
      </MemoryRouter>,
    );
    expect(
      await screen.findByText(
        status === 'recovering' ? 'PR merged; recovery pending' : 'Waiting for human merge',
      ),
    ).toBeTruthy();
    expect(screen.getByText(nextAction)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View correlated PR' }).getAttribute('href')).toBe(
      'https://github.com/atolis-hq/wake/pull/877',
    );
    expect(screen.getAllByText('src/kernel/index.ts')).toHaveLength(2);
    cleanup();
  },
);

it('continues typed eligible work with instructions through the conversation command', async () => {
  const user = userEvent.setup();
  const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
  render(
    <MemoryRouter initialEntries={['/work/wk_a']}>
      <App
        client={detailClient(
          null,
          undefined,
          requests,
          { groups: [], entries: [] },
          'BLOCKED',
          true,
          [],
          [],
          true,
        )}
      />
    </MemoryRouter>,
  );
  await user.click(await screen.findByRole('button', { name: 'Continue with instructions' }));
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  await user.type(
    await screen.findByRole('textbox', { name: 'Continuation instructions' }),
    'Use the minimal diagnostic extension.',
  );
  await user.click(screen.getByRole('button', { name: /^Continue$/ }));
  await waitFor(() =>
    expect(requests.filter(({ url }) => url.endsWith('/commands/message'))).toHaveLength(1),
  );
  expect(
    JSON.parse(String(requests.find(({ url }) => url.endsWith('/commands/message'))?.init?.body)),
  ).toMatchObject({ body: '/changes\nUse the minimal diagnostic extension.', continuation: true });
});

it('shows continuation rejection and preserves instructions', async () => {
  const user = userEvent.setup();
  const failure = new Response(
    JSON.stringify({
      type: 'about:blank',
      title: 'Conflict',
      status: 409,
      detail: 'Work item must be open, unfrozen, and not deleted.',
    }),
    { status: 409, headers: { 'content-type': 'application/problem+json' } },
  );
  render(
    <MemoryRouter initialEntries={['/work/wk_a']}>
      <App
        client={detailClient(
          null,
          failure,
          [],
          { groups: [], entries: [] },
          'BLOCKED',
          true,
          [],
          [],
          true,
        )}
      />
    </MemoryRouter>,
  );
  await user.click(await screen.findByRole('button', { name: 'Continue with instructions' }));
  const textbox = await screen.findByRole('textbox', { name: 'Continuation instructions' });
  await user.type(textbox, 'Continue the minimal extension.');
  await user.click(screen.getByRole('button', { name: /^Continue$/ }));
  expect(
    await screen.findByText('Work item must be open, unfrozen, and not deleted.'),
  ).toBeTruthy();
  expect((textbox as HTMLTextAreaElement).value).toBe('Continue the minimal extension.');
});

afterEach(cleanup);

it.each(['/approved', '/accepted', '/changes Please revise.'])(
  'keeps ordinary operator %s distinct from explicit continuation',
  async (body) => {
    const user = userEvent.setup();
    const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
    render(
      <MemoryRouter initialEntries={['/work/wk_a']}>
        <App
          client={detailClient(
            null,
            undefined,
            requests,
            { groups: [], entries: [] },
            'DONE',
            true,
          )}
        />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('tab', { name: 'Conversation' }));
    await user.type(await screen.findByRole('textbox', { name: 'Message' }), body);
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() =>
      expect(requests.filter(({ url }) => url.endsWith('/commands/message'))).toHaveLength(1),
    );
    expect(
      JSON.parse(String(requests.find(({ url }) => url.endsWith('/commands/message'))?.init?.body)),
    ).toMatchObject({ body, continuation: false });
  },
);

it('shows delivery ancestry, child status, repository links and blockers (DC-23)', async () => {
  const client = detailClient(null, undefined, [], undefined, 'DONE', false, [], [], false, {
    rootWorkItemKey: 'wk_root',
    attention: {
      cohortId: 'cohort',
      revision: 2,
      blockers: [
        {
          blockerId: 'b1',
          workItemKey: 'wk_child',
          kind: 'context',
          reason: 'Needs the API version',
          answered: true,
        },
      ],
    },
    cohorts: [{ cohortId: 'cohort', settled: false, failureReason: 'Child blocked' }],
    parentWorkItemKey: 'wk_parent',
    children: [
      {
        workItemKey: 'wk_child',
        workItemId: 'work-child',
        externalRef: 'atolis-hq/wake#12',
        parentWorkItemKey: 'wk_a',
        objective: 'Investigate child',
        workflowName: 'investigation',
        status: 'blocked',
        currentStage: 'implement',
        cohortId: 'cohort',
        repository: { resourceId: 'repository-1', pullRequestBase: 'release' },
        prerequisites: ['wk_upstream'],
        prerequisiteBlocker: 'Upstream branch moved',
        replaces: { cohortId: 'cohort', assignmentId: 'original' },
        outputs: [
          {
            name: 'change',
            kind: 'change',
            required: true,
            selected: true,
            stale: true,
            repository: { resourceId: 'repository-2', pullRequestBase: 'release' },
          },
        ],
        blockReason: 'Upstream branch moved; agent assessment required',
        resources: [
          {
            resourceId: 'repository-1',
            adapter: 'github',
            kind: 'repository',
            locatorLabel: 'repository atolis-hq/wake',
            title: 'Wake repository',
            externalUrl: 'https://github.com/atolis-hq/wake',
            capabilities: [],
          },
        ],
      },
    ],
  });
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    render(
      <QueryClientProvider client={cache}>
        <ApiClientContext.Provider value={client}>
          <MemoryRouter initialEntries={['/work/wk_a']}>
            <Routes>
              <Route path="/work/:workItemKey" element={<WorkDetail />} />
            </Routes>
          </MemoryRouter>
        </ApiClientContext.Provider>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('heading', { name: 'Related work' })).toBeTruthy();
    // The whole card is the link to the child work item.
    const childCard = screen.getByRole('link', { name: /Investigate child/ });
    expect(childCard.getAttribute('href')).toBe('/work/wk_child');
    // Same layout as a board card: reference, title, then status/workflow/stage pills.
    expect(within(childCard).getByText('atolis-hq/wake#12')).toBeTruthy();
    expect(within(childCard).getByText('blocked')).toBeTruthy();
    expect(within(childCard).getByText('investigation')).toBeTruthy();
    expect(within(childCard).getByText('implement')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View delivery root' }).getAttribute('href')).toBe(
      '/work/wk_root',
    );
    expect(screen.getByRole('link', { name: 'View parent' }).getAttribute('href')).toBe(
      '/work/wk_parent',
    );
    expect(screen.getByText('Upstream branch moved; agent assessment required')).toBeTruthy();
    // DC-23: the card shows workflow position and why the child waits.
  } finally {
    cache.clear();
  }
});

it('shows the pending observed-state retry condition in workflow detail', async () => {
  const retryCondition = 'blocked, will retry when resource:pr-118, work:work-a change';
  render(
    <MemoryRouter initialEntries={['/work/wk_a']}>
      <App
        client={detailClient({
          workflowInstanceId: 'workflow-1',
          workflowName: 'delivery',
          orchestrationGroupId: 'group-1',
          status: 'waiting',
          currentStage: 'merge',
          waitingFor: { signalKind: 'blocked' },
          retryCondition,
        })}
      />
    </MemoryRouter>,
  );
  expect(await screen.findByText(retryCondition)).toBeTruthy();
});

it('shows the failed workflow status and safe reason without an inapplicable Retry', async () => {
  render(
    <MemoryRouter initialEntries={['/work/wk_a']}>
      <App
        client={detailClient({
          workflowInstanceId: 'workflow-1',
          workflowName: 'delivery',
          orchestrationGroupId: 'group-1',
          status: 'waiting',
          displayStatus: 'failed',
          currentStage: 'merge',
          waitingFor: { signalKind: 'failed' },
          blockReason: 'unconfigured outcome blocked',
        })}
      />
    </MemoryRouter>,
  );
  expect(await screen.findByText('unconfigured outcome blocked')).toBeTruthy();
  expect(screen.getByText('failed')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Retry$/ })).toBeNull();
});
