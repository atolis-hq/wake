import { Fragment } from 'react';
import type { DashboardSummary } from '../../../../../api/contracts/analytics-dashboard.js';
import { StatRow } from '../../../components/ui/index.js';
import { Popover } from '../controls.js';
import {
  describeCohort,
  describeCoverage,
  formatCount,
  formatDuration,
  formatPercent,
  recognizedOutcomes,
} from '../dashboard-format.js';
import { PanelFrame } from '../panel-frame.js';
import { useDashboardPanel, type DashboardPanelContext } from '../use-dashboard-panel.js';
import styles from '../workflow-performance.module.css';

const smallSample = 20;

export default function SummaryPanel({ context }: { readonly context: DashboardPanelContext }) {
  const state = useDashboardPanel('summary', context);
  const { data } = state;
  const summary = data?.summary;
  return (
    <PanelFrame
      title="Summary"
      hideTitle
      state={state}
      {...(data === undefined ? {} : { cohort: describeCohort(data) })}
    >
      {summary !== undefined && (
        <>
          <StatRow
            stats={[
              { label: 'Runs started', value: formatCount(summary.runs) },
              { label: 'Failure rate', value: formatPercent(summary.failureRate) },
              {
                label: 'Blocked + Waiting',
                value: formatCount(summary.outcomes.Blocked + summary.outcomes.Waiting),
              },
              { label: 'Median run duration', value: formatDuration(summary.duration.median) },
            ]}
          />
          <div className={styles.kpiFooter}>
            <span className={styles.measureNote}>
              {summary.runs === 0
                ? 'No runs started in this window.'
                : summary.evaluated < smallSample
                  ? `Small sample: ${formatCount(summary.evaluated)} evaluated runs.`
                  : ''}
            </span>
            <Popover label="More statistics" text="More statistics">
              <dl className={styles.statList}>
                {statistics(summary).map((row) => (
                  <Fragment key={row.label}>
                    <dt>{row.label}</dt>
                    <dd>{row.value}</dd>
                  </Fragment>
                ))}
              </dl>
              <p className={styles.measureNote}>
                {formatCount(summary.excluded)} runs not evaluated: Active{' '}
                {formatCount(summary.outcomes.Active)}, Cancelled{' '}
                {formatCount(summary.outcomes.Cancelled)}, Ambiguous{' '}
                {formatCount(summary.outcomes.Ambiguous)}, Other{' '}
                {formatCount(summary.outcomes.Other)}. Duration:{' '}
                {describeCoverage('duration', summary.duration)}.
              </p>
            </Popover>
          </div>
        </>
      )}
    </PanelFrame>
  );
}

function statistics(summary: DashboardSummary) {
  return [
    { label: 'Success rate (Done + Integrated)', value: formatPercent(summary.successRate) },
    { label: 'Strict Done rate', value: formatPercent(summary.strictDoneRate) },
    {
      label: 'Rejection rate',
      value: `${formatPercent(summary.rejectionRate)}${recognizedOutcomes(summary) > 0 ? ` (${summary.outcomes.Rejected}/${recognizedOutcomes(summary)})` : ''}`,
    },
    { label: 'Evaluated runs', value: formatCount(summary.evaluated) },
    { label: 'Mean run duration', value: formatDuration(summary.duration.mean) },
    { label: 'Median run duration', value: formatDuration(summary.duration.median) },
    { label: 'p90 run duration', value: formatDuration(summary.duration.p90) },
  ];
}
