import type { ReactNode } from 'react';
import styles from './ui.module.css';

/** Compact list of things with a title, a line of facts and optional actions (files, links). */
export function ItemList({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <ul className={styles.itemList} aria-label={label}>
      {children}
    </ul>
  );
}

export function ItemRow({
  title,
  meta,
  actions,
}: {
  readonly title: ReactNode;
  readonly meta?: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <li className={styles.itemRow}>
      <div className={styles.itemMain}>
        <div className={styles.itemTitle}>{title}</div>
        {meta !== undefined && <div className={styles.itemMeta}>{meta}</div>}
      </div>
      {actions !== undefined && <div className={styles.itemActions}>{actions}</div>}
    </li>
  );
}
