import { useState } from 'react';
import { Bar, CartesianGrid, ComposedChart, Line, Tooltip, XAxis, YAxis } from 'recharts';
import type {
  DashboardOutcome,
  DashboardOutcomeBucket,
} from '../../../../../api/contracts/analytics-dashboard.js';
import { dashboardOutcomes } from '../../../api/dashboard-decoders.js';
import { EmptyState } from '../../../components/primitives.js';
import {
  Legend,
  Plot,
  TooltipBox,
  activeNodeRadius,
  chartColors,
  chartMargin,
  gridProps,
  lineDot,
  lineStroke,
  nodeRadius,
  xAxisProps,
  yAxisProps,
} from '../chart-parts.js';
import { ChartCardActions, ChartTable } from '../controls.js';
import {
  describeCohort,
  everyBucket,
  formatCount,
  formatInstant,
  formatPercent,
} from '../dashboard-format.js';
import { PanelFrame } from '../panel-frame.js';
import { useDashboardPanel, type DashboardPanelContext } from '../use-dashboard-panel.js';
import styles from '../workflow-performance.module.css';

/**
 * A few semantic groups keep the chart readable; tooltips and the data table list every
 * outcome separately, so grouping never hides a count.
 */
const series = [
  { key: 'succeeded', label: 'Succeeded', color: chartColors.succeeded },
  { key: 'rejected', label: 'Rejected', color: chartColors.rejected },
  { key: 'held', label: 'Blocked or waiting', color: chartColors.held },
  { key: 'failed', label: 'Failed', color: chartColors.failed },
  { key: 'other', label: 'Not evaluated', color: chartColors.notEvaluated },
] as const;

interface Row {
  readonly from: string;
  readonly label: string;
  readonly partial: boolean;
  readonly runs: number;
  readonly evaluated: number;
  readonly excluded: number;
  readonly failures: number;
  readonly failureRate: number | null;
  readonly counts: Readonly<Record<(typeof series)[number]['key'], number>>;
  readonly bucket: DashboardOutcomeBucket;
}

const toRow = (bucket: DashboardOutcomeBucket): Row => {
  const o = bucket.outcomes;
  return {
    from: bucket.from,
    label: formatInstant(bucket.from),
    partial: bucket.partial,
    runs: bucket.runs,
    evaluated: bucket.evaluated,
    excluded: bucket.excluded,
    failures: bucket.failures,
    failureRate: bucket.failureRate,
    counts: {
      succeeded: o.Done + o.Integrated,
      rejected: o.Rejected,
      held: o.Blocked + o.Waiting,
      failed: o['Activity failed'] + o['Execution failed'],
      other: o.Active + o.Cancelled + o.Ambiguous + o.Other,
    },
    bucket,
  };
};

export default function OutcomesPanel({ context }: { readonly context: DashboardPanelContext }) {
  const state = useDashboardPanel('outcomes', context);
  const { data } = state;
  const [table, setTable] = useState(false);
  const rows = data?.buckets.map(toRow) ?? [];
  const empty = rows.every((row) => row.runs === 0);
  return (
    <PanelFrame
      title="Outcomes and reliability"
      framed
      actions={
        <ChartCardActions
          infoLabel="About outcomes and failure rate"
          info={
            <>
              <p>
                Failure rate is execution plus activity failures divided by evaluated runs: Done,
                Integrated, Rejected, Blocked, Waiting and failures. Active, cancelled, ambiguous
                and unrecognized runs are not evaluated and shown as Not evaluated.
              </p>
              <p>
                Gaps in the line are buckets with no evaluated runs, not zero. The newest bars can
                change as runs finish.
              </p>
            </>
          }
          showingTable={table}
          onShowingTable={setTable}
        />
      }
      {...(data === undefined ? {} : { cohort: describeCohort(data) })}
      state={state}
    >
      {empty ? (
        <EmptyState>No runs started in this window.</EmptyState>
      ) : table ? (
        <OutcomesTable rows={rows} />
      ) : (
        <OutcomesChart rows={rows} bucketMs={data?.window.bucketMs} />
      )}
    </PanelFrame>
  );
}

