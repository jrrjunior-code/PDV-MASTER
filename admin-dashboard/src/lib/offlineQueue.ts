/**
 * Fila offline de vendas (IndexedDB).
 *
 * Vendas finalizadas sem conexão (ou com falha de rede/5xx) são persistidas
 * com o requestId estável gerado no POS e reenviadas assim que a conexão
 * volta. A API é idempotente por requestId, então reenviar nunca duplica.
 * Itens nunca são removidos após N falhas: ficam para nova tentativa manual
 * automática no próximo evento "online"/montagem do POS.
 */

export interface QueuedSale {
  requestId: string;
  operatorId: string;
  payload: unknown;
  queuedAt: string;
  attempts: number;
  lastError: string | null;
}

const DB_NAME = 'pdv-master-offline';
const STORE = 'salesQueue';
const DB_VERSION = 1;

/** Erro de rede/timeout ou 5xx pode ser recuperado com retry; 4xx não. */
export function isQueueableError(error: any): boolean {
  if (!error?.response) return true;
  const status = error.response.status;
  return typeof status === 'number' && status >= 500;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'requestId' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = run(tx.objectStore(STORE));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    tx.oncomplete = () => db.close();
    tx.onerror = () => db.close();
  });
}

export async function enqueueSale(payload: unknown, operatorId: string): Promise<QueuedSale> {
  const requestId = (payload as { requestId?: string })?.requestId ?? crypto.randomUUID();
  const item: QueuedSale = {
    requestId,
    operatorId,
    payload: { ...(payload as Record<string, unknown>), requestId },
    queuedAt: new Date().toISOString(),
    attempts: 0,
    lastError: null,
  };
  await withStore('readwrite', (store) => store.put(item));
  return item;
}

export async function listQueuedSales(operatorId?: string): Promise<QueuedSale[]> {
  const all = await withStore<QueuedSale[]>('readonly', (store) => store.getAll() as IDBRequest<QueuedSale[]>);
  const sorted = [...all].sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
  return operatorId ? sorted.filter((item) => item.operatorId === operatorId) : sorted;
}

export async function countQueuedSales(operatorId?: string): Promise<number> {
  return (await listQueuedSales(operatorId)).length;
}

export interface FlushResult {
  sent: number;
  failed: number;
  remaining: number;
}

/**
 * Tenta enviar as vendas do operador em ordem. Para na primeira falha
 * (preserva a ordem); a venda que falhou fica na fila com attempts+1.
 */
export async function flushQueuedSales(
  operatorId: string,
  send: (payload: unknown) => Promise<unknown>,
): Promise<FlushResult> {
  const queue = await listQueuedSales(operatorId);
  let sent = 0;
  let failed = 0;
  for (const item of queue) {
    try {
      await send(item.payload);
      await withStore('readwrite', (store) => store.delete(item.requestId));
      sent += 1;
    } catch (error: any) {
      failed += 1;
      const updated: QueuedSale = {
        ...item,
        attempts: item.attempts + 1,
        lastError: error?.response?.data?.error || error?.message || 'Falha ao sincronizar',
      };
      await withStore('readwrite', (store) => store.put(updated));
      break;
    }
  }
  return { sent, failed, remaining: await countQueuedSales(operatorId) };
}
