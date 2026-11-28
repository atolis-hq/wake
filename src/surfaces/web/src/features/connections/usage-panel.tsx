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

const when = (iso: string) => new Date(iso).toLocaleString();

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
    <section className={styles.managed} aria-label="Usage" data-usage-state={usage.state}>
      {usage.plan && <p>Plan: {usage.plan}</p>}
      <ul>
        {usage.windows.map((item) => (
          <li key={item.label}>
            {item.label}: {Math.round(item.percentUsed)}% used
            {item.resetsAt && (
              <>
                , resets <time dateTime={item.resetsAt}>{when(item.resetsAt)}</time>
              </>
            )}
          </li>
        ))}
        {usage.balances.map((item) => (
          <li key={item.label}>
            {item.label}:{' '}
            {[
              item.used !== undefined && `${amount(item.used, item.unit)} used`,
              item.remaining !== undefined && `${amount(item.remaining, item.unit)} remaining`,
              item.limit !== undefined && `of ${amount(item.limit, item.unit)}`,
            ]
              .filter(Boolean)
              .join(', ')}
            {item.resetsAt && (
              <>
                , resets <time dateTime={item.resetsAt}>{when(item.resetsAt)}</time>
              </>
            )}
          </li>
        ))}
        {usage.details.map((item) => (
          <li key={item.label}>
            {item.label}: {item.value}
          </li>
        ))}
      </ul>
    </section>
  );
}
