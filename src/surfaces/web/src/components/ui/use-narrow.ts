import { useSyncExternalStore } from 'react';

const query = '(max-width: 40rem)';
const list = () => globalThis.matchMedia?.(query);
const subscribe = (notify: () => void) => {
  const media = list();
  if (media) media.onchange = notify;
  return () => {
    if (media) media.onchange = null;
  };
};

/** Viewport-level "phone" check for behaviour that follows the device, e.g. sheets vs popovers. */
export const useNarrowViewport = () =>
  useSyncExternalStore(
    subscribe,
    () => list()?.matches ?? false,
    () => false,
  );
