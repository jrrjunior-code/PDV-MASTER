// Sincronização de Dados Offline-Online
import { AuditService } from './auditService';

export interface SyncQueue {
  id: string;
  type: 'CREATE' | 'UPDATE' | 'DELETE';
  collection: 'PRODUCTS' | 'CUSTOMERS' | 'SALES' | 'FINANCE';
  data: any;
  timestamp: number;
  retryCount: number;
  lastError?: string;
  status: 'PENDING' | 'SYNCING' | 'SUCCESS' | 'FAILED';
}

export interface SyncStatus {
  isOnline: boolean;
  lastSync?: number;
  pendingItems: number;
  conflicts: number;
  errors: string[];
}

class SyncService {
  private static syncQueue: SyncQueue[] = [];
  private static isOnline = navigator.onLine;
  private static syncInProgress = false;
  private static readonly QUEUE_KEY = 'pdv_master_sync_queue';
  private static readonly SYNC_STATUS_KEY = 'pdv_master_sync_status';
  private static readonly MAX_RETRY = 3;

  private static currentOperatorId(): string | undefined {
    try {
      return JSON.parse(localStorage.getItem('pdv_master_session') || 'null')?.id;
    } catch {
      return undefined;
    }
  }

  private static operatorQueue(): SyncQueue[] {
    const operatorId = this.currentOperatorId();
    return operatorId ? this.syncQueue.filter(item => item.data?.operatorId === operatorId || !item.data?.operatorId) : [];
  }

  // Event listeners for sync status updates
  private static listeners: ((status: SyncStatus) => void)[] = [];

  static init() {
    // Load sync queue from storage
    this.loadSyncQueue();

    // Monitor online/offline status
    window.addEventListener('online', () => this.handleOnline());
    window.addEventListener('offline', () => this.handleOffline());

    // Start background sync
    this.startBackgroundSync();


  }

  static onStatusChange(callback: (status: SyncStatus) => void) {
    this.listeners.push(callback);
    return () => {
      this.listeners = this.listeners.filter(cb => cb !== callback);
    };
  }

  static notifyListeners() {
    const status = this.getSyncStatus();
    this.listeners.forEach(callback => callback(status));
  }

  private static loadSyncQueue() {
    try {
      const stored = localStorage.getItem(this.QUEUE_KEY);
      if (stored) {
        this.syncQueue = JSON.parse(stored);
      }
    } catch (error) {
      console.error('Failed to load sync queue:', error);
    }
  }

  private static saveSyncQueue() {
    try {
      localStorage.setItem(this.QUEUE_KEY, JSON.stringify(this.syncQueue));
    } catch (error) {
      throw new Error('Não foi possível guardar as operações neste dispositivo.', { cause: error });
    }
  }

  private static handleOnline() {
    console.log('Connection restored, starting sync...');
    this.isOnline = true;
    this.performSync();
    this.notifyListeners();
  }

  private static handleOffline() {
    console.log('Connection lost');
    this.isOnline = false;
    this.notifyListeners();
  }

  private static async startBackgroundSync() {
    setInterval(() => {
      if (this.isOnline && this.syncQueue.length > 0 && !this.syncInProgress) {
        this.performSync();
      }
    }, 30000); // Sync every 30 seconds
  }

  // Queue operations for sync
  static queueOperation(type: SyncQueue['type'], collection: SyncQueue['collection'], data: any) {
    const queueItem: SyncQueue = {
      id: crypto.randomUUID(),
      type,
      collection,
      data,
      timestamp: Date.now(),
      retryCount: 0,
      status: 'PENDING'
    };

    this.syncQueue.push(queueItem);
    try {
      this.saveSyncQueue();
    } catch (error) {
      this.syncQueue.pop();
      throw error;
    }
    this.notifyListeners();

    // Try immediate sync if online
    if (this.isOnline) {
      this.performSync();
    }

    console.log(`Queued ${type} operation for ${collection}`);
  }

