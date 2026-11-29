import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import Markdown from 'react-markdown';
import { Link, useParams, useSearchParams } from 'react-router';
import { TriggerStatus, type TriggerResponse } from '../../../../api/contracts/index.js';
import {
  ManualTriggerDispositionValue,
  TriggerCommandNameValue,
} from '../../../../api/contracts/transport-values.js';
import { useApiClient } from '../../api/context.js';
import { refreshPolicy } from '../../api/refresh-policy.js';
import { LocalTime } from '../../components/local-time.js';
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  Panel,
  StatusBadge,
} from '../../components/primitives.js';
import {
  AutoTextArea,
  CardGrid,
  DataList,
  DescriptionList,
  DetailHeader,
  Disclosure,
  Hint,
  JsonView,
  ResourceCard,
  Section,
  StickyActions,
  TabPanel,
  Tabs,
  type DataListColumn,
} from '../../components/ui/index.js';
import markdownStyles from '../work/markdown-artifact-viewer.module.css';

export function TriggersList() {
  const client = useApiClient();
  const query = useQuery({
    queryKey: ['triggers'],
    queryFn: ({ signal }) => client.triggers.list(signal),
    refetchInterval: refreshPolicy.status,
  });
  return (
    <>
      <PageHeader
        title="Triggers"
        description="Schedules and event rules that start work automatically."
      />
      {query.data && query.data.orphanedInstructions.length > 0 && (
        <Panel>
          <h2>Orphaned operator instructions</h2>
          <p>
            These documents are retained but have no configured trigger using their scope. Configure
            a trigger with the same contextScope to use and edit them again.
          </p>
          {query.data.orphanedInstructions.map((document) => (
            <section key={document.contextScope}>
              <h3>{document.contextScope}</h3>
              <p>
                Document: instructions.md. Saved by {document.author} at{' '}
                <LocalTime value={document.occurredAt} />. Revision: {document.revisionId}
              </p>
              <article
                className={markdownStyles.markdown}
                aria-label={'Orphaned instructions for ' + document.contextScope}
              >
                {document.content === null ? (
                  <p>Instructions content is unavailable. The saved revision is retained.</p>
                ) : (
                  <Markdown skipHtml>{document.content}</Markdown>
                )}
              </article>
            </section>
          ))}
        </Panel>
      )}
      {query.isPending ? (
        <LoadingState label="Loading triggers" />
      ) : query.error ? (
        <ErrorState error={query.error} retry={() => void query.refetch()} />
      ) : query.data.data.length === 0 ? (
        <EmptyState>No triggers configured or recorded</EmptyState>
      ) : (
        <CardGrid label="Triggers">
          {query.data.data.map((entry) => (
            <TriggerCard key={entry.triggerId} trigger={entry} />
          ))}
        </CardGrid>
      )}
    </>
  );
}

const statusTone = (status: TriggerStatus) =>
  status === TriggerStatus.Enabled || status === TriggerStatus.Running
    ? ('good' as const)
    : status === TriggerStatus.Paused
      ? ('warning' as const)
      : ('neutral' as const);

