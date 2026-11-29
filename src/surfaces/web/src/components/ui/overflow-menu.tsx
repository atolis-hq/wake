import { faEllipsisVertical } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import * as Dialog from '@radix-ui/react-dialog';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useState } from 'react';
import styles from './ui.module.css';
import { useNarrowViewport } from './use-narrow.js';

export interface MenuAction {
  readonly label: string;
  readonly onSelect: () => void;
  readonly disabled?: boolean;
  readonly danger?: boolean;
}

const icon = <FontAwesomeIcon icon={faEllipsisVertical} aria-hidden="true" />;

/**
 * Quick actions for a row or card. Standard pattern: a popover on desktop and a bottom
 * sheet on phones (large tap targets, thumb reach). Radix supplies keyboard and focus handling.
 */
export function OverflowMenu({
  label,
  actions,
}: {
  readonly label: string;
  readonly actions: readonly MenuAction[];
}) {
  const narrow = useNarrowViewport();
  if (actions.length === 0) return null;
  return narrow ? (
    <ActionSheet label={label} actions={actions} />
  ) : (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className={styles.menuTrigger} aria-label={label}>
        {icon}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={styles.menuContent} align="end" sideOffset={4}>
          {actions.map((action) => (
            <DropdownMenu.Item
              key={action.label}
              className={`${styles.menuItem} ${action.danger ? styles.menuDanger : ''}`}
              disabled={action.disabled}
              onSelect={action.onSelect}
            >
              {action.label}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function ActionSheet({
  label,
  actions,
}: {
  readonly label: string;
  readonly actions: readonly MenuAction[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className={styles.menuTrigger} aria-label={label}>
        {icon}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.sheetOverlay} />
        <Dialog.Content className={styles.sheet} aria-describedby={undefined}>
          <Dialog.Title className={styles.sheetTitle}>{label}</Dialog.Title>
          {actions.map((action) => (
            <button
              key={action.label}
              type="button"
              className={`${styles.sheetAction} ${action.danger ? styles.menuDanger : ''}`}
              disabled={action.disabled}
              onClick={() => {
                setOpen(false);
                action.onSelect();
              }}
            >
              {action.label}
            </button>
          ))}
          <Dialog.Close className={`${styles.sheetAction} ${styles.sheetCancel}`}>
            Cancel
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