function OutcomesChart({
  rows,
  bucketMs,
}: {
  readonly rows: readonly Row[];
  readonly bucketMs: number | undefined;
}) {
  return (
    <figure className={styles.chart} aria-label="Run outcomes and failure rate over time">
      <figcaption>
        Runs started{bucketMs === undefined ? '' : ` · ${everyBucket(bucketMs)}`}
      </figcaption>
      <Plot height={260}>
        <ComposedChart data={rows} margin={chartMargin}>
          <CartesianGrid {...gridProps} />
          <XAxis {...xAxisProps} />
          <YAxis {...yAxisProps} yAxisId="runs" allowDecimals={false} />
          <YAxis
            {...yAxisProps}
            yAxisId="rate"
            orientation="right"
            domain={[0, 1]}
            ticks={[0, 0.5, 1]}
            tickFormatter={(value: number) => formatPercent(value)}
          />
          <Tooltip
            cursor={{ fill: 'var(--selection-bg)' }}
            content={({ active, payload }) =>
              active && payload?.[0] !== undefined ? (
                <CountTooltip row={payload[0].payload as Row} />
              ) : null
            }
          />
          {series.map((item) => (
            <Bar
              key={item.key}
              yAxisId="runs"
              stackId="outcomes"
              name={item.label}
              dataKey={(row: Row) => row.counts[item.key]}
              fill={item.color}
              isAnimationActive={false}
            />
          ))}
          {/* A thin panel-coloured halo keeps the line and nodes readable over bars of the same colour. */}
          <Line
            yAxisId="rate"
            type="linear"
            dataKey="failureRate"
            stroke="var(--surface-panel)"
            strokeWidth={lineStroke + 2.5}
            dot={{ r: nodeRadius + 1.5, strokeWidth: 0, fill: 'var(--surface-panel)' }}
            activeDot={false}
            connectNulls={false}
            legendType="none"
            tooltipType="none"
            isAnimationActive={false}
          />
          <Line
            yAxisId="rate"
            type="linear"
            dataKey="failureRate"
            name="Failure rate"
            stroke={chartColors.failed}
            strokeWidth={lineStroke}
            dot={lineDot(chartColors.failed)}
            activeDot={{ r: activeNodeRadius }}
            connectNulls={false}
            isAnimationActive={false}
          />
        </ComposedChart>
      </Plot>
      <Legend
        items={[
          ...series.map(({ label, color }) => ({ label, color })),
          { label: 'Failure rate (right axis)', color: chartColors.failed },
        ]}
      />
    </figure>
  );
}

function OutcomesTable({ rows }: { readonly rows: readonly Row[] }) {
  return (
    <ChartTable
      caption="Outcomes by time bucket"
      rows={rows}
      rowKey={(row) => row.from}
      columns={[
        {
          id: 'bucket',
          label: 'Bucket start',
          render: (row) => `${row.label}${row.partial ? ' (partial)' : ''}`,
        },
        { id: 'runs', label: 'Runs', numeric: true, render: (row) => formatCount(row.runs) },
        {
          id: 'rate',
          label: 'Failure rate',
          numeric: true,
          render: (row) =>
            `${formatPercent(row.failureRate)}${row.evaluated > 0 ? ` (${row.failures}/${row.evaluated})` : ''}`,
        },
        ...(dashboardOutcomes as readonly DashboardOutcome[]).map((outcome) => ({
          id: outcome,
          label: outcome,
          numeric: true,
          render: (row: Row) => formatCount(row.bucket.outcomes[outcome]),
        })),
        {
          id: 'evaluated',
          label: 'Evaluated',
          numeric: true,
          render: (row) => formatCount(row.evaluated),
        },
        {
          id: 'excluded',
          label: 'Not evaluated',
          numeric: true,
          render: (row) => formatCount(row.excluded),
        },
      ]}
    />
  );
}

function CountTooltip({ row }: { readonly row: Row }) {
  const outcomes = Object.entries(row.bucket.outcomes).filter(([, count]) => count > 0);
  return (
    <TooltipBox
      title={`${row.label}${row.partial ? ' (partial bucket)' : ''}`}
      lines={[
        `${formatCount(row.runs)} runs started`,
        ...outcomes.map(([name, count]) => `${name}: ${formatCount(count)}`),
        row.evaluated === 0
          ? 'Failure rate: no evaluated runs'
          : `Failure rate: ${formatPercent(row.failureRate)} (${formatCount(row.failures)} of ${formatCount(row.evaluated)} evaluated)`,
      ]}
    />
  );
}