/** List entry: identity and state only. Everything else is on the detail page. */
function TriggerCard({ trigger }: { readonly trigger: TriggerResponse }) {
  const command = useTriggerCommand(trigger.triggerId);
  const latest = trigger.invocations[0];
  return (
    <ResourceCard
      to={'/triggers/' + encodeURIComponent(trigger.triggerId)}
      title={trigger.triggerId}
      status={{ label: trigger.status, tone: statusTone(trigger.status) }}
      meta={[
        {
          label: 'Workflow',
          value: trigger.definition?.workflow ?? latest?.claim.workflowName ?? '—',
        },
        {
          label: 'Next run',
          value: trigger.nextOccurrence ? (
            <LocalTime value={trigger.nextOccurrence} timeZone="UTC" />
          ) : (
            '—'
          ),
        },
        {
          label: 'Last',
          value: latest
            ? (latest.result?.status ?? (latest.startedAt ? 'running' : 'claimed'))
            : '—',
        },
      ]}
      footer={<CommandResult command={command} />}
      actions={[
        {
          label: trigger.paused ? 'Resume' : 'Pause',
          disabled: command.isPending,
          onSelect: () =>
            command.mutate({
              name: trigger.paused ? TriggerCommandNameValue.Resume : TriggerCommandNameValue.Pause,
              idempotencyKey: 'web:trigger:' + crypto.randomUUID(),
            }),
        },
        ...(trigger.definition !== null
          ? [
              {
                label: 'Run now',
                disabled: command.isPending,
                onSelect: () =>
                  command.mutate({
                    name: TriggerCommandNameValue.Run,
                    idempotencyKey: 'web:trigger:' + crypto.randomUUID(),
                  }),
              },
            ]
          : []),
      ]}
    />
  );
}

export function TriggerDetail() {
  const { triggerId = '' } = useParams();
  const client = useApiClient();
  const query = useQuery({
    queryKey: ['triggers', triggerId],
    queryFn: ({ signal }) => client.triggers.detail(triggerId, signal),
    refetchInterval: refreshPolicy.status,
  });
  if (query.isPending) return <LoadingState label="Loading trigger" />;
  if (query.error) return <ErrorState error={query.error} retry={() => void query.refetch()} />;
  return <TriggerDetailView trigger={query.data.data} />;
}

const TRIGGER_TABS = ['overview', 'invocations', 'instructions'] as const;
type TriggerTab = (typeof TRIGGER_TABS)[number];
const isTriggerTab = (value: string | null): value is TriggerTab =>
  TRIGGER_TABS.some((tab) => tab === value);

function TriggerDetailView({ trigger }: { readonly trigger: TriggerResponse }) {
  const command = useTriggerCommand(trigger.triggerId);
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab: TriggerTab = isTriggerTab(requested) ? requested : 'overview';
  const latest = trigger.invocations[0];
  return (
    <Tabs
      label="Trigger sections"
      value={tab}
      onValueChange={(next) =>
        setParams(next === 'overview' ? {} : { tab: next }, { replace: true })
      }
      tabs={[
        { id: 'overview', label: 'Overview' },
        { id: 'invocations', label: 'Invocations', count: trigger.invocations.length },
        { id: 'instructions', label: 'Instructions' },
      ]}
    >
      {tab === 'overview' && (
        <DetailHeader
          back={{ to: '/triggers', label: 'All triggers' }}
          title={trigger.triggerId}
          description="Trigger"
        />
      )}
      <CommandResult command={command} />
      <TabPanel id="overview">
        <DescriptionList
          actions={<TriggerControl trigger={trigger} command={command} />}
          actionNote={<TriggerNote trigger={trigger} />}
          status={<StatusBadge tone={statusTone(trigger.status)}>{trigger.status}</StatusBadge>}
          items={[
            {
              label: 'Workflow',
              value: trigger.definition?.workflow ?? latest?.claim.workflowName ?? '—',
            },
            {
              label: 'Next run (UTC)',
              value: trigger.nextOccurrence ? (
                <LocalTime value={trigger.nextOccurrence} timeZone="UTC" />
              ) : (
                '—'
              ),
            },
            { label: 'Slot holder', value: <SlotHolder trigger={trigger} /> },
            { label: 'Pause reason', value: trigger.pauseReason ?? '—' },
            {
              label: 'Latest skip',
              value: trigger.latestSkip ? (
                <>
                  {trigger.latestSkip.reason} (<LocalTime value={trigger.latestSkip.occurredAt} />)
                </>
              ) : (
                '—'
              ),
            },
            { label: 'Context scope', value: trigger.definition?.contextScope ?? '—' },
          ]}
        />
        <Hint>
          Pause leaves active invocations running. Operator cancellation is not available yet. Retry
          resumes the same invocation; its slot remains occupied until it finishes.
        </Hint>
        {trigger.definition === null && (
          <Hint>Definition removed. Recorded invocations remain available.</Hint>
        )}
        <Disclosure
          title="Pending requests"
          count={trigger.pending.length}
          defaultOpen={trigger.pending.length > 0}
        >
          {trigger.pending.length === 0 ? (
            <p>No pending request</p>
          ) : (
            trigger.pending.map((request) => (
              <section key={request.coordinationKey}>
                <p>
                  {request.triggerId}:{' '}
                  {request.activeWorkItemId
                    ? 'Waiting on ' + request.activeWorkItemId
                    : 'Awaiting reconsideration'}
                </p>
                <JsonView value={request.sources} />
              </section>
            ))
          )}
        </Disclosure>
        <Disclosure title="Latest skipped occurrence">
          {trigger.latestSkip === null ? (
            <p>No recorded skip diagnostic</p>
          ) : (
            <>
              <p>
                {trigger.latestSkip.reason} at <LocalTime value={trigger.latestSkip.occurredAt} />
              </p>
              <JsonView value={trigger.latestSkip.source} />
            </>
          )}
        </Disclosure>
        {trigger.definition !== null && (
          <Disclosure title="Trigger definition">
            <JsonView value={trigger.definition} />
          </Disclosure>
        )}
      </TabPanel>
      <TabPanel id="invocations">
        {trigger.invocations.length === 0 ? (
          <EmptyState>No invocations recorded</EmptyState>
        ) : (
          <DataList
            caption="Invocation history"
            rows={trigger.invocations}
            rowKey={(entry) => entry.claim.workItemId}
            columns={invocationColumns}
          />
        )}
      </TabPanel>
      <TabPanel id="instructions">
        <InstructionsEditor key={trigger.triggerId} trigger={trigger} />
      </TabPanel>
    </Tabs>
  );
}

