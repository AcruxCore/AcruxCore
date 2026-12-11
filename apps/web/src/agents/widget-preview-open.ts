import { useSyncExternalStore } from 'react';

/** How many widget previews are mounted on this page now. */
let open = 0;
const listeners = new Set<() => void>();

/**
 * Counts a widget preview in or out. The preview's chat button and panel take the page's
 * bottom-right corner, so the new chat cards move out of it while one is open (issue #960).
 *
 * @param delta - `1` when a preview mounts, `-1` when it unmounts.
 */
export function countWidgetPreview(delta: 1 | -1): void {
  open = Math.max(0, open + delta);
  listeners.forEach((l) => l());
}

/** @returns Whether a widget preview is open on this page; re-renders when that changes. */
export function useWidgetPreviewOpen(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => open > 0,
  );
}
