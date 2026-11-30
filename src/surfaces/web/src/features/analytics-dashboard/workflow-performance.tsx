import { faRotate } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useIsFetching } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import type {
  DashboardResolution,
  DashboardWindowId,
} from '../../../../api/contracts/analytics-dashboard.js';
import {
  DashboardResolutionValue,
  DashboardWindowValue,
} from '../../../../api/contracts/transport-values.js';
import { dashboardResolutions, dashboardWindows } from '../../api/dashboard-decoders.js';
import { PageHeader } from '../../components/primitives.js';
import { BackLink, FieldRow, SelectField } from '../../components/ui/index.js';
import { SegmentedControl } from './controls.js';
import { allWorkflowsLabel, browserZone, formatInstant, windowLabels } from './dashboard-format.js';
import {
  captureTo,
  defaultWindow,
  param,
  readStoredPreferences,
  resolveSettings,
  writeStoredPreferences,
  type StoredPreferences,
} from './dashboard-state.js';
import { LazyPanel } from './panel-frame.js';
import type { DashboardPanelContext } from './use-dashboard-panel.js';
import styles from './workflow-performance.module.css';

const windowHours: Readonly<Record<DashboardWindowId, number>> = {
  [DashboardWindowValue.Day]: 24,
  [DashboardWindowValue.Week]: 168,
  [DashboardWindowValue.Month]: 720,
};
const resolutionLabels: Readonly<Record<DashboardResolution, string>> = {
  [DashboardResolutionValue.Auto]: 'Auto',
  [DashboardResolutionValue.Detailed]: 'Detailed',
};

const loadSummary = () => import('./panels/summary-panel.js');
const loadOutcomes = () => import('./panels/outcomes-panel.js');
const loadResources = () => import('./panels/resources-panel.js');
const loadStages = () => import('./panels/stages-panel.js');

const storage = () => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

/** Review preview of the proposed Workflow performance dashboard; reads the maintained API. */
export function WorkflowPerformancePreview({ now = () => new Date() }: { now?: () => Date }) {
  const [search, setSearch] = useSearchParams();
  const [stored, setStored] = useState<StoredPreferences>(() => readStoredPreferences(storage()));
  const settings = resolveSettings(search, stored);
  // One captured instant per refresh keeps every panel and control change on the same bounds.
  const [to, setTo] = useState(() => captureTo(now()));
  const [meta, setMeta] = useState<{ workflows: readonly string[]; asOf: string }>();
  const names = meta?.workflows ?? [];
  const onMeta = useCallback(
    (next: { readonly workflows: readonly string[]; readonly asOf: string }) =>
      setMeta((current) =>
        current !== undefined &&
        current.asOf >= next.asOf &&
        current.workflows.length === next.workflows.length &&
        current.workflows.every((name, i) => name === next.workflows[i])
          ? current
          : { workflows: next.workflows, asOf: next.asOf },
      ),
    [],
  );
  const refreshing = useIsFetching({ queryKey: ['observability', 'dashboard', 'workflows'] }) > 0;

  const setParam = (key: string, value: string | undefined) =>
    setSearch(
      (current) => {
        const next = new URLSearchParams(current);
        if (value === undefined) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  const savePreference = (
    next: StoredPreferences,
    clear: typeof param.resource | typeof param.resolution,
  ) => {
    const merged = { ...stored, ...next };
    setStored(merged);
    writeStoredPreferences(storage(), merged);
    // A saved choice replaces any explicit URL override of the same setting.
    setParam(clear, undefined);
  };

  // The selected workflow stays an option even if the window has no runs for it.
  const workflowOptions = useMemo(
    () =>
      settings.workflow === undefined || names.includes(settings.workflow)
        ? names
        : [settings.workflow, ...names],
    [names, settings.workflow],
  );
  const context: DashboardPanelContext = {
    settings,
    setResource: (resource) => savePreference({ resource }, param.resource),
    to,
    onMeta,
  };
  const hours = windowHours[settings.window];

  return (
    <div className={styles.page}>
      <div className={styles.headerBlock}>
        <BackLink to="/observability">Analytics</BackLink>
        <PageHeader
          title="Workflow performance"
          actions={
            <div className={styles.headerControls}>
              <SegmentedControl
                label="Time window"
                value={settings.window}
                options={dashboardWindows.map((id) => ({ value: id, label: windowLabels[id] }))}
                onChange={(id) => setParam(param.window, id === defaultWindow ? undefined : id)}
              />
              <SegmentedControl
                label="Resolution"
                value={settings.resolution}
                options={dashboardResolutions.map((id) => ({
                  value: id,
                  label: resolutionLabels[id],
                }))}
                onChange={(resolution) => savePreference({ resolution }, param.resolution)}
              />
              <button
                type="button"
                className={styles.refresh}
                aria-label="Refresh"
                title="Refresh"
                onClick={() => setTo(captureTo(now()))}
              >
                <FontAwesomeIcon icon={faRotate} spin={refreshing} />
              </button>
            </div>
          }
        />
      </div>
      <div className={styles.filterBar}>
        <FieldRow>
          <SelectField
            label="Executing workflow"
            value={settings.workflow ?? ''}
            onChange={(event) =>
              setParam(param.workflow, event.target.value === '' ? undefined : event.target.value)
            }
          >
            <option value="">{allWorkflowsLabel}</option>
            {workflowOptions.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </SelectField>
        </FieldRow>
        <p className={styles.status} role="status">
          {hours} hours to {formatInstant(to)} ({browserZone()})
          {meta === undefined ? '' : ` · Data updated ${formatInstant(meta.asOf)}`}
          {refreshing ? ' · Updating…' : ''}
        </p>
      </div>
      <LazyPanel title="Summary" load={loadSummary} props={{ context }} />
      <div className={styles.cardsHost}>
        <div className={styles.cards}>
          <LazyPanel
            title="Outcomes and reliability"
            framed
            load={loadOutcomes}
            props={{ context }}
          />
          <LazyPanel title="Resource trend" framed load={loadResources} props={{ context }} />
        </div>
      </div>
      <LazyPanel title="Stages and activities" framed load={loadStages} props={{ context }} />
      <details className={styles.footerToggle}>
        <summary>How these figures are defined</summary>
        <div className={styles.methodology}>
          <p>
            The window is a rolling number of hours ending at the instant captured when the page
            loaded or was last refreshed, and includes today. Runs are counted by the time they
            started, with their latest outcome; a run that starts before the window is not counted
            when it finishes inside it. Times show in your browser time zone and buckets are aligned
            to UTC.
          </p>
          <p>
            Evaluated runs are Done, Integrated, Execution failed, Activity failed, Rejected,
            Blocked and Waiting. Failure rate is execution plus activity failures over evaluated
            runs. Success rate is Done plus Integrated over evaluated runs; strict Done rate counts
            Done only. Rejection rate is Rejected over evaluated runs that produced an activity
            outcome, so execution failures are not in its denominator. Active, cancelled, ambiguous
            and unrecognized runs are excluded from every rate and shown separately.
          </p>
          <p>
            A missing measurement is never counted as zero; a recorded zero is. Every measurement
            reports how many eligible runs contributed. USD is provider-reported cost only, so a
            partial total is a known subtotal and not a complete bill. Duration is the time from
            preparation start to finish for terminal runs. The executing workflow can differ from
            the workflow that delivered the work item.
          </p>
        </div>
      </details>
    </div>
  );
}
