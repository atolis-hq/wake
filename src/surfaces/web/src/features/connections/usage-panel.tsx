import { useEffect, useState } from 'react';
import {
  RunnerUsageReasonValue,
  RunnerUsageStateValue,
} from '../../../../api/contracts/runner-usage.js';
import type { RunnerUsageView } from '../../api/usage-decoders.js';
import styles from './connections.module.css';

const reasonCopy = {
  [RunnerUsageReasonValue.NotConnected]: 'Usage not available: not connected.',
  [RunnerUsageReasonValue.Expired]: 'Login expired. Reconnect to see usage.',
  [RunnerUsageReasonValue.Rejected]: 'Login rejected by the provider. Reconnect to see usage.',
  [RunnerUsageReasonValue.RateLimited]: 'Provider is rate-limiting usage requests.',
  [RunnerUsageReasonValue.Unsupported]: 'Usage not available for this tool.',
  [RunnerUsageReasonValue.Unavailable]: 'Usage not available right now.',
};

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const clampPercent = (value: number) => Math.min(100, Math.max(0, value));

/** Colour steps on how close the limit is, not on a fixed palette per series. */
const tone = (percent: number) => (percent >= 90 ? 'bad' : percent >= 75 ? 'warning' : 'good');

export function relativeTime(iso: string, now: number) {
  const remaining = new Date(iso).getTime() - now;
  if (remaining <= 0) return 'reset due';
  const minutes = Math.round(remaining / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${rest}m`;
  return `${rest}m`;
}

function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function Reset({ at }: { readonly at: string }) {
  const now = useNow();
  const left = relativeTime(at, now);
  return (
    <span className={styles.usageReset}>
      {left === 'reset due' ? left : `resets in ${left}`} · <time dateTime={at}>{when(at)}</time>
    </span>
  );
}

function UsageBar({
  label,
  percent,
  valueText,
  note,
  resetsAt,
}: {
  readonly label: string;
  readonly percent: number;
  readonly valueText: string;
  readonly note?: string;
  readonly resetsAt?: string | undefined;
}) {
  const clamped = Math.round(clampPercent(percent));
  return (
    <div className={styles.usageRow}>
      <div className={styles.usageHeading}>
        <span>{label}</span>
        <span>{valueText}</span>
      </div>
      <div
        className={styles.usageTrack}
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={clamped}
        aria-valuetext={valueText}
      >
        <div
          className={styles.usageFill}
          data-tone={tone(clamped)}
          style={{ width: `${clamped}%` }}
        />
      </div>
      {note && <span className={styles.usageReset}>{note}</span>}
      {resetsAt && <Reset at={resetsAt} />}
    </div>
  );
}

const amount = (value: number | undefined, unit: string) =>
  value === undefined
    ? undefined
    : unit === 'USD'
      ? `$${value.toFixed(2)}`
      : `${value.toLocaleString()} ${unit}`;

export function UsagePanel({ usage }: { readonly usage: RunnerUsageView }) {
  if (usage.state === RunnerUsageStateValue.Unavailable)
    return (
      <p className={styles.managed} data-usage-state={usage.reason}>
        {reasonCopy[usage.reason]}
        {usage.until && (
          <>
            {' '}
            {usage.reason === RunnerUsageReasonValue.RateLimited ? 'Retry after' : 'Expired'}{' '}
            <time dateTime={usage.until}>{when(usage.until)}</time>.
          </>
        )}
      </p>
    );
  return (
    <section className={styles.usage} aria-label="Usage" data-usage-state={usage.state}>
      {usage.plan && <p className={styles.usagePlan}>Plan: {usage.plan}</p>}
      {usage.windows.map((item) => (
        <UsageBar
          key={item.label}
          label={item.label}
          percent={item.percentUsed}
          valueText={`${Math.round(item.percentUsed)}% used`}
          resetsAt={item.resetsAt}
        />
      ))}
      {usage.balances.map((item) => {
        const limit =
          item.limit ??
          (item.used !== undefined && item.remaining !== undefined
            ? item.used + item.remaining
            : undefined);
        const used =
          item.used ??
          (limit !== undefined && item.remaining !== undefined
            ? Math.max(0, limit - item.remaining)
            : undefined);
        const text = [
          used !== undefined && `${amount(used, item.unit)} used`,
          item.remaining !== undefined && `${amount(item.remaining, item.unit)} remaining`,
          item.limit !== undefined && `of ${amount(item.limit, item.unit)}`,
        ]
          .filter(Boolean)
          .join(', ');
        // A bar needs a known denominator; otherwise show the figures alone.
        return limit !== undefined && limit > 0 && used !== undefined ? (
          <UsageBar
            key={item.label}
            label={item.label}
            percent={(used / limit) * 100}
            valueText={`${Math.round((used / limit) * 100)}% used`}
            note={text}
            resetsAt={item.resetsAt}
          />
        ) : (
          <div key={item.label} className={styles.usageRow}>
            <div className={styles.usageHeading}>
              <span>{item.label}</span>
              <span>{text}</span>
            </div>
            {item.resetsAt && <Reset at={item.resetsAt} />}
          </div>
        );
      })}
      {usage.details.map((item) => (
        <div key={item.label} className={styles.usageRow}>
          <div className={styles.usageHeading}>
            <span>{item.label}</span>
            <span>{item.value}</span>
          </div>
        </div>
      ))}
    </section>
  );
}
