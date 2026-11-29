import { useQuery } from '@tanstack/react-query';
import Markdown from 'react-markdown';
import { Link, useParams } from 'react-router';
import type { RunResponse } from '../../../../api/contracts/index.js';
import { useApiClient } from '../../api/context.js';
import { queryKeys } from '../../api/query-keys.js';
import { refreshInterval, refreshPolicy } from '../../api/refresh-policy.js';
import { CursorPagination, useCursorNavigation } from '../../components/cursor-pagination.js';
import { fmtCost, fmtDuration } from '../../components/format.js';
import { LocalTime } from '../../components/local-time.js';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  StatusBadge,
} from '../../components/primitives.js';
import { TokenUsage } from '../../components/token-usage.js';
import {
  DataList,
  DescriptionList,
  DetailHeader,
  Disclosure,
  JsonView,
  Section,
  type DataListColumn,
} from '../../components/ui/index.js';
import styles from '../features.module.css';
import markdownStyles from '../work/markdown-artifact-viewer.module.css';

export function RunsList() {
  const client = useApiClient();
  const navigation = useCursorNavigation();
  const query = useQuery({
    queryKey: queryKeys.execution.runList(navigation.cursor),
    queryFn: ({ signal }) => client.execution.runs(navigation.cursor, signal),
    refetchInterval: (state) => refreshInterval.runs(state.state.data?.items),
  });
  return (
    <>
      <PageHeader title="Runs" description="Agent and system activity executions, newest first." />
      {query.isPending ? (
        <LoadingState label="Loading runs" />
      ) : query.error && !query.data ? (
        <ErrorState error={query.error} retry={() => void query.refetch()} />
      ) : (query.data?.items.length ?? 0) === 0 ? (
        <EmptyState>No runs</EmptyState>
      ) : (
        <RunsDataList runs={query.data!.items} />
      )}
      {query.data && (
        <CursorPagination
          navigation={navigation}
          nextCursor={query.data.page.nextCursor}
          hasMore={query.data.page.hasMore}
        />
      )}
    </>
  );
}
/** Shared by the Runs page and a work item's Runs tab. */
export function RunsDataList({ runs }: { readonly runs: readonly RunResponse[] }) {
  return (
    <DataList
      caption="Execution runs"
      rows={runs}
      rowKey={(run) => run.runId}
      columns={runListColumns}
    />
  );
}
const runListColumns: readonly DataListColumn<RunResponse>[] = [
  {
    id: 'run',
    label: 'Run',
    priority: 'primary',
    render: (run) => (
      <Link to={`/runs/${encodeURIComponent(run.runId)}`}>
        {run.activity} · {run.stage ?? run.workflowName ?? run.runId}
      </Link>
    ),
  },
  {
    id: 'status',
    label: 'Status',
    priority: 'primary',
    status: true,
    render: (run) => <StatusBadge tone={runTone(run)}>{runStatusLabel(run)}</StatusBadge>,
  },
  {
    id: 'started',
    label: 'Started',
    priority: 'primary',
    render: (run) => <LocalTime value={run.startedAt} />,
  },
  {
    id: 'cost',
    label: 'Cost',
    priority: 'secondary',
    numeric: true,
    render: (run) => fmtCost(run.totalCostUsd),
  },
  {
    id: 'workflow',
    label: 'Workflow',
    priority: 'secondary',
    render: (run) => run.workflowName ?? '?',
  },
  { id: 'runner', label: 'Runner', priority: 'secondary', render: (run) => runnerLabel(run) },
  {
    id: 'duration',
    label: 'Duration',
    priority: 'primary',
    numeric: true,
    render: (run) => runDuration(run),
  },
  {
    id: 'usage',
    label: 'Tokens',
    priority: 'secondary',
    numeric: true,
    render: (run) => <TokenUsage usage={run} />,
  },
  {
    id: 'runId',
    label: 'Run ID',
    priority: 'detail',
    render: (run) => <code>{run.runId}</code>,
  },
];
function runTone(run: RunResponse): 'neutral' | 'good' | 'warning' | 'bad' {
  const label = runStatusLabel(run).toLowerCase();
  if (label === 'done') return 'good';
  if (label === 'failed') return 'bad';
  if (label === 'rejected' || label === 'blocked') return 'warning';
  return 'neutral';
}
function runnerLabel(run: RunResponse): string {
  if (run.runnerName === undefined) return '?';
  return run.runnerModel === undefined ? run.runnerName : `${run.runnerName} (${run.runnerModel})`;
}
function runDuration(run: RunResponse): string {
  const end = run.active
    ? Date.now()
    : run.finishedAt === undefined
      ? undefined
      : Date.parse(run.finishedAt);
  return end === undefined ? '' : fmtDuration(end - Date.parse(run.startedAt));
}
function runStatusLabel(run: RunResponse): string {
  if (run.status === 'starting') return 'Starting';
  if (run.status === 'started') return 'Running';
  return run.resolution?.sentinel ?? run.sentinel;
}
export function RunDetail() {
  const { runId = '' } = useParams();
  const client = useApiClient();
  const run = useQuery({
    queryKey: queryKeys.execution.run(runId),
    queryFn: ({ signal }) => client.execution.run(runId, signal),
    refetchInterval: (state) =>
      refreshInterval.runs(state.state.data === undefined ? undefined : [state.state.data.data]),
  });
  const transcript = useQuery({
    queryKey: queryKeys.execution.transcript(runId),
    queryFn: ({ signal }) => client.execution.transcript(runId, signal),
    refetchInterval: refreshPolicy.historicalRuns,
    enabled: runId !== '',
  });
  return (
    <>
      <DetailHeader
        back={{ to: '/runs', label: 'All runs' }}
        title={
          run.data
            ? `${run.data.data.activity}${run.data.data.stage ? ' · ' + run.data.data.stage : ''}`
            : 'Run'
        }
        description={<code>{runId}</code>}
        badge={run.data && <StatusBadge>{runStatusLabel(run.data.data)}</StatusBadge>}
      />
      {run.isPending ? (
        <LoadingState label="Loading run" />
      ) : run.error ? (
        <ErrorState error={run.error} retry={() => void run.refetch()} />
      ) : (
        run.data && <RunDetailBody run={run.data.data} transcript={transcript.data?.data} />
      )}
    </>
  );
}

