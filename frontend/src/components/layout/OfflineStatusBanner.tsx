import { useEffect, useState } from 'react';
import { isOfflineEligibleUser, offlineQueueCount } from '@/lib/offlineSupport';
import { useAuth } from '@/hooks/useAuth';

export default function OfflineStatusBanner({ mobileMode = false }: { mobileMode?: boolean }): React.JSX.Element | null {
  const { user } = useAuth();
  const [online, setOnline] = useState<boolean>(() => typeof navigator === 'undefined' || navigator.onLine);
  const [pending, setPending] = useState<number>(() => offlineQueueCount());
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    const updatePending = (event?: Event): void => {
      const detail = (event as CustomEvent<{ pending?: number }> | undefined)?.detail;
      setPending(typeof detail?.pending === 'number' ? detail.pending : offlineQueueCount());
    };
    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);
    const handleSyncStart = () => setSyncing(true);
    const handleSyncComplete = (event: Event) => {
      setSyncing(false);
      updatePending(event);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('solarnet:offline-queue-updated', updatePending);
    window.addEventListener('solarnet:offline-sync-start', handleSyncStart);
    window.addEventListener('solarnet:offline-sync-complete', handleSyncComplete);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('solarnet:offline-queue-updated', updatePending);
      window.removeEventListener('solarnet:offline-sync-start', handleSyncStart);
      window.removeEventListener('solarnet:offline-sync-complete', handleSyncComplete);
    };
  }, []);

  if (!isOfflineEligibleUser(user) || (online && pending === 0 && !syncing)) return null;

  return (
    <div className={`fixed left-3 right-3 top-[4.5rem] z-40 flex items-center gap-2 rounded-xl border px-3 py-2 text-xs shadow-lg sm:left-4 sm:right-4 ${mobileMode ? '' : 'lg:left-[17rem] lg:right-7 xl:right-8'} ${online ? 'border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950/30 dark:text-sky-200' : 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200'}`} role="status">
      <span className={`shrink-0 text-[10px] font-bold tracking-wide ${syncing ? 'animate-pulse' : ''}`} aria-hidden="true">{online ? 'SYNC' : 'OFFLINE'}</span>
      <span>
        {online
          ? syncing
            ? `Synchronizing ${pending} offline ${pending === 1 ? 'change' : 'changes'}...`
            : `${pending} offline ${pending === 1 ? 'change is' : 'changes are'} waiting to sync.`
          : 'Offline mode. Your last synchronized workspace is available; eligible field actions will sync automatically when you reconnect.'}
      </span>
    </div>
  );
}