const invocationColumns: readonly DataListColumn<TriggerResponse['invocations'][number]>[] = [
  {
    id: 'item',
    label: 'Work item',
    priority: 'primary',
    render: (entry) => (
      <Link to={'/work/' + encodeURIComponent(entry.workItemKey)}>{entry.claim.workItemId}</Link>
    ),
  },
  {
    id: 'result',
    label: 'Result',
    priority: 'primary',
    status: true,
    render: (entry) => (
      <StatusBadge tone={invocationTone(entry)}>{invocationStatus(entry)}</StatusBadge>
    ),
  },
  {
    id: 'claimed',
    label: 'Claimed',
    priority: 'primary',
    render: (entry) => <LocalTime value={entry.claimedAt} />,
  },
  {
    id: 'started',
    label: 'Started',
    priority: 'secondary',
    render: (entry) =>
      entry.startedAt ? <LocalTime value={entry.startedAt} /> : 'Pending recovery',
  },
  {
    id: 'finished',
    label: 'Finished',
    priority: 'secondary',
    render: (entry) => (entry.finishedAt ? <LocalTime value={entry.finishedAt} /> : '—'),
  },
  {
    id: 'reason',
    label: 'Reason',
    priority: 'secondary',
    render: (entry) => entry.result?.reason ?? '—',
  },
  {
    id: 'sources',
    label: 'Sources',
    priority: 'detail',
    render: (entry) => <JsonView value={entry.claim.sources} />,
  },
];