function RunDetailBody({
  run,
  transcript,
}: {
  readonly run: RunResponse;
  readonly transcript:
    | Awaited<ReturnType<ReturnType<typeof useApiClient>['execution']['transcript']>>['data']
    | undefined;
}) {
  const result = run.outcome ?? run.failure;
  return (
    <>
      <DescriptionList
        items={[
          { label: 'Activity', value: run.activity },
          { label: 'Workflow', value: run.workflowName ?? '?' },
          { label: 'Stage', value: run.stage ?? '?' },
          { label: 'Runner', value: runnerLabel(run) },
          { label: 'Attempt', value: run.attempt },
          { label: 'Started', value: <LocalTime value={run.startedAt} /> },
          {
            label: 'Finished',
            value: run.finishedAt === undefined ? '—' : <LocalTime value={run.finishedAt} />,
          },
          { label: 'Duration', value: runDuration(run) || '—' },
          { label: 'Cost', value: fmtCost(run.totalCostUsd) },
          { label: 'Tokens', value: <TokenUsage usage={run} /> },
          ...(run.operatorInstructions
            ? [
                {
                  label: 'Instructions scope',
                  value: run.operatorInstructions.contextScope,
                },
                {
                  label: 'Instructions revision',
                  value: run.operatorInstructions.revisionId ?? 'No instructions at run start',
                },
              ]
            : []),
        ]}
      />
      {result !== undefined && (
        <Disclosure title={run.outcome === undefined ? 'Failure' : 'Outcome'} defaultOpen>
          <JsonView value={result} />
        </Disclosure>
      )}
      {run.operatorInstructions?.content !== undefined && (
        <Disclosure title="Operator standing instructions received">
          <article className={markdownStyles.markdown}>
            <Markdown skipHtml>{run.operatorInstructions.content}</Markdown>
          </article>
        </Disclosure>
      )}
      <Section title="Transcript">
        {transcript?.available ? (
          <ol className={styles.transcript} aria-label="Transcript">
            {transcript.entries.map((entry, index) => (
              <li className={styles.transcriptEntry} key={`${entry.occurredAt}-${index}`}>
                <div className={styles.transcriptHead}>
                  <span>{entry.channel}</span>
                  <LocalTime value={entry.occurredAt} />
                </div>
                <pre className={styles.transcriptText}>{entry.text}</pre>
              </li>
            ))}
          </ol>
        ) : (
          <EmptyState>Transcript unavailable</EmptyState>
        )}
      </Section>
    </>
  );
}
