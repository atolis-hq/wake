import { useState, type ReactNode } from 'react';
import styles from './ui.module.css';

const TOKEN = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

/** Colour-codes already-formatted JSON text. No dependency: the grammar here is tiny. */
function highlight(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(TOKEN)) {
    const start = match.index;
    if (start > last) nodes.push(text.slice(last, start));
    const [token, quoted, colon, literal] = match;
    const className =
      quoted !== undefined
        ? colon === undefined
          ? styles.jsonString
          : styles.jsonKey
        : literal !== undefined
          ? styles.jsonLiteral
          : styles.jsonNumber;
    if (quoted !== undefined && colon !== undefined) {
      nodes.push(
        <span key={index++} className={className}>
          {quoted}
        </span>,
        colon,
      );
    } else {
      nodes.push(
        <span key={index++} className={className}>
          {token}
        </span>,
      );
    }
    last = start + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

/**
 * Standard display for structured data: small monospace, syntax colours, never wraps
 * (scrolls sideways instead, so long values stay on one line) and can be copied. It grows to
 * its full height; the page scrolls, not the block.
 */
export function JsonView({ value }: { readonly value: unknown }) {
  const [copied, setCopied] = useState(false);
  const text = JSON.stringify(value, null, 2) ?? 'undefined';
  return (
    <div className={styles.jsonWrap}>
      <button
        type="button"
        className={styles.jsonCopy}
        onClick={() => {
          void globalThis.navigator.clipboard?.writeText(text).then(() => {
            setCopied(true);
            globalThis.setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
      <pre className={styles.json} tabIndex={0}>
        <code>{highlight(text)}</code>
      </pre>
    </div>
  );
}
