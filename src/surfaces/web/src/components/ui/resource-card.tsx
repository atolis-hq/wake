import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { StatusBadge } from '../primitives.js';
import { OverflowMenu, type MenuAction } from './overflow-menu.js';
import styles from './ui.module.css';

type Tone = 'neutral' | 'good' | 'warning' | 'bad';

/**
 * Card for a short, config-driven list (workflows, triggers, connections). The whole card
 * links to the detail page; anything beyond title, status and a few facts belongs there.
 */
export function ResourceCard({
  to,
  children,
  title,
  status,
  badges = [],
  description,
  meta = [],
  actions = [],
  menuLabel,
  footer,
  details,
  detailsLabel = 'Details',
}: {
  /** Omit for a card that is not a link (a runner, a webhook): the title is plain text. */
  readonly to?: string;
  readonly children?: ReactNode;
  readonly title: string;
  /** The item's state (enabled, degraded, paused): shown on the right of the title row. */
  readonly status?: { readonly label: string; readonly tone?: Tone };
  /** Tag-style labels (role, entry) shown under the title; not a state. */
  readonly badges?: readonly { readonly label: string; readonly tone?: Tone }[];
  readonly description?: string;
  readonly meta?: readonly { readonly label: string; readonly value: ReactNode }[];
  readonly actions?: readonly MenuAction[];
  readonly menuLabel?: string;
  /** Result or error of a quick action, shown on the card so menu actions are never silent. */
  readonly footer?: ReactNode;
  /** Longer text that expands on demand instead of always showing. */
  readonly details?: ReactNode;
  readonly detailsLabel?: string;
}) {
  return (
    <li className={styles.card}>
      <div className={styles.cardHead}>
        <h3 className={styles.cardTitle}>
          {to === undefined ? (
            title
          ) : (
            <Link to={to} className={styles.cardLink}>
              {title}
            </Link>
          )}
        </h3>
        {status !== undefined && (
          <span className={styles.cardStatus}>
            <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
          </span>
        )}
        <OverflowMenu label={menuLabel ?? `Actions for ${title}`} actions={actions} />
      </div>
      {badges.length > 0 && (
        <div className={styles.cardBadges}>
          {badges.map((badge) => (
            <StatusBadge key={badge.label} tone={badge.tone}>
              {badge.label}
            </StatusBadge>
          ))}
        </div>
      )}
      {description !== undefined && <p className={styles.cardDescription}>{description}</p>}
      {children}
      {meta.length > 0 && (
        <dl className={styles.cardMeta}>
          {meta.map((item) => (
            <div key={item.label} style={{ display: 'contents' }}>
              <dt>{item.label}</dt>
              <dd>{item.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {details !== undefined && (
        <details className={styles.cardDetails}>
          <summary>{detailsLabel}</summary>
          <div>{details}</div>
        </details>
      )}
      {footer}
    </li>
  );
}

export function CardGrid({
  children,
  label,
}: {
  readonly children: ReactNode;
  readonly label: string;
}) {
  return (
    <div className={styles.cardGrid}>
      <ul
        className={styles.cardGridInner}
        style={{ listStyle: 'none', margin: 0, padding: 0 }}
        aria-label={label}
      >
        {children}
      </ul>
    </div>
  );
}
