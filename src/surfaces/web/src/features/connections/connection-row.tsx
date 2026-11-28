import { faLink } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { ConnectionStatusValue } from '../../../../api/contracts/connections.js';
import type { ConnectionView } from '../../api/connection-decoders.js';
import type { RunnerUsageView } from '../../api/usage-decoders.js';
import { Button, StatusBadge } from '../../components/primitives.js';
import styles from './connections.module.css';
import { isSetupRunning, SetupPanel } from './setup-panel.js';
import { UsagePanel } from './usage-panel.js';

const statusLabels = {
  [ConnectionStatusValue.Unknown]: 'Not checked',
  [ConnectionStatusValue.Missing]: 'Not installed',
  [ConnectionStatusValue.Unauthenticated]: 'Sign-in required',
  [ConnectionStatusValue.Authenticated]: 'Connected',
};

export type ConnectionAction =
  | { readonly id: string; readonly action: 'check' | 'connect' | 'cancel' }
  | { readonly id: string; readonly action: 'submit'; readonly value: string };

export function ConnectionRow({
  connection,
  pending,
  command,
  usage,
}: {
  readonly usage?: RunnerUsageView | undefined;
  readonly connection: ConnectionView;
  readonly pending: boolean;
  readonly command: (input: ConnectionAction) => void;
}) {
  const running = isSetupRunning(connection.session?.phase);
  const connected = connection.check.status === ConnectionStatusValue.Authenticated;
  const disabled = pending || running;
  return (
    <li className={styles.connection}>
      <div className={styles.row}>
        <div className={styles.provider}>
          <span className={styles.icon}>
            <FontAwesomeIcon icon={faLink} />
          </span>
          <div>
            <h3>{connection.label}</h3>
            <p>{connection.environment}</p>
          </div>
        </div>
        <dl className={styles.field}>
          <dt>Account</dt>
          <dd>
            {connection.check.account ? (
              <strong>{connection.check.account}</strong>
            ) : (
              <span className={styles.muted}>
                {connected ? 'Not reported by tool' : 'Not verified yet'}
              </span>
            )}
          </dd>
        </dl>
        <dl className={styles.field}>
          <dt>Status</dt>
          <dd>
            <StatusBadge tone={running ? 'warning' : connected ? 'good' : 'neutral'}>
              {running ? 'Setting up' : statusLabels[connection.check.status]}
            </StatusBadge>
          </dd>
        </dl>
        {running ? (
          <p className={styles.rowHint}>
            Complete sign-in below <span aria-hidden="true">↓</span>
          </p>
        ) : (
          <div className={styles.actions} aria-label={`${connection.label} actions`}>
            <Button
              variant="secondary"
              disabled={disabled}
              onClick={() => command({ id: connection.id, action: 'check' })}
            >
              Check connection
            </Button>
            <Button
              className={connected ? undefined : styles.connectButton}
              disabled={disabled || !connection.canConnect}
              onClick={() => command({ id: connection.id, action: 'connect' })}
            >
              {connected ? 'Reconnect' : 'Connect'}
            </Button>
          </div>
        )}
      </div>
      {connection.setupDetail && <p className={styles.managed}>{connection.setupDetail}</p>}
      {usage && <UsagePanel usage={usage} />}
      {connection.session && (
        <SetupPanel
          key={connection.session.id}
          session={connection.session}
          label={connection.label}
          pending={pending}
          cancel={() => command({ id: connection.session!.id, action: 'cancel' })}
          submitCode={(value) => command({ id: connection.session!.id, action: 'submit', value })}
        />
      )}
      <details className={styles.details}>
        <summary>Connection details</summary>
        <p>{connection.check.detail}</p>
        {connection.check.status !== ConnectionStatusValue.Unknown && (
          <p>
            Last checked:{' '}
            <time dateTime={connection.check.checkedAt}>
              {new Date(connection.check.checkedAt).toLocaleString()}
            </time>
          </p>
        )}
        {connection.recoveryDetail && <p>{connection.recoveryDetail}</p>}
      </details>
    </li>
  );
}
