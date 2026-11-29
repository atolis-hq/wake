import type { ButtonHTMLAttributes, ReactNode } from 'react';
import styles from './components.module.css';

/** Compact page header: title, one muted line of context, and the page's main actions. */
export const PageHeader = ({
  title,
  description,
  actions,
}: {
  readonly title?: string;
  readonly description?: ReactNode;
  readonly actions?: ReactNode;
}) => (
  <div className={styles.pageHeader}>
    {(title !== undefined || description !== undefined) && (
      <div className={styles.pageHeaderText}>
        {title !== undefined && <h1>{title}</h1>}
        {description !== undefined && <p>{description}</p>}
      </div>
    )}
    {actions}
  </div>
);
export const Panel = ({
  children,
  labelledBy,
}: {
  readonly children: ReactNode;
  readonly labelledBy?: string;
}) => (
  <section className={styles.panel} aria-labelledby={labelledBy}>
    {children}
  </section>
);
export function Button({
  variant = 'primary',
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { readonly variant?: 'primary' | 'secondary' }) {
  return (
    <button
      {...props}
      className={[styles.button, variant === 'secondary' ? styles.secondary : '', className]
        .filter(Boolean)
        .join(' ')}
    />
  );
}
export function StatusBadge({
  children,
  tone = 'neutral',
  title,
}: {
  readonly children: ReactNode;
  readonly tone?: 'neutral' | 'good' | 'warning' | 'bad';
  readonly title?: string;
}) {
  return (
    <span className={`${styles.badge} ${tone === 'neutral' ? '' : styles[tone]!}`} title={title}>
      <span>{children}</span>
    </span>
  );
}
export const LoadingState = ({ label = 'Loading' }: { readonly label?: string }) => (
  <div className={styles.state} role="status" aria-live="polite">
    {label}…
  </div>
);
export const EmptyState = ({ children }: { readonly children: ReactNode }) => (
  <div className={styles.state}>{children}</div>
);
export const ErrorState = ({
  error,
  retry,
}: {
  readonly error: Error;
  readonly retry?: () => void;
}) => (
  <div className={`${styles.state} ${styles.error}`} role="alert">
    <p>{error.message}</p>
    {retry && (
      <Button type="button" onClick={retry}>
        Retry
      </Button>
    )}
  </div>
);
export const MutationFeedback = ({
  pending,
  message,
}: {
  readonly pending: boolean;
  readonly message?: string;
}) => (
  <div className={`${styles.live} ${styles.stale}`} role="status" aria-live="polite">
    {pending ? 'Command pending…' : message}
  </div>
);
