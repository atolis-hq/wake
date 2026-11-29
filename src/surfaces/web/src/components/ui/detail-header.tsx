import type { ReactNode } from 'react';
import { PageHeader } from '../primitives.js';
import { BackLink } from './disclosure.js';
import styles from './ui.module.css';

/**
 * Header for every detail page: back link above, compact title, one muted line (reference,
 * role, id), then status and actions on the right. Same spacing as list-page headers.
 */
export function DetailHeader({
  back,
  title,
  description,
  badge,
  actions,
}: {
  readonly back: { readonly to: string; readonly label: string };
  readonly title: string;
  readonly description?: ReactNode;
  readonly badge?: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <>
      <BackLink to={back.to}>{back.label}</BackLink>
      <PageHeader
        title={title}
        description={description}
        actions={
          badge !== undefined || actions !== undefined ? (
            <div className={styles.detailHeaderAside}>
              {badge}
              {actions}
            </div>
          ) : undefined
        }
      />
    </>
  );
}
