import type { ReactElement } from 'react';
import { ResponsiveContainer } from 'recharts';
import styles from './workflow-performance.module.css';

export const chartHeight = 220;
export const yAxisWidth = 44;
export const chartMargin = { top: 8, right: 12, bottom: 0, left: 0 } as const;

/**
 * Responsive frame. `initialDimension` renders the first frame at a plausible size, so a
 * chart is present before the container has been measured (and in jsdom).
 */
export function Plot({
  height = chartHeight,
  children,
}: {
  height?: number;
  children: ReactElement;
}) {
  return (
    <div className={styles.plot}>
      <ResponsiveContainer width="100%" height={height} initialDimension={{ width: 640, height }}>
        {children}
      </ResponsiveContainer>
    </div>
  );
}

export function Legend({
  items,
}: {
  readonly items: readonly { readonly label: string; readonly color: string }[];
}) {
  return (
    <ul className={styles.legend} aria-label="Legend">
      {items.map((item) => (
        <li key={item.label}>
          <span className={styles.swatch} style={{ background: item.color }} aria-hidden="true" />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

export function TooltipBox({
  title,
  lines,
}: {
  readonly title: string;
  readonly lines: readonly string[];
}) {
  return (
    <div className={styles.tooltip}>
      <strong>{title}</strong>
      {lines.map((line) => (
        <span key={line}>{line}</span>
      ))}
    </div>
  );
}

/** Shared axis and grid props: tiny muted labels, no axis or tick lines, a few faint rules. */
export const axisTick = { fontSize: 11, fill: 'var(--ink-muted)' } as const;
export const gridProps = {
  vertical: false,
  stroke: 'var(--border)',
  strokeOpacity: 0.5,
} as const;
export const xAxisProps = {
  dataKey: 'label',
  tickLine: false,
  axisLine: false,
  minTickGap: 40,
  tickMargin: 8,
  tick: axisTick,
} as const;
export const yAxisProps = {
  width: yAxisWidth,
  tickLine: false,
  axisLine: false,
  tickCount: 4,
  tick: axisTick,
} as const;

/** Softens a Wake token toward the panel surface so colours sit quietly on the dark theme. */
const soften = (token: string, percent: number) =>
  `color-mix(in srgb, var(${token}) ${percent}%, var(--surface-panel))`;

/**
 * One chart palette built from Wake tokens: the brand mint leads, the rest are calm tints of the
 * semantic colours. The failure line deliberately reuses the Failed bar colour.
 */
export const chartColors = {
  succeeded: soften('--accent', 60),
  rejected: soften('--cond-scheduled-fg', 58),
  held: soften('--warning', 62),
  failed: soften('--bad', 78),
  notEvaluated: 'var(--border-strong)',
  trend: soften('--accent', 85),
} as const;

/** Every line in the dashboard shares one weight and node size. */
export const lineStroke = 1.5;
export const nodeRadius = 2;
export const activeNodeRadius = 4;
export const lineDot = (color: string) => ({ r: nodeRadius, strokeWidth: 0, fill: color });
