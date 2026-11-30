import { useState } from 'react';
import { CartesianGrid, Line, LineChart, Tooltip, XAxis, YAxis } from 'recharts';
import type {
  DashboardMeasurement,
  DashboardResourceBucket,
  DashboardResourceMetric,
} from '../../../../../api/contracts/analytics-dashboard.js';
import { dashboardResources } from '../../../api/dashboard-decoders.js';
import { EmptyState } from '../../../components/primitives.js';
import {
  Plot,
  TooltipBox,
  activeNodeRadius,
  chartColors,
  chartMargin,
  gridProps,
  lineDot,
  lineStroke,
  xAxisProps,
  yAxisProps,
} from '../chart-parts.js';
import { ChartCardActions, ChartTable, MeasureControl } from '../controls.js';
import {
  describeCohort,
  describeCoverage,
  everyBucket,
  formatAxis,
  formatCount,
  formatInstant,
  formatResource,
  formatTokens,
  isPartial,
  noData,
  resourceLabels,
} from '../dashboard-format.js';
import { PanelFrame } from '../panel-frame.js';
import { useDashboardPanel, type DashboardPanelContext } from '../use-dashboard-panel.js';
import styles from '../workflow-performance.module.css';

interface Row {
  readonly from: string;
  readonly label: string;
  readonly partial: boolean;
  readonly measurement: DashboardMeasurement;
  /** Median for duration, mean otherwise (null stays a gap). */
  readonly value: number | null;
}

const measurementOf = (bucket: DashboardResourceBucket, metric: DashboardResourceMetric) =>
  bucket[metric];

/** Duration plots the median (robust to outliers); tokens and USD plot the mean per run. */
const statistic = (metric: DashboardResourceMetric) => (metric === 'duration' ? 'median' : 'mean');

const lineLabel = (metric: DashboardResourceMetric) =>
  metric === 'duration'
    ? 'Median run duration'
    : `Mean ${metric === 'usd' ? 'reported USD' : 'tokens'} per reporting run`;

/** Windowed coverage is the exact sum of bucket counts; totals sum only measured buckets. */
function combine(measurements: readonly DashboardMeasurement[]): DashboardMeasurement {
  const totals = measurements.flatMap((m) => (m.total === null ? [] : [m.total]));
  const sum = (key: keyof DashboardMeasurement) =>
    measurements.reduce((acc, m) => acc + (m[key] ?? 0), 0);
  return {
    total: totals.length === 0 ? null : totals.reduce((a, b) => a + b, 0),
    mean: null,
    median: null,
    p90: null,
    contributingCount: sum('contributingCount'),
    eligibleCount: sum('eligibleCount'),
    missingCount: sum('missingCount'),
    invalidCount: sum('invalidCount'),
    notApplicableCount: sum('notApplicableCount'),
  };
}

export default function ResourcesPanel({ context }: { readonly context: DashboardPanelContext }) {
  const state = useDashboardPanel('resources', context);
  const [table, setTable] = useState(false);
  const { data } = state;
  // Label from the response's own unit, so a pending unit change never mislabels old data.
  const metric = data?.filters.resource ?? context.settings.resource;
  const rows: readonly Row[] =
    data?.buckets.map((bucket) => ({
      from: bucket.from,
      label: formatInstant(bucket.from),
      partial: bucket.partial,
      measurement: measurementOf(bucket, metric),
      value: measurementOf(bucket, metric)[statistic(metric)],
    })) ?? [];
  const overall = combine(rows.map((row) => row.measurement));
  // Every run can report some counters while others are absent: a known subtotal, not complete.
  const partialCounters =
    metric === 'tokens' &&
    (data?.buckets.some((bucket) => bucket.tokens.partialCount > 0) ?? false);
  const partial = isPartial(overall) || partialCounters;
  return (
    <PanelFrame
      title="Resource trend"
      framed
      controls={
        <MeasureControl
          value={context.settings.resource}
          options={dashboardResources.map((id) => ({ value: id, label: resourceLabels[id] }))}
          onChange={context.setResource}
        />
      }
      actions={
        <ChartCardActions
          infoLabel="About this measure"
          attention={partial}
          info={
            <>
              {data !== undefined && (
                <p>
                  <strong>
                    {partialCounters ? 'Reported subtotal' : 'Total'}{' '}
                    {formatResource(metric, overall.total)}
                    {metric === 'usd' ? ' reported' : ''}
                  </strong>
                  {partial ? ' (partial)' : ''} · {describeCoverage(metric, overall)}.
                </p>
              )}
              <p>
                Each point is the average per run that reported a value (median for duration). Every
                outcome counts, including failures. A recorded zero plots as zero; buckets where no
                run reported a value are gaps.
              </p>
              <p>
                USD is provider-reported cost only, so a partial total is a known subtotal, not a
                bill. Token totals add the counters each run reported.
              </p>
            </>
          }
          showingTable={table}
          onShowingTable={setTable}
        />
      }
      {...(data === undefined
        ? {}
        : {
            cohort: describeCohort(data),
          })}
      state={state}
    >
      {data !== undefined && overall.contributingCount === 0 ? (
        <EmptyState>
          {noData}: no run in this window reported {resourceLabels[metric].toLowerCase()}.{' '}
          {overall.eligibleCount > 0 && describeCoverage(metric, overall)}
        </EmptyState>
      ) : (
        <>
          {table ? (
            <ResourceTable rows={rows} metric={metric} buckets={data?.buckets ?? []} />
          ) : (
            <figure className={styles.chart} aria-label={`${lineLabel(metric)} over time`}>
              <figcaption>
                {lineLabel(metric)}
                {data === undefined ? '' : ` · ${everyBucket(data.window.bucketMs)}`}
              </figcaption>
              <Plot height={200}>
                <LineChart data={rows} margin={chartMargin}>
                  <CartesianGrid {...gridProps} />
                  <XAxis {...xAxisProps} />
                  <YAxis
                    {...yAxisProps}
                    domain={[0, 'auto']}
                    tickFormatter={(value: number) => formatAxis(metric, value)}
                  />
                  <Tooltip
                    content={({ active, payload }) =>
                      active && payload?.[0] !== undefined ? (
                        <ResourceTooltip row={payload[0].payload as Row} metric={metric} />
                      ) : null
                    }
                  />
                  <Line
                    type="linear"
                    dataKey="value"
                    name={lineLabel(metric)}
                    stroke={chartColors.trend}
                    strokeWidth={lineStroke}
                    dot={lineDot(chartColors.trend)}
                    activeDot={{ r: activeNodeRadius }}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                </LineChart>
              </Plot>
            </figure>
          )}
        </>
      )}
    </PanelFrame>
  );
}

