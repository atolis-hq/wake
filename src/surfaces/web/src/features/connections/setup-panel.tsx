import { useState } from 'react';
import {
  SetupInteractionKindValue,
  SetupPhaseValue,
} from '../../../../api/contracts/connections.js';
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
  submitCode,
}: {
  readonly session: ConnectionSession;
  readonly label: string;
  readonly pending: boolean;
  readonly cancel: () => void;
  readonly submitCode: (value: string) => void;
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
      {session.challenge ? (
        <Approval challenge={session.challenge} pending={pending} submitCode={submitCode} />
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
  pending,
  submitCode,
}: {
  readonly challenge: NonNullable<ConnectionSession['challenge']>;
  readonly pending: boolean;
  readonly submitCode: (value: string) => void;
}) {
  const [pasted, setPasted] = useState('');
  const input = challenge.kind === SetupInteractionKindValue.CodeInput ? challenge : undefined;
  const code = challenge.kind === SetupInteractionKindValue.DeviceCode ? challenge.code : undefined;
  const [copyMessage, setCopyMessage] = useState('');
  const copy = async () => {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopyMessage('Code copied');
    } catch {
      setCopyMessage('Select the code above and copy it manually.');
    }
  };
  return (
    <div className={styles.approval} data-link-only={code === undefined && input === undefined}>
      <div className={styles.instructions}>
        <h5>Approve access in your browser</h5>
        <p>
          {code
            ? 'Copy the code, then open the approval page and choose the account you want Wake to use.'
            : input
              ? 'Open the sign-in page, choose the account you want Wake to use, then paste the code it shows into the box.'
              : 'Open the sign-in page and choose the account you want Wake to use.'}
        </p>
        <a
          className={styles.approvalLink}
          href={challenge.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          {code ? 'Open approval page' : 'Open sign-in page'} <span aria-hidden="true">↗</span>
        </a>
        <p className={styles.hint}>
          {input
            ? 'Wake passes the code to the tool once and does not keep it.'
            : 'Once approved, Wake finishes setup automatically. You can leave this page and return while it waits.'}
        </p>
      </div>
      {input && (
        <form
          className={styles.codePanel}
          onSubmit={(event) => {
            event.preventDefault();
            const value = pasted.trim();
            if (!value) return;
            setPasted('');
            submitCode(value);
          }}
        >
          <label className={styles.eyebrow} htmlFor="setup-code">
            {input.label}
          </label>
          <input
            id="setup-code"
            className={styles.codeInput}
            type="password"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            maxLength={1024}
            value={pasted}
            onChange={(event) => setPasted(event.target.value)}
          />
          <Button type="submit" variant="secondary" disabled={pending || pasted.trim() === ''}>
            Submit code
          </Button>
        </form>
      )}
      {code && (
        <div className={styles.codePanel}>
          <span className={styles.eyebrow}>One-time code</span>
          <code className={styles.code}>{code}</code>
          <Button variant="secondary" onClick={() => void copy()}>
            Copy code
          </Button>
          <span className={styles.copyMessage} role="status">
            {copyMessage}
          </span>
        </div>
      )}
    </div>
  );
}
