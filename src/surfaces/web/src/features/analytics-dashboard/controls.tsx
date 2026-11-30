import { faCircleInfo, faTable } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon, type FontAwesomeIconProps } from '@fortawesome/react-fontawesome';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import type { DashboardResourceMetric } from '../../../../api/contracts/analytics-dashboard.js';
import styles from './workflow-performance.module.css';

/** A small set of mutually exclusive choices as one compact control (native radios). */
export function SegmentedControl<Value extends string>({
  label,
  value,
  options,
  onChange,
  compact = false,
}: {
  readonly label: string;
  readonly value: Value;
  readonly options: readonly { readonly value: Value; readonly label: string }[];
  readonly onChange: (value: Value) => void;
  /** Panel-header use: the label stays for assistive technology but is not shown. */
  readonly compact?: boolean;
}) {
  const name = useId();
  return (
    <fieldset className={styles.segmented}>
      <legend className={compact ? styles.srOnly : styles.segmentedLabel}>{label}</legend>
      <div className={styles.segments}>
        {options.map((option) => (
          <label key={option.value} className={styles.segment}>
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={option.value === value}
              onChange={() => onChange(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * Secondary content in a floating card, opened from a quiet trigger. It overlays the page, so
 * opening it never moves other content. Closes on outside press and Escape.
 */
export function Popover({
  label,
  icon,
  text,
  attention = false,
  children,
}: {
  readonly label: string;
  readonly icon?: FontAwesomeIconProps['icon'];
  /** Visible trigger text; the icon alone suffices for tooltips. */
  readonly text?: string;
  /** Tints the trigger so something worth reading inside is not hidden entirely. */
  readonly attention?: boolean;
  readonly children: ReactNode;
}) {
  const reference = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: Event) => {
      const element = reference.current;
      if (element?.open === true && !element.contains(event.target as Node)) element.open = false;
    };
    const escape = (event: KeyboardEvent) => {
      const element = reference.current;
      if (event.key !== 'Escape' || element?.open !== true) return;
      element.open = false;
      element.querySelector('summary')?.focus();
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', escape);
    };
  }, []);
  return (
    <details
      ref={reference}
      className={attention ? `${styles.popover} ${styles.attention}` : styles.popover}
    >
      <summary aria-label={label} title={label}>
        {icon !== undefined && <FontAwesomeIcon icon={icon} />}
        {text}
      </summary>
      <div className={styles.popoverBody}>{children}</div>
    </details>
  );
}

/** Explanation behind an info icon, so charts stay free of prose. */
export const InfoTip = ({
  label,
  attention,
  children,
}: {
  readonly label: string;
  readonly attention?: boolean;
  readonly children: ReactNode;
}) => (
  <Popover label={label} icon={faCircleInfo} attention={attention === true}>
    {children}
  </Popover>
);

/** Switches a card between its chart and the same data as a table, without changing its size. */
export function TableToggle({
  showing,
  onChange,
}: {
  readonly showing: boolean;
  readonly onChange: (showing: boolean) => void;
}) {
  return (
    <button
      type="button"
      className={styles.iconButton}
      aria-pressed={showing}
      aria-label="Show data table"
      title={showing ? 'Show chart' : 'Show data table'}
      onClick={() => onChange(!showing)}
    >
      <FontAwesomeIcon icon={faTable} />
    </button>
  );
}

/** The measure shared by the resource trend and the stages table; each card repeats it, bound. */
export function MeasureControl({
  value,
  options,
  onChange,
}: {
  readonly value: DashboardResourceMetric;
  readonly options: readonly { readonly value: DashboardResourceMetric; readonly label: string }[];
  readonly onChange: (value: DashboardResourceMetric) => void;
}) {
  return (
    <SegmentedControl compact label="Measure" value={value} options={options} onChange={onChange} />
  );
}

export interface TableColumn<Row> {
  readonly id: string;
  readonly label: string;
  readonly numeric?: boolean;
  readonly render: (row: Row) => ReactNode;
}

/**
 * A flat, scrollable data table for a chart's own numbers. It stays a real table at every width
 * (shared lists switch to bordered rows when narrow, which would nest borders inside a card).
 */
export function ChartTable<Row>({
  caption,
  rows,
  rowKey,
  columns,
}: {
  readonly caption: string;
  readonly rows: readonly Row[];
  readonly rowKey: (row: Row) => string;
  readonly columns: readonly TableColumn<Row>[];
}) {
  return (
    <div className={styles.dataView}>
      <table className={styles.chartTable}>
        <caption className={styles.srOnly}>{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.id} scope="col" className={column.numeric ? styles.numeric : ''}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)}>
              {columns.map((column) => (
                <td key={column.id} className={column.numeric ? styles.numeric : ''}>
                  {column.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The standard top-right pair for a chart card: an info popover and the chart/table toggle. */
export function ChartCardActions({
  infoLabel,
  info,
  attention,
  showingTable,
  onShowingTable,
}: {
  readonly infoLabel: string;
  readonly info: ReactNode;
  readonly attention?: boolean;
  readonly showingTable: boolean;
  readonly onShowingTable: (showing: boolean) => void;
}) {
  return (
    <>
      <InfoTip label={infoLabel} attention={attention === true}>
        {info}
      </InfoTip>
      <TableToggle showing={showingTable} onChange={onShowingTable} />
    </>
  );
}
