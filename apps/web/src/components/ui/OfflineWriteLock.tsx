import { useEffect } from 'react';
import { useOnline } from './OfflineBanner';

/**
 * Marks a button this lock disabled. The value records the button's own state before the lock (`was-enabled`), so
 * going online re-enables only those and never a button the app disabled itself.
 */
const LOCKED = 'data-offline-locked';
const WAS_ENABLED = 'was-enabled';
/**
 * Buttons that change data: every submit button, plus anything marked `data-writes`. A read-only form (a search or
 * filter) opts out with `data-reads` on its submit button or on the form.
 */
const WRITE_BUTTONS = 'button[type="submit"], button[data-writes]';

function isWriteButton(button: HTMLButtonElement): boolean {
  if (button.hasAttribute('data-writes')) return true;
  return !button.hasAttribute('data-reads') && !button.closest('form[data-reads]');
}

/** Disables (or restores) every data-changing button under `root`. Exported for the unit test. */
export function applyWriteLock(root: ParentNode, offline: boolean): void {
  if (offline) {
    for (const button of root.querySelectorAll<HTMLButtonElement>(WRITE_BUTTONS)) {
      if (!isWriteButton(button)) continue;
      if (button.hasAttribute(LOCKED)) {
        // The app re-rendered it as enabled while offline (e.g. a mutation settled): lock it again.
        if (!button.disabled) button.disabled = true;
        continue;
      }
      if (button.disabled) continue; // disabled by the app: not ours to restore later
      button.disabled = true;
      button.setAttribute(LOCKED, WAS_ENABLED);
    }
  } else {
    for (const button of root.querySelectorAll<HTMLButtonElement>(`[${LOCKED}="${WAS_ENABLED}"]`)) {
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
    // Pages and dialogs that open while offline get locked too, and so does a locked button the app re-enables
    // (`disabled` attribute changes). Our own writes trigger one more idempotent pass, never a loop.
    const observer = new MutationObserver(() => applyWriteLock(document, true));
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'type', 'data-writes'],
    });
    return () => observer.disconnect();
  }, [online]);
}

/** Mount once, inside the providers. Renders nothing. */
export function OfflineWriteLock(): null {
  useOfflineWriteLock();
  return null;
}
