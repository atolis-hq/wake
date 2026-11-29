import type { ReactNode } from 'react';
import styles from './ui.module.css';

/** Title, optional description and optional actions; the head of a Section or a tab panel. */
export function SectionHeader({
  title,
  description,
  actions,
}: {
  readonly title: string;
  readonly description?: string;
  readonly actions?: ReactNode;
}) {
  return (
    <div className={styles.sectionHead}>
      <div>
        <h2 className={styles.sectionTitle}>{title}</h2>
        {description !== undefined && <p className={styles.sectionDescription}>{description}</p>}
      </div>
      {actions}
    </div>
  );
}

/** The one way to introduce a titled block on a page; replaces ad-hoc h2 + ul combinations. */
export function Section({
  title,
  description,
  actions,
  children,
}: {
  readonly title: string;
  readonly description?: string;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className={styles.section}>
      <SectionHeader title={title} description={description} actions={actions} />
      {children}
    </section>
  );
}

export function DescriptionList({
  items,
  actions,
  actionNote,
  status,
}: {
  readonly items: readonly { readonly label: string; readonly value: ReactNode }[];
  /** The item's state, at the card's right edge (top right when narrow), not a fact in the list. */
  readonly status?: ReactNode;
  readonly actions?: ReactNode;
  readonly actionNote?: ReactNode;
}) {
  return (
    <div className={styles.container}>
      <div className={styles.summaryCard}>
        <dl className={`${styles.descriptionList} ${styles.summaryFacts}`}>
          {items.map((item) => (
            <div key={item.label} className={styles.descriptionItem}>
              <dt>{item.label}</dt>
              <dd>{item.value}</dd>
            </div>
          ))}
        </dl>
        {status !== undefined && <div className={styles.summaryStatus}>{status}</div>}
        {(actions !== undefined || actionNote !== undefined) && (
          <div className={styles.summaryActions}>
            {actions !== undefined && <div className={styles.pageActions}>{actions}</div>}
            {actionNote}
          </div>
        )}
      </div>
    </div>
  );
}

export function StatRow({
  stats,
}: {
  readonly stats: readonly { readonly label: string; readonly value: string }[];
}) {
  return (
    <div className={styles.container}>
      <div className={styles.stats}>
        {stats.map((stat) => (
          <div key={stat.label} className={styles.stat} role="group" aria-label={stat.label}>
            <div className={styles.statValue}>{stat.value}</div>
            <div className={styles.statLabel}>{stat.label}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
