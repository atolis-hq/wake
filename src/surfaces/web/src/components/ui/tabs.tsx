import * as RadixTabs from '@radix-ui/react-tabs';
import type { ReactNode } from 'react';
import styles from './ui.module.css';

export interface TabDefinition {
  readonly id: string;
  readonly label: string;
  /** Shown beside the label, e.g. the number of rows behind the tab. */
  readonly count?: number;
}

/**
 * Section switcher for detail pages: keeps long content (histories, editors) from stacking
 * above everything else. Radix provides roles, roving focus and arrow-key navigation.
 */
export function Tabs({
  label,
  value,
  onValueChange,
  tabs,
  className,
  children,
}: {
  readonly label: string;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly tabs: readonly TabDefinition[];
  /** Layout hook for the root element (e.g. a page that needs a fixed-height chat panel). */
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <RadixTabs.Root value={value} onValueChange={onValueChange} className={className}>
      <RadixTabs.List className={styles.tabList} aria-label={label}>
        {tabs.map((tab) => (
          <RadixTabs.Trigger key={tab.id} value={tab.id} className={styles.tabTrigger}>
            {tab.label}
            {tab.count !== undefined && <span className={styles.tabCount}>{tab.count}</span>}
          </RadixTabs.Trigger>
        ))}
      </RadixTabs.List>
      {children}
    </RadixTabs.Root>
  );
}

export const TabPanel = ({
  id,
  className,
  bare = false,
  children,
}: {
  readonly id: string;
  readonly className?: string;
  /** Skip the default stacked-grid layout and use only `className`. */
  readonly bare?: boolean;
  readonly children: ReactNode;
}) => (
  <RadixTabs.Content
    value={id}
    className={[styles.tabContent, bare ? '' : styles.tabPanel, className]
      .filter(Boolean)
      .join(' ')}
  >
    {children}
  </RadixTabs.Content>
);
