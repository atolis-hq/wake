import { useState, type ReactNode, type SelectHTMLAttributes } from 'react';
import styles from './ui.module.css';

/** Labelled native select (keeps mobile pickers) in the app's input style. */
export function SelectField({
  label,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <label className={styles.field}>
      <span className={styles.fieldLabel}>{label}</span>
      <select className={styles.select} {...props}>
        {children}
      </select>
    </label>
  );
}

export const FieldRow = ({ children }: { readonly children: ReactNode }) => (
  <div className={styles.fieldRow}>{children}</div>
);

/** A value people copy (URL, secret): monospace, scrolls sideways, one-tap copy. */
export function CopyValue({ value, label }: { readonly value: string; readonly label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className={styles.copyValue}>
      <code>{value}</code>
      <button
        type="button"
        aria-label={`Copy ${label}`}
        onClick={() => {
          void globalThis.navigator.clipboard?.writeText(value).then(() => {
            setCopied(true);
            globalThis.setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </span>
  );
}

/** Wrapping row of small monospace tokens (commands, event names). */
export const TokenList = ({ items }: { readonly items: readonly string[] }) => (
  <ul className={styles.tokenList}>
    {items.map((item) => (
      <li key={item}>
        <code>{item}</code>
      </li>
    ))}
  </ul>
);
