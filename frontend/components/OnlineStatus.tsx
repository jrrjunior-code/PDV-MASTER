import React, { useState, useEffect } from 'react';
import { Wifi, WifiOff } from 'lucide-react';
import SyncService from '../services/syncService';

export const OnlineStatus: React.FC = () => {
    const [isOnline, setIsOnline] = useState(navigator.onLine);
    const [retrying, setRetrying] = useState(false);
    const [syncError, setSyncError] = useState('');
    const [syncStatus, setSyncStatus] = useState(SyncService.getSyncStatus());

    useEffect(() => {
        const handleOnline = () => {
            setIsOnline(true);
            setSyncStatus(SyncService.getSyncStatus());
        };

        const handleOffline = () => {
            setIsOnline(false);
            setSyncStatus(SyncService.getSyncStatus());
        };

        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);

        // Atualizar status periodicamente
        const interval = setInterval(() => {
            setSyncStatus(SyncService.getSyncStatus());
        }, 5000);

        // Escutar mudanças no sync
        const unsubscribe = SyncService.onStatusChange((status) => {
            setSyncStatus(status);
            setIsOnline(status.isOnline);
        });

        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
            clearInterval(interval);
            unsubscribe();
        };
    }, []);

    const retry = async () => {
        setRetrying(true);
        setSyncError('');
        try {
            setSyncStatus(await SyncService.forceSync());
        } catch (error) {
            setSyncError(error instanceof Error ? error.message : 'Falha ao sincronizar.');
        } finally {
            setRetrying(false);
        }
    };

    if (isOnline && syncStatus.pendingItems === 0) return null;
    const message = syncStatus.conflicts
        ? `${syncStatus.conflicts} operação(ões) precisam de conferência`
        : syncStatus.pendingItems
            ? `${syncStatus.pendingItems} operação(ões) pendentes`
            : 'Modo offline';

    return (
        <div className="fixed bottom-4 right-4 z-50 max-w-[calc(100vw-2rem)]">
            <div role="status" className="flex flex-col gap-2 rounded-lg bg-slate-900 px-4 py-3 text-white shadow-lg">
                <div className="flex items-center gap-2 text-sm font-medium">
                    {isOnline ? <Wifi size={18} /> : <WifiOff size={18} />}
                    {SyncService.isCurrentlySyncing() ? 'Sincronizando…' : message}
                </div>
                {(syncError || syncStatus.errors[0]) && (
                    <p className="max-w-xs break-words text-xs text-amber-200">{syncError || syncStatus.errors[0]}</p>
                )}
                {isOnline && syncStatus.pendingItems > 0 && (
                    <button className="self-start rounded bg-white/15 px-2 py-1 text-xs font-semibold disabled:opacity-50"
                        onClick={retry} disabled={retrying || SyncService.isCurrentlySyncing()}>
                        Tentar sincronizar
                    </button>
                )}
            </div>
        </div>
    );
};