function SlotHolder({ trigger }: { readonly trigger: TriggerResponse }) {
  const client = useApiClient();
  const cache = useQueryClient();
  const holder = trigger.activeInvocation;
  const retry = useMutation({
    mutationFn: (request: { workItemKey: string; idempotencyKey: string }) =>
      client.work.command(request.workItemKey, 'retry', request.idempotencyKey),
    onSettled: () => cache.invalidateQueries({ queryKey: ['triggers'] }),
  });
  if (holder === null) return <span>No active invocation</span>;
  return (
    <>
      <p>
        Slot held by{' '}
        <Link to={'/work/' + encodeURIComponent(holder.workItemKey)}>
          {holder.activeWorkItemId}
        </Link>{' '}
        ({holder.workflowStatus ?? 'Pending recovery'}), trigger {holder.triggerId}
      </p>
      {holder.blockReason && <p>Block reason: {holder.blockReason}</p>}
      {holder.retryEligible && (
        <Button
          disabled={retry.isPending}
          onClick={() =>
            retry.mutate({
              workItemKey: holder.workItemKey,
              idempotencyKey: 'web:retry:' + crypto.randomUUID(),
            })
          }
        >
          Retry invocation
        </Button>
      )}
      {retry.isSuccess && (
        <p role="status">Retry accepted. The slot remains held until this invocation finishes.</p>
      )}
      {retry.error && (
        <ErrorState
          error={retry.error}
          retry={() => {
            if (retry.variables) retry.mutate(retry.variables);
          }}
        />
      )}
    </>
  );
}

type InvocationEntry = TriggerResponse['invocations'][number];
const invocationStatus = (entry: InvocationEntry) =>
  entry.result?.status ?? (entry.startedAt ? 'running' : 'claimed');
const invocationTone = (entry: InvocationEntry) =>
  invocationStatus(entry) === 'completed' ? ('good' as const) : ('neutral' as const);

type TriggerCommandMutation = ReturnType<typeof useTriggerCommand>;

function useTriggerCommand(triggerId: string) {
  const client = useApiClient();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (request: {
      readonly name: (typeof TriggerCommandNameValue)[keyof typeof TriggerCommandNameValue];
      readonly idempotencyKey: string;
    }) => client.triggers.command(triggerId, request.name, request.idempotencyKey),
    onSettled: () => cache.invalidateQueries({ queryKey: ['triggers'] }),
  });
}

/** Outcome or error of a trigger command; shared by the detail controls and the list card. */
function CommandResult({ command }: { readonly command: TriggerCommandMutation }) {
  const outcome = command.data?.data.triggerOutcome;
  return (
    <>
      {outcome && (
        <p role="status">
          {outcome.disposition === ManualTriggerDispositionValue.Coalesced
            ? 'queued'
            : outcome.disposition}
          {'workItemId' in outcome ? ': ' + outcome.workItemId : ''}
          {'activeWorkItemId' in outcome ? ' behind ' + outcome.activeWorkItemId : ''}
          {'reason' in outcome ? ': ' + outcome.reason : ''}
        </p>
      )}
      {command.error && (
        <ErrorState
          error={command.error}
          retry={() => {
            if (command.variables !== undefined) command.mutate(command.variables);
          }}
        />
      )}
    </>
  );
}

/** Buttons only; the explanatory note sits under them via TriggerNote. */
function TriggerControl({
  trigger,
  command,
}: {
  readonly trigger: TriggerResponse;
  readonly command: TriggerCommandMutation;
}) {
  return (
    <>
      <Button
        type="button"
        disabled={command.isPending}
        onClick={() =>
          command.mutate({
            name: trigger.paused ? TriggerCommandNameValue.Resume : TriggerCommandNameValue.Pause,
            idempotencyKey: 'web:trigger:' + crypto.randomUUID(),
          })
        }
      >
        {trigger.paused ? 'Resume' : 'Pause'}
      </Button>
      {trigger.definition !== null && (
        <Button
          type="button"
          disabled={command.isPending}
          onClick={() =>
            command.mutate({
              name: TriggerCommandNameValue.Run,
              idempotencyKey: 'web:trigger:' + crypto.randomUUID(),
            })
          }
        >
          Run now
        </Button>
      )}
    </>
  );
}

