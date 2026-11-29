import { useLayoutEffect, useRef, type ReactNode, type TextareaHTMLAttributes } from 'react';
import styles from './ui.module.css';

/** Textarea that grows with its content (with a sensible floor and ceiling) instead of scrolling a tiny box. */
export function AutoTextArea({
  value,
  ...props
}: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'rows'> & { readonly value: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight + 2}px`;
  }, [value]);
  return <textarea ref={ref} className={styles.autoTextArea} value={value} {...props} />;
}

/** Save/cancel bar pinned to the bottom of the scroll area so it stays reachable while editing. */
export const StickyActions = ({ children }: { readonly children: ReactNode }) => (
  <div className={styles.stickyActions}>{children}</div>
);
