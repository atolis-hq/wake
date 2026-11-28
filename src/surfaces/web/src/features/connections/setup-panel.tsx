import { useState } from 'react';
import { SetupPhaseValue } from '../../../../api/contracts/connections.js';
import type { ConnectionSession } from '../../api/connection-decoders.js';
import { Button } from '../../components/primitives.js';
import styles from './connections.module.css';

const phaseLabels = {
  [SetupPhaseValue.Starting]: 'Starting login',
  [SetupPhaseValue.AwaitingApproval]: 'Waiting for your approval',
  [SetupPhaseValue.Configuring]: 'Finishing setup',
  [SetupPhaseValue.Verifying]: 'Verifying connection',
  [SetupPhaseValue.Succeeded]: 'Setup complete',
  [SetupPhaseValue.Failed]: 'Setup failed',
  [SetupPhaseValue.Cancelled]: 'Setup cancelled',
  [SetupPhaseValue.TimedOut]: 'Setup timed out',
};

export const isSetupRunning = (phase?: string) =>
  phase === SetupPhaseValue.Starting ||
  phase === SetupPhaseValue.AwaitingApproval ||
  phase === SetupPhaseValue.Configuring ||
  phase === SetupPhaseValue.Verifying;

export function SetupPanel({
  session,
  label,
  pending,
  cancel,
}: {
  readonly session: ConnectionSession;
  readonly label: string;
  readonly pending: boolean;
  readonly cancel: () => void;
}) {
  const running = isSetupRunning(session.phase);
  if (!running)
    return (
      <div
        className={styles.outcome}
        data-success={session.phase === SetupPhaseValue.Succeeded}
        role="status"
      >
        <strong>{phaseLabels[session.phase]}</strong>
        {session.detail && <span>{session.detail}</span>}
      </div>
    );
  const current =
    session.phase === SetupPhaseValue.Configuring
      ? 1
      : session.phase === SetupPhaseValue.Verifying
        ? 2
        : 0;
  return (
    <section className={styles.setup} aria-label={`Setup for ${label}`}>
      <div className={styles.setupHeader}>
        <div>
          <p className={styles.eyebrow}>Connect your account</p>
          <h4 aria-live="polite">{phaseLabels[session.phase]}</h4>
        </div>
        <Button variant="secondary" disabled={pending} onClick={cancel}>
          Cancel setup
        </Button>
      </div>
      <ol className={styles.steps} aria-label="Connection setup progress">
        {['Sign in', 'Configure', 'Verify'].map((step, index) => (
          <li
            key={step}
            aria-current={index === current ? 'step' : undefined}
            data-active={index === current}
            data-done={index < current}
          >
            <span className={styles.stepNumber} aria-hidden="true">
              {index < current ? '✓' : index + 1}
            </span>
            {step}
          </li>
        ))}
      </ol>
      {session.challenge ? (
        <Approval challenge={session.challenge} />
      ) : (
        <p className={styles.progress} role="status">
          {session.detail ?? 'Wake is preparing your connection. This page updates automatically.'}
        </p>
      )}
    </section>
  );
}

function Approval({
  challenge,
}: {
  readonly challenge: NonNullable<ConnectionSession['challenge']>;
}) {
  const [copyMessage, setCopyMessage] = useState('');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(challenge.code);
      setCopyMessage('Code copied');
    } catch {
      setCopyMessage('Select the code above and copy it manually.');
    }
  };
  return (
    <div className={styles.approval}>
      <div className={styles.instructions}>
        <h5>Approve access in your browser</h5>
        <p>
          Copy the code, then open the approval page and choose the account you want Wake to use.
        </p>
        <a
          className={styles.approvalLink}
          href={challenge.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open approval page <span aria-hidden="true">↗</span>
        </a>
        <p className={styles.hint}>
          Once approved, Wake finishes setup automatically. You can leave this page and return while
          it waits.
        </p>
      </div>
      <div className={styles.codePanel}>
        <span className={styles.eyebrow}>One-time code</span>
        <code className={styles.code}>{challenge.code}</code>
        <Button variant="secondary" onClick={() => void copy()}>
          Copy code
        </Button>
        <span className={styles.copyMessage} role="status">
          {copyMessage}
        </span>
      </div>
    </div>
  );
}