  // Main sync function
  private static async performSync() {
    if (this.syncInProgress || this.syncQueue.length === 0 || !this.isOnline) {
      return;
    }

    this.syncInProgress = true;
    this.notifyListeners();
    console.log('Starting data synchronization...');

    try {
      const operatorId = this.currentOperatorId();
      if (!operatorId) return;

      const itemsToSync = this.syncQueue
        .filter(item => item.status !== 'SUCCESS')
        .sort((a, b) => a.timestamp - b.timestamp);
      let synced = false;

      for (const item of itemsToSync) {
        const { endpoint, data, operatorId: owner } = item.data ?? {};
        if (owner && owner !== operatorId) continue;
        if (endpoint !== '/sales' || !owner || !data?.requestId || !data?.registerId) {
          item.status = 'FAILED';
          item.lastError = 'Operação antiga sem identificação da venda, do caixa ou do operador. Requer conferência.';
          continue;
        }
        if (item.status === 'FAILED') continue;

        try {
          if (this.currentOperatorId() !== owner) break;
          await this.syncItem(item);
          synced = true;
          this.syncQueue = this.syncQueue.filter(queued => queued !== item);
          this.saveSyncQueue();
        } catch (error) {
          item.retryCount++;
          item.lastError = error instanceof Error ? error.message : String(error);
          item.status = item.retryCount >= this.MAX_RETRY ? 'FAILED' : 'PENDING';
          break;
        }
      }

      this.saveSyncQueue();

      if (synced) {
        localStorage.setItem(this.SYNC_STATUS_KEY, JSON.stringify({ lastSync: Date.now(), isOnline: this.isOnline }));
      }

    } catch (error) {
      console.error('Sync process failed:', error);
    } finally {
      this.syncInProgress = false;
      this.notifyListeners();
    }
  }

  // Sync individual item through the local backend API
  private static async syncItem(item: SyncQueue): Promise<void> {
    const { apiService } = await import('./apiService');

    try {
      if (!item.data?.endpoint || !item.data?.data) {
        // Never report success for an operation we have no way to replay.
        throw new Error(
          `Operação ${item.type} ${item.collection} sem endpoint definido; nada foi enviado`
        );
      }

      await apiService.post(item.data.endpoint, item.data.data);
      AuditService.log(
        'DATA_SYNC',
        `Synced ${item.type} ${item.collection} via API`,
        'INFO'
      );

      // Log successful sync
      AuditService.log(
        'DATA_SYNC',
        `Synced ${item.type} ${item.collection}: ${item.data.name || item.data.id || 'N/A'}`,
        'INFO'
      );
    } catch (error: any) {
      console.error(`Sync error for ${item.collection}:`, error);
      throw new Error(error.message || 'Sync failed');
    }
  }

  // Manual sync trigger
  static async forceSync(): Promise<SyncStatus> {
    if (!this.isOnline) {
      throw new Error('Sync not available - device offline');
    }

    const operatorId = this.currentOperatorId();
    for (const item of this.syncQueue) {
      if (operatorId && item.data?.operatorId === operatorId && item.status === 'FAILED') {
        item.status = 'PENDING';
        item.retryCount = 0;
      }
    }
    await this.performSync();
    return this.getSyncStatus();
  }

  // Get current sync status
  static getSyncStatus(): SyncStatus {
    const items = this.operatorQueue();
    const pendingItems = items.filter(item =>
      item.status === 'PENDING' || item.status === 'FAILED'
    ).length;

    const conflicts = items.filter(item =>
      item.status === 'FAILED'
    ).length;

    const errors = items
      .filter(item => item.lastError)
      .map(item => item.lastError!)
      .slice(0, 5); // Last 5 errors

    let lastSync;
    try {
      const status = JSON.parse(localStorage.getItem(this.SYNC_STATUS_KEY) || '{}');
      lastSync = status.lastSync;
    } catch { }

    return {
      isOnline: this.isOnline,
      lastSync,
      pendingItems,
      conflicts,
      errors
    };
  }

  // Bulk operations
  static clearSyncQueue() {
    this.syncQueue = [];
    this.saveSyncQueue();
    this.notifyListeners();
    console.log('Sync queue cleared');
  }

  static getSyncQueue(): SyncQueue[] {
    return [...this.syncQueue];
  }

  static getPendingCount(): number {
    return this.operatorQueue().filter(item => item.status === 'PENDING').length;
  }

  static isCurrentlySyncing(): boolean {
    return this.syncInProgress;
  }
}

export default SyncService;