function TriggerNote({ trigger }: { readonly trigger: TriggerResponse }) {
  if (trigger.definition === null) return null;
  if (trigger.paused) return <Hint>Automatic runs paused; Run now still works.</Hint>;
  if (trigger.status === TriggerStatus.Running)
    return <Hint>A request will coalesce while this invocation is active.</Hint>;
  return null;
}

function InstructionsEditor({ trigger }: { readonly trigger: TriggerResponse }) {
  const client = useApiClient();
  const cache = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null);
  const [expectedRevisionId, setExpectedRevisionId] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      client.triggers.saveInstructions(
        trigger.triggerId,
        draft ?? '',
        expectedRevisionId,
        'web:instructions:' + crypto.randomUUID(),
      ),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: ['triggers'] });
      setDraft(null);
    },
  });
  const reload = useMutation({
    mutationFn: async () => {
      const current = await client.triggers.detail(trigger.triggerId);
      cache.setQueryData(['triggers', trigger.triggerId], current);
      setDraft(current.data.operatorInstructions?.content ?? '');
      setExpectedRevisionId(current.data.operatorInstructions?.revisionId ?? null);
      save.reset();
    },
  });
  const scope = trigger.definition?.contextScope;
  const saved = trigger.operatorInstructions;
  const editing = draft !== null;
  return (
    <Section
      title="Operator standing instructions"
      description="Document: instructions.md"
      actions={
        scope !== undefined && !editing ? (
          <Button
            aria-label="Edit instructions"
            onClick={() => {
              setDraft(saved?.content ?? '');
              setExpectedRevisionId(saved?.revisionId ?? null);
              save.reset();
            }}
          >
            Edit
          </Button>
        ) : undefined
      }
    >
      {scope === undefined ? (
        <p>
          This trigger has no explicit contextScope. Configure a named scope before editing
          instructions.
        </p>
      ) : (
        <>
          <DescriptionList
            items={[
              { label: 'Scope', value: scope },
              ...(saved
                ? [
                    { label: 'Last saved by', value: saved.author },
                    { label: 'Saved at', value: <LocalTime value={saved.occurredAt} /> },
                    {
                      label: 'Revision',
                      value: <code title={saved.revisionId}>{saved.revisionId.slice(0, 12)}</code>,
                    },
                  ]
                : []),
            ]}
          />
          <Hint>
            Shared by all triggers in this scope. Saves apply to later runs; active runs keep their
            snapshot.
          </Hint>
          {!editing ? (
            <article
              className={markdownStyles.markdown}
              aria-label="Operator standing instructions"
            >
              {saved === null || saved === undefined ? (
                <p>
                  No instructions document exists yet. The first operator save creates it; no scope
                  membership or prior invocation is required.
                </p>
              ) : (
                <Markdown skipHtml>{saved.content}</Markdown>
              )}
            </article>
          ) : (
            <>
              <AutoTextArea
                aria-label="Instructions (Markdown)"
                placeholder="Describe what agents should do on future invocations. These instructions apply to every trigger sharing this context scope, within fixed safety constraints."
                value={draft}
                disabled={save.isPending}
                onChange={(event) => setDraft(event.target.value)}
              />
              {save.error && (
                <>
                  <p role="alert">{save.error.message}</p>
                  <div>
                    <Button disabled={reload.isPending} onClick={() => reload.mutate()}>
                      Reload current instructions
                    </Button>
                  </div>
                </>
              )}
              <StickyActions>
                <Button
                  variant="secondary"
                  disabled={save.isPending}
                  onClick={() => {
                    setDraft(null);
                    save.reset();
                  }}
                >
                  Cancel
                </Button>
                <Button
                  aria-label="Save instructions"
                  disabled={save.isPending}
                  onClick={() => save.mutate()}
                >
                  Save
                </Button>
              </StickyActions>
            </>
          )}
        </>
      )}
      {reload.error && <p role="alert">{reload.error.message}</p>}
    </Section>
  );
}
