import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { WifiOff } from 'lucide-react';

function subscribe(onChange: () => void): () => void {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

/** True while the browser reports no network. Server render and tests without `navigator` count as online. */
export function useOnline(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => navigator.onLine,
    () => true,
  );
}

/**
 * "You're offline" bar (design `.offline-bar`). The app shell still opens from the service worker's cache;
 * nothing is written offline, so the bar only tells the user why data may be stale.
 */
export function OfflineBanner() {
  const { t } = useTranslation();
  const online = useOnline();
  if (online) return null;

  return (
    <div
      role="status"
      data-testid="offline-banner"
      className="flex items-center justify-center gap-2 px-4 py-2 bg-inverse text-fg-inverse text-sm font-semibold"
    >
      <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0">{t('status.offline')}</span>
    </div>
  );
}
