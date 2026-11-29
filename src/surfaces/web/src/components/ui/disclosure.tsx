import type { ReactNode } from 'react';
import { Link } from 'react-router';
import styles from './ui.module.css';

/** Collapsible section for secondary detail, so a detail page does not show everything at once. */
export function Disclosure({
  title,
  count,
  defaultOpen = false,
  children,
}: {
  readonly title: string;
  readonly count?: number;
  readonly defaultOpen?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <details className={styles.disclosure} open={defaultOpen}>
      <summary>
        <span className={styles.disclosureTitle}>{title}</span>
        {count !== undefined && <span className={styles.disclosureCount}>{count}</span>}
      </summary>
      <div className={styles.disclosureBody}>{children}</div>
    </details>
  );
}

export const Hint = ({ children }: { readonly children: ReactNode }) => (
  <p className={styles.hint}>{children}</p>
);

export function BackLink({ to, children }: { readonly to: string; readonly children: ReactNode }) {
  return (
    <Link className={styles.backLink} to={to}>
      {children}
    </Link>
  );
}
