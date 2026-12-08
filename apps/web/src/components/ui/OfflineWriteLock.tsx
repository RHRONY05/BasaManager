import { useEffect } from 'react';
import { useOnline } from './OfflineBanner';

/** Attribute that remembers which buttons this lock disabled, so it never re-enables one the app disabled itself. */
const LOCKED = 'data-offline-locked';
/** Buttons that change data: every submit button, plus anything marked `data-writes`. */
const WRITE_BUTTONS = 'button[type="submit"], button[data-writes]';

/** Disables (or restores) every data-changing button under `root`. Exported for the unit test. */
export function applyWriteLock(root: ParentNode, offline: boolean): void {
  if (offline) {
    for (const button of root.querySelectorAll<HTMLButtonElement>(WRITE_BUTTONS)) {
      if (button.disabled || button.hasAttribute(LOCKED)) continue;
      button.disabled = true;
      button.setAttribute(LOCKED, '');
    }
  } else {
    for (const button of root.querySelectorAll<HTMLButtonElement>(`[${LOCKED}]`)) {
      button.disabled = false;
      button.removeAttribute(LOCKED);
    }
  }
}

/**
 * While the browser is offline no data-changing button can be pressed (design states.html "Offline and reconnecting";
 * 06-UI "no offline writes"). One lock for the whole app instead of a flag in every form: it disables submit buttons
 * (and `data-writes` buttons) as they appear, and enables only the ones it disabled when the connection returns.
 */
export function useOfflineWriteLock(): void {
  const online = useOnline();
  useEffect(() => {
    if (online) {
      applyWriteLock(document, false);
      return;
    }
    applyWriteLock(document, true);
    // Pages and dialogs that open while offline get locked too.
    const observer = new MutationObserver(() => applyWriteLock(document, true));
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [online]);
}

/** Mount once, inside the providers. Renders nothing. */
export function OfflineWriteLock(): null {
  useOfflineWriteLock();
  return null;
}