function ResourceTable({
  rows,
  metric,
  buckets,
}: {
  readonly rows: readonly Row[];
  readonly metric: DashboardResourceMetric;
  readonly buckets: readonly DashboardResourceBucket[];
}) {
  return (
    <>
      <ChartTable
        caption={`${resourceLabels[metric]} by time bucket`}
        rows={rows}
        rowKey={(row) => row.from}
        columns={[
          {
            id: 'bucket',
            label: 'Bucket start',
            render: (row) => `${row.label}${row.partial ? ' (partial)' : ''}`,
          },
          {
            id: 'value',
            label: lineLabel(metric),
            numeric: true,
            render: (row) => formatResource(metric, row.value),
          },
          {
            id: 'total',
            label: 'Total',
            numeric: true,
            render: (row) => formatResource(metric, row.measurement.total),
          },
          {
            id: 'coverage',
            label: 'Reported for',
            numeric: true,
            render: (row) =>
              `${formatCount(row.measurement.contributingCount)} of ${formatCount(row.measurement.eligibleCount)}`,
          },
          {
            id: 'mean',
            label: 'Mean',
            numeric: true,
            render: (row) => formatResource(metric, row.measurement.mean),
          },
          {
            id: 'median',
            label: 'Median',
            numeric: true,
            render: (row) => formatResource(metric, row.measurement.median),
          },
          {
            id: 'p90',
            label: 'p90',
            numeric: true,
            render: (row) => formatResource(metric, row.measurement.p90),
          },
          {
            id: 'missing',
            label: 'Missing / invalid / n/a',
            numeric: true,
            render: (row) =>
              `${row.measurement.missingCount} / ${row.measurement.invalidCount} / ${row.measurement.notApplicableCount}`,
          },
        ]}
      />
      {metric === 'tokens' && buckets.length > 0 && <TokenCategories buckets={buckets} />}
    </>
  );
}

function ResourceTooltip({
  row,
  metric,
}: {
  readonly row: Row;
  readonly metric: DashboardResourceMetric;
}) {
  const m = row.measurement;
  return (
    <TooltipBox
      title={`${row.label}${row.partial ? ' (partial bucket)' : ''}`}
      lines={[
        row.value === null
          ? `No ${resourceLabels[metric].toLowerCase()} reported`
          : `${lineLabel(metric)}: ${formatResource(metric, row.value)}`,
        `Total ${formatResource(metric, m.total)} from ${formatCount(m.contributingCount)} of ${formatCount(m.eligibleCount)} eligible runs`,
      ]}
    />
  );
}

const categories = [
  ['input', 'Input'],
  ['output', 'Output'],
  ['cacheRead', 'Cache read'],
  ['cacheWrite', 'Cache write'],
] as const;

function TokenCategories({ buckets }: { readonly buckets: readonly DashboardResourceBucket[] }) {
  const rows = categories.map(([key, label]) => ({
    label,
    measurement: combine(buckets.map((bucket) => bucket.tokens.categories[key])),
  }));
  const partial = buckets.reduce((acc, bucket) => acc + bucket.tokens.partialCount, 0);
  return (
    <>
      <p className={styles.note}>
        Token counters: coverage of retained normalized counters, not original provider fields.{' '}
        {formatCount(partial)} runs reported only some counters; their reported tokens are a known
        subtotal.
      </p>
      <ChartTable
        caption="Token counters"
        rows={rows}
        rowKey={(row) => row.label}
        columns={[
          { id: 'label', label: 'Counter', render: (row) => row.label },
          {
            id: 'total',
            label: 'Total',
            numeric: true,
            render: (row) => formatTokens(row.measurement.total),
          },
          {
            id: 'coverage',
            label: 'Reported for',
            numeric: true,
            render: (row) =>
              `${formatCount(row.measurement.contributingCount)} of ${formatCount(row.measurement.eligibleCount)}`,
          },
        ]}
      />
    </>
  );
}
