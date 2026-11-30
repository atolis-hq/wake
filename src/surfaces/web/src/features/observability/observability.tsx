import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import {
  ReportWindowId,
  type AnalyticsSummaryResponse,
  type BreakdownReport,
  type DurationReport,
  type TimeSeriesReport,
} from '../../../../api/contracts/index.js';
import { useApiClient } from '../../api/context.js';
import { queryKeys } from '../../api/query-keys.js';
import { refreshPolicy } from '../../api/refresh-policy.js';
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
} from '../../components/primitives.js';
import {
  FieldRow,
  SectionHeader,
  SelectField,
  StatRow,
  TabPanel,
  Tabs,
} from '../../components/ui/index.js';
import reportStyles from './observability.module.css';

export function ObservabilityPage() {
  const [tab, setTab] = useState('reports');
  return (
    <Tabs
      label="Analytics sections"
      value={tab}
      onValueChange={setTab}
      tabs={[
        { id: 'reports', label: 'Reports' },
        { id: 'activity', label: 'System activity' },
      ]}
    >
      <TabPanel id={tab}>
        {tab === 'reports' && (
          <PageHeader
            title="Analytics"
            description="Run outcomes, cost and system activity over time."
            actions={
              <Link className={reportStyles.previewLink} to="/observability/preview">
                Preview: Workflow performance dashboard
              </Link>
            }
          />
        )}
        {tab === 'reports' ? <Reports /> : <SystemActivity />}
      </TabPanel>
    </Tabs>
  );
}
function SystemActivity() {
  const client = useApiClient();
  const query = useQuery({
    queryKey: queryKeys.observability.metrics(1),
    queryFn: ({ signal }) => client.observability.metrics(1, signal),
    refetchInterval: refreshPolicy.observability,
  });
  return (
    <>
      <SectionHeader
        title="System activity"
        description="Events, work items and runs recorded so far today (UTC). Counts reset at midnight UTC."
        actions={
          <Button type="button" variant="secondary" onClick={() => void query.refetch()}>
            Refresh metrics
          </Button>
        }
      />
      {query.isPending ? (
        <LoadingState label="Loading metrics" />
      ) : query.error ? (
        <ErrorState error={query.error} retry={() => void query.refetch()} />
      ) : (
        <StatRow
          stats={Object.entries(query.data.data.values).map(([name, value]) => ({
            label: metricLabel(name),
            value: String(value),
          }))}
        />
      )}
    </>
  );
}
/** "workItems" -> "Work items". */
function metricLabel(name: string): string {
  const spaced = name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
function Reports() {
  const client = useApiClient();
  const [window, setWindow] = useState<ReportWindowId>(ReportWindowId.Day);
  const [selected, setSelected] = useState<string>();
  const catalogue = useQuery({
    queryKey: ['observability', 'reports'],
    queryFn: ({ signal }) => client.observability.reports(signal),
  });
  const reportId = selected ?? catalogue.data?.data[0]?.id;
  const summary = useQuery({
    queryKey: ['observability', 'summary', window],
    queryFn: ({ signal }) => client.observability.summary(window, signal),
    enabled: reportId !== undefined,
  });
  const report = useQuery({
    queryKey: ['observability', 'report', window, reportId],
    queryFn: ({ signal }) => client.observability.report(window, reportId!, signal),
    enabled: reportId !== undefined,
  });
  return (
    <>
      <FieldRow>
        <SelectField
          label="Window"
          value={window}
          onChange={(event) => {
            const id = Object.values(ReportWindowId).find((id) => id === event.target.value);
            if (id !== undefined) setWindow(id);
          }}
        >
          {Object.values(ReportWindowId).map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Report"
          value={reportId ?? ''}
          onChange={(event) => setSelected(event.target.value)}
          disabled={catalogue.isPending}
        >
          {catalogue.data?.data.map(({ id, title }) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </SelectField>
      </FieldRow>
      {catalogue.isPending ? (
        <LoadingState label="Loading reports" />
      ) : catalogue.error ? (
        <ErrorState error={catalogue.error} retry={() => void catalogue.refetch()} />
      ) : catalogue.data.data.length === 0 ? (
        <EmptyState>No reports registered</EmptyState>
      ) : (
        <>
          <section aria-label="Summary tiles">
            {summary.isPending ? (
              <LoadingState label="Loading summary" />
            ) : summary.error ? (
              <ErrorState error={summary.error} retry={() => void summary.refetch()} />
            ) : (
              <Summary data={summary.data.data} />
            )}
          </section>
          <section aria-label="Selected report">
            {report.isPending ? (
              <LoadingState label="Loading report" />
            ) : report.error ? (
              <ErrorState error={report.error} retry={() => void report.refetch()} />
            ) : 'statistics' in report.data.data ? (
              <DurationTables data={report.data.data} />
            ) : 'dimensions' in report.data.data ? (
              <BreakdownTable data={report.data.data} />
            ) : (
              <OutcomeChart data={report.data.data} />
            )}
          </section>
        </>
      )}
    </>
  );
}
function Summary({ data }: { readonly data: AnalyticsSummaryResponse }) {
  const duration = (value: number | null) =>
    value === null
      ? 'No data'
      : `${(value / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} s`;
  const tiles = [
    ['Runs', data.runs.toLocaleString()],
    ['Completed', data.completed.toLocaleString()],
    ['Blocked or awaiting approval', data.blockedOrAwaitingApproval.toLocaleString()],
    ['Failed', data.failed.toLocaleString()],
    ['Total tokens', data.totalTokens.toLocaleString()],
    ['Total cost (USD)', `$${data.totalCostUsd.toFixed(4)}`],
    ['Median run duration', duration(data.medianRunDurationMs)],
    ['Work items done', data.workItemsDone.toLocaleString()],
    ['Accepted child results', data.acceptedChildResults.toLocaleString()],
    ['Corrective activations', data.correctiveActivations.toLocaleString()],
    ['Median end-to-end duration', duration(data.medianEndToEndDurationMs)],
  ];
  return <StatRow stats={tiles.map(([label, value]) => ({ label: label!, value: value! }))} />;
}
function formatReportValue(value: number, unit?: string): string {
  return unit === 'USD' ? '$' + value.toFixed(4) : value.toLocaleString();
}

const colors = ['#36a269', '#c58a31', '#687bd3', '#d15b65', '#8b929e'];
function OutcomeChart({ data }: { readonly data: TimeSeriesReport }) {
  if (data.series.some((series) => series.unit !== undefined) && data.series.length > 1)
    return (
      <>
        {data.series.map((series) => (
          <OutcomeChart
            key={series.id}
            data={{
              ...data,
              report: { ...data.report, title: series.title },
              series: [series],
              buckets: data.buckets.map((bucket) => ({
                ...bucket,
                values: { [series.id]: bucket.values[series.id] ?? 0 },
              })),
            }}
          />
        ))}
      </>
    );
  const max = Math.max(
    0,
    ...data.buckets.map((bucket) =>
      Object.values(bucket.values).reduce((sum, count) => sum + count, 0),
    ),
  );
  const scale = max || 1;
  const width = 800,
    height = 200,
    bar = width / Math.max(1, data.buckets.length);
  return (
    <>
      <SectionHeader
        title={data.report.title}
        description={`${data.window.from} to ${data.window.to} (UTC)`}
      />
      <div className={reportStyles.legend}>
        <span>Selected window totals:</span>
        {data.series.map(({ id, title }, index) => (
          <span key={id}>
            <i style={{ backgroundColor: colors[index % colors.length] }} />
            {title}: {formatReportValue(data.totals[id] ?? 0, data.series[index]?.unit)}
          </span>
        ))}
      </div>
      <svg
        className={reportStyles.chart}
        viewBox={`0 0 ${width} ${height + 28}`}
        role="img"
        aria-label={data.report.title}
      >
        <text x="0" y="12">
          Peak bucket: {formatReportValue(max, data.series[0]?.unit)}{' '}
          {data.series[0]?.unit ?? 'runs'}
        </text>
        {data.buckets.map((bucket, index) => {
          let offset = 0;
          return (
            <g key={bucket.from}>
              <title>
                {bucket.from}:{' '}
                {data.series
                  .map(
                    ({ id, title, unit }) =>
                      `${title} ${formatReportValue(bucket.values[id] ?? 0, unit)}`,
                  )
                  .join(', ')}
              </title>
              {data.series.map(({ id }, seriesIndex) => {
                const h = ((bucket.values[id] ?? 0) / scale) * (height - 20);
                offset += h;
                return (
                  <rect
                    key={id}
                    x={index * bar + 1}
                    y={height - offset}
                    width={Math.max(1, bar - 2)}
                    height={h}
                    fill={colors[seriesIndex % colors.length]}
                  />
                );
              })}
              {index % Math.max(1, Math.ceil(data.buckets.length / 5)) === 0 && (
                <text x={index * bar} y={height + 20}>
                  {new Date(bucket.from).toISOString().slice(5, 16).replace('T', ' ')}
                </text>
              )}
            </g>
          );
        })}
        <line x1="0" y1={height} x2={width} y2={height} stroke="currentColor" />
      </svg>
      {data.durationRows !== undefined && (
        <>
          <p>
            Completion means the first primary workflow completion per work item; child workflows
            are excluded.
          </p>
          <p>
            Duration rows exclude missing, invalid, or inconsistent timestamps (completion before
            creation). Excluded: {data.excludedDurationCount ?? 0}. Completion counts still include
            these items.
          </p>
          {Object.values(data.totals).every((value) => value === 0) ? (
            <EmptyState>No completed work items in this window</EmptyState>
          ) : data.durationRows.length === 0 ? (
            <EmptyState>No valid work item durations in this window</EmptyState>
          ) : (
            <div className={reportStyles.table}>
              <table aria-label="Work item durations">
                <thead>
                  <tr>
                    <th>Work item</th>
                    <th>Created (UTC)</th>
                    <th>Completed (UTC)</th>
                    <th>End-to-end duration</th>
                  </tr>
                </thead>
                <tbody>
                  {data.durationRows.map((row) => (
                    <tr key={row.id}>
                      <th scope="row">
                        {row.title} ({row.id})
                      </th>
                      <td>{row.createdAt}</td>
                      <td>{row.completedAt}</td>
                      <td>{(row.durationMs / 1000).toLocaleString()} s</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      <details>
        <summary>Bucket values</summary>
        <div className={reportStyles.table}>
          <table
            aria-label={
              data.series[0]?.unit === undefined
                ? `${data.report.title} by bucket`
                : `${data.report.title} by bucket`
            }
          >
            <thead>
              <tr>
                <th>Bucket start (UTC)</th>
                {data.series.map(({ id, title }) => (
                  <th key={id}>{title}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.buckets.map((bucket) => (
                <tr key={bucket.from}>
                  <th>{bucket.from}</th>
                  {data.series.map(({ id, unit }) => (
                    <td key={id}>{formatReportValue(bucket.values[id] ?? 0, unit)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}

function BreakdownTable({ data }: { readonly data: BreakdownReport }) {
  const [averages, setAverages] = useState(false);
  const metric = (total: number, samples: number, format: (value: number) => string) =>
    averages && samples === 0 ? 'n/a' : format(averages ? total / samples : total);
  const [selected, setSelected] = useState<string>();
  const dimension = data.dimensions.find(({ id }) => id === selected) ?? data.dimensions[0];
  return (
    <>
      <SectionHeader
        title={data.report.title}
        description={`${data.window.from} to ${data.window.to} (UTC)`}
      />
      <FieldRow>
        <SelectField
          label="Dimension"
          value={dimension?.id ?? ''}
          onChange={(event) => setSelected(event.target.value)}
        >
          {data.dimensions.map(({ id, title }) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Metrics"
          value={averages ? 'averages' : 'totals'}
          onChange={(event) => setAverages(event.target.value === 'averages')}
        >
          <option value="totals">Totals</option>
          <option value="averages">Average per run</option>
        </SelectField>
      </FieldRow>
      {data.total === 0 ? (
        <EmptyState>No runs in this window</EmptyState>
      ) : (
        <div className={reportStyles.table}>
          <table aria-label="Run breakdowns by dimension">
            <thead>
              <tr>
                <th>{dimension?.title}</th>
                <th>Run count</th>
                <th>Share</th>
                <th>{averages ? 'Avg tokens / run' : 'Tokens'}</th>
                <th>{averages ? 'Avg cost / run (USD)' : 'Cost (USD)'}</th>
                <th>{averages ? 'Avg duration / run' : 'Duration'}</th>
              </tr>
            </thead>
            <tbody>
              {dimension?.rows.map(
                ({
                  value,
                  count,
                  share,
                  tokens,
                  costUsd,
                  durationMs,
                  tokenRuns,
                  costRuns,
                  durationRuns,
                }) => (
                  <tr key={value}>
                    <th scope="row">{value}</th>
                    <td>{count.toLocaleString()}</td>
                    <td>
                      {(share * 100).toLocaleString(undefined, { maximumFractionDigits: 1 })}%
                    </td>
                    <td>{metric(tokens, tokenRuns, (value) => value.toLocaleString())}</td>
                    <td>{metric(costUsd, costRuns, (value) => '$' + value.toFixed(4))}</td>
                    <td>
                      {metric(
                        durationMs,
                        durationRuns,
                        (value) =>
                          (value / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 }) +
                          ' s',
                      )}
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function DurationTables({ data }: { readonly data: DurationReport }) {
  const duration = (value: number | null) =>
    value === null
      ? 'No data'
      : `${(value / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} s`;
  return (
    <>
      <SectionHeader
        title={data.report.title}
        description={`${data.window.from} to ${data.window.to} (UTC)`}
      />
      <p>
        Unfinished runs and runs without valid start/finish timestamps are excluded. Counts show
        qualifying runs.
      </p>
      <p>
        Median: {duration(data.statistics.medianMs)}; Average: {duration(data.statistics.averageMs)}
      </p>
      {data.statistics.count === 0 && (
        <EmptyState>No valid run durations in this window</EmptyState>
      )}
      {data.groups.map((group) => (
        <div key={group.id} className={reportStyles.table}>
          <table aria-label={`Run duration by ${group.title}`}>
            <thead>
              <tr>
                <th>{group.title}</th>
                <th>Run count</th>
                <th>Median</th>
                <th>Average</th>
              </tr>
            </thead>
            <tbody>
              {group.rows.map((row) => (
                <tr key={row.value}>
                  <th scope="row">{row.value}</th>
                  <td>{row.count}</td>
                  <td>
                    <strong>{duration(row.medianMs)}</strong>
                  </td>
                  <td>{duration(row.averageMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      <div className={reportStyles.table}>
        <table aria-label="Run duration over time">
          <thead>
            <tr>
              <th>Bucket start (UTC)</th>
              <th>Bucket end (UTC)</th>
              <th>Run count</th>
              <th>Median</th>
              <th>Average</th>
            </tr>
          </thead>
          <tbody>
            {data.buckets.map((bucket) => (
              <tr key={bucket.from}>
                <th scope="row">{bucket.from}</th>
                <td>{bucket.to}</td>
                <td>{bucket.count}</td>
                <td>
                  <strong>{duration(bucket.medianMs)}</strong>
                </td>
                <td>{duration(bucket.averageMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
