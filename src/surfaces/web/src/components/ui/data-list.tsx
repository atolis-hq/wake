import { Fragment, useState, type ReactNode } from 'react';
import styles from './ui.module.css';

/**
 * primary   - always shown (the first primary column is the row title on narrow widths)
 * secondary - shown as a table column when wide, folded under "Details" when narrow
 * detail    - never a column; only in the expandable "Details" of a row
 */
export type ColumnPriority = 'primary' | 'secondary' | 'detail';

export interface DataListColumn<Row> {
  readonly id: string;
  readonly label: string;
  readonly priority: ColumnPriority;
  readonly numeric?: boolean;
  /** The row's state: shown right of the title in compact rows, like a card's status badge. */
  readonly status?: boolean;
  readonly render: (row: Row) => ReactNode;
}

/** Long, data-driven lists: a table when wide, compact rows when narrow. */
export function DataList<Row>({
  caption,
  rows,
  rowKey,
  columns,
  renderCard,
}: {
  readonly caption: string;
  readonly rows: readonly Row[];
  readonly rowKey: (row: Row) => string;
  readonly columns: readonly DataListColumn<Row>[];
  /** Replaces the generated compact row on narrow widths when the row type has its own card. */
  readonly renderCard?: (row: Row) => ReactNode;
}) {
  const primary = columns.filter((column) => column.priority === 'primary');
  const title = primary[0];
  const statusColumn = primary.find((column) => column.status === true);
  const rowMeta = primary.slice(1).filter((column) => column !== statusColumn);
  const folded = columns.filter((column) => column.priority !== 'primary');
  const wide = columns.filter((column) => column.priority !== 'detail');
  const detail = columns.filter((column) => column.priority === 'detail');
  return (
    <div className={styles.dataList}>
      <div className={styles.dlInner}>
        <table className={styles.dlTable}>
          <caption>{caption}</caption>
          <thead>
            <tr>
              {wide.map((column) => (
                <th key={column.id} scope="col" className={column.numeric ? styles.dlNumeric : ''}>
                  {column.label}
                </th>
              ))}
              {detail.length > 0 && <th scope="col">Details</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={rowKey(row)}>
                {wide.map((column) => (
                  <td key={column.id} className={column.numeric ? styles.dlNumeric : ''}>
                    {column.render(row)}
                  </td>
                ))}
                {detail.length > 0 && (
                  <td>
                    <RowDetails row={row} columns={detail} />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        <ul className={styles.dlRows} aria-label={caption}>
          {rows.map((row) =>
            renderCard ? (
              <Fragment key={rowKey(row)}>{renderCard(row)}</Fragment>
            ) : (
              <li key={rowKey(row)} className={styles.dlRow}>
                {title && (
                  <div className={styles.dlRowHead}>
                    <div className={styles.dlRowTitle}>{title.render(row)}</div>
                    {statusColumn && (
                      <div className={styles.dlRowStatus}>{statusColumn.render(row)}</div>
                    )}
                  </div>
                )}
                {rowMeta.length > 0 && (
                  <div className={styles.dlRowMeta}>
                    {rowMeta.map((column) => (
                      <span key={column.id}>{column.render(row)}</span>
                    ))}
                  </div>
                )}
                {folded.length > 0 && <RowDetails row={row} columns={folded} />}
              </li>
            ),
          )}
        </ul>
      </div>
    </div>
  );
}

function RowDetails<Row>({
  row,
  columns,
}: {
  readonly row: Row;
  readonly columns: readonly DataListColumn<Row>[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className={styles.dlMore}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Details</summary>
      {open && (
        <dl>
          {columns.map((column) => (
            <div key={column.id} style={{ display: 'contents' }}>
              <dt>{column.label}</dt>
              <dd>{column.render(row)}</dd>
            </div>
          ))}
        </dl>
      )}
    </details>
  );
}

/** Muted second line under a primary cell, e.g. an external reference under a title. */
export const RowSubtitle = ({ children }: { readonly children: ReactNode }) => (
  <div className={styles.rowSubtitle}>{children}</div>
);
