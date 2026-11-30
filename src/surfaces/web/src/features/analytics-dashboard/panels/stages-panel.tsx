import type {
  DashboardResourceMetric,
  DashboardStageRow,
} from '../../../../../api/contracts/analytics-dashboard.js';
import { dashboardResources } from '../../../api/dashboard-decoders.js';
import { EmptyState } from '../../../components/primitives.js';
import { DataList, RowSubtitle } from '../../../components/ui/index.js';
import { MeasureControl } from '../controls.js';
import {
  describeCohort,
  formatCount,
  formatDuration,
  formatPercent,
  formatResource,
  partialCountersLabel,
  recognizedOutcomes,
  resourceLabels,
} from '../dashboard-format.js';
import { PanelFrame } from '../panel-frame.js';
import { useDashboardPanel, type DashboardPanelContext } from '../use-dashboard-panel.js';
import styles from '../workflow-performance.module.css';

/** "7 of 12 runs", plus the shared partial-counters note for tokens. */
const coverageNote = (row: DashboardStageRow, metric: DashboardResourceMetric) =>
  `${coverage(row[metric])} runs${metric === 'tokens' && row.tokens.partialCount > 0 ? ` · ${partialCountersLabel}` : ''}`;

const coverage = (m: { contributingCount: number; eligibleCount: number }) =>
  `${formatCount(m.contributingCount)} of ${formatCount(m.eligibleCount)}`;

export default function StagesPanel({ context }: { readonly context: DashboardPanelContext }) {
  const state = useDashboardPanel('stages', context);
  const { data } = state;
  const metric: DashboardResourceMetric = data?.filters.resource ?? context.settings.resource;
  // Most runs first, then a stable key order, so the table does not reshuffle between loads.
  const rows = [...(data?.stages ?? [])].sort(
    (a, b) => b.runs - a.runs || a.key.localeCompare(b.key),
  );
  const unit = resourceLabels[metric];
  return (
    <PanelFrame
      title="Stages and activities"
      framed
      controls={
        <MeasureControl
          value={context.settings.resource}
          options={dashboardResources.map((id) => ({ value: id, label: resourceLabels[id] }))}
          onChange={context.setResource}
        />
      }
      state={state}
      {...(data === undefined ? {} : { cohort: describeCohort(data) })}
    >
      {rows.length === 0 ? (
        <EmptyState>No runs started in this window.</EmptyState>
      ) : (
        <div className={styles.tableHost}>
          <DataList
            caption="Runs by stage and activity"
            rows={rows}
            rowKey={(row) => row.key}
            columns={[
              {
                id: 'stage',
                label: 'Stage',
                priority: 'primary',
                render: (row: DashboardStageRow) => (
                  <>
                    {row.stage ?? 'No stage'}
                    <RowSubtitle>
                      {row.workflow ?? 'Unknown workflow'} · {row.activity}
                    </RowSubtitle>
                  </>
                ),
              },
              {
                id: 'runs',
                label: 'Runs',
                priority: 'primary',
                numeric: true,
                render: (row) => `${formatCount(row.runs)} (${formatPercent(row.runShare)})`,
              },
              {
                id: 'failure',
                label: 'Failure rate',
                priority: 'primary',
                numeric: true,
                render: (row) =>
                  `${formatPercent(row.failureRate)}${row.evaluated > 0 ? ` (${row.failures}/${row.evaluated})` : ''}`,
              },
              ...(metric === 'duration'
                ? []
                : [
                    {
                      id: 'total',
                      label: `${unit} total`,
                      priority: 'secondary' as const,
                      numeric: true,
                      render: (row: DashboardStageRow) => (
                        <>
                          {formatResource(metric, row[metric].total)}
                          <RowSubtitle>{coverageNote(row, metric)}</RowSubtitle>
                        </>
                      ),
                    },
                    {
                      id: 'mean',
                      label: `Mean / run`,
                      priority: 'detail' as const,
                      render: (row: DashboardStageRow) => formatResource(metric, row[metric].mean),
                    },
                  ]),
              {
                id: 'median',
                label: 'Median duration',
                priority: 'secondary',
                numeric: true,
                render: (row) => (
                  <>
                    {formatDuration(row.duration.median)}
                    <RowSubtitle>{coverage(row.duration)} runs</RowSubtitle>
                  </>
                ),
              },
              ...(metric === 'duration'
                ? [
                    {
                      id: 'meanDuration',
                      label: 'Mean duration',
                      priority: 'detail' as const,
                      render: (row: DashboardStageRow) => formatDuration(row.duration.mean),
                    },
                    {
                      id: 'totalDuration',
                      label: 'Total run effort',
                      priority: 'secondary' as const,
                      numeric: true,
                      render: (row: DashboardStageRow) => formatDuration(row.duration.total),
                    },
                  ]
                : [
                    {
                      id: 'meanDuration',
                      label: 'Mean duration',
                      priority: 'detail' as const,
                      render: (row: DashboardStageRow) => formatDuration(row.duration.mean),
                    },
                    {
                      id: 'totalDuration',
                      label: 'Total run effort',
                      priority: 'detail' as const,
                      render: (row: DashboardStageRow) => formatDuration(row.duration.total),
                    },
                  ]),
              {
                id: 'rejection',
                label: 'Rejection rate',
                priority: 'detail',
                render: (row) =>
                  `${formatPercent(row.rejectionRate)}${recognizedOutcomes(row) > 0 ? ` (${row.outcomes.Rejected}/${recognizedOutcomes(row)})` : ''}`,
              },
              {
                id: 'blocked',
                label: 'Blocked + Waiting',
                priority: 'detail',
                render: (row) => formatCount(row.outcomes.Blocked + row.outcomes.Waiting),
              },
              {
                id: 'p90',
                label: 'p90 duration',
                priority: 'detail',
                render: (row) => formatDuration(row.duration.p90),
              },
              ...(metric === 'tokens'
                ? [
                    {
                      id: 'partialRuns',
                      label: 'Runs with partial token counters',
                      priority: 'detail' as const,
                      render: (row: DashboardStageRow) => formatCount(row.tokens.partialCount),
                    },
                  ]
                : []),
              {
                id: 'outcomes',
                label: 'Outcomes',
                priority: 'detail',
                render: (row) =>
                  Object.entries(row.outcomes)
                    .filter(([, count]) => count > 0)
                    .map(([name, count]) => `${name} ${formatCount(count)}`)
                    .join(', ') || 'None',
              },
            ]}
          />
        </div>
      )}
    </PanelFrame>
  );
}
