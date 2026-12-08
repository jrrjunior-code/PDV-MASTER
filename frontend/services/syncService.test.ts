import { describe, it, expect, vi, beforeEach } from 'vitest';
import SyncService from './syncService';
import { apiService } from './apiService';

vi.mock('./apiService', () => ({
    apiService: {
        post: vi.fn().mockResolvedValue({ success: true }),
        get: vi.fn(),
        put: vi.fn(),
        delete: vi.fn()
    }
}));

/**
 * Fila de sincronização offline (relatório item 7): a fila guarda
 * `{ endpoint, data }` e o reenvio precisa mandar SÓ `data` como corpo —
 * um reembrulho faria o backend receber `{"endpoint": ..., "data": {...}}`
 * em vez do payload da venda.
 */
describe('syncService — reenvio da fila (relatório item 7)', () => {
    beforeEach(() => {
        localStorage.setItem('pdv_master_session', JSON.stringify({ id: 'operator-1' }));
        SyncService.clearSyncQueue();
        vi.mocked(apiService.post).mockClear();
    });

    it('replays the queued request with the original payload as body', async () => {
        const payload = {
            items: [{ productId: 'aaaaaaaa-1111-4111-8111-111111111111', quantity: 2 }],
            paymentMethod: 'CASH', requestId: 'request-1', registerId: 'register-1'
        };

        SyncService.queueOperation('CREATE', 'SALES', { endpoint: '/sales', data: payload, operatorId: 'operator-1' });

        await vi.waitFor(() => expect(apiService.post).toHaveBeenCalledTimes(1));

        // Corpo = payload original, sem reembrulho { endpoint, data }.
        expect(apiService.post).toHaveBeenCalledWith('/sales', payload);
        const body = vi.mocked(apiService.post).mock.calls[0][1];
        expect(body).not.toHaveProperty('endpoint');
        expect(body).not.toHaveProperty('data');
    });

    it('never reports success for an operation without endpoint', async () => {
        SyncService.queueOperation('CREATE', 'SALES', { sem: 'endpoint' });

        // Falha antes de enviar: nada é postado e o item não é marcado como sincronizado.
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(apiService.post).not.toHaveBeenCalled();
        const queued = SyncService.getSyncQueue();
        expect(queued).toHaveLength(1);
        expect(queued[0].status).not.toBe('SUCCESS');
    });

    it('preserva falhas de sincronização e retenta apenas na sessão do operador original', async () => {
        const payload = { requestId: 'request-2', registerId: 'register-1' };
        vi.mocked(apiService.post).mockRejectedValue(new Error('Conflito no caixa'));
        SyncService.queueOperation('CREATE', 'SALES', { endpoint: '/sales', data: payload, operatorId: 'operator-1' });
        await vi.waitFor(() => expect(SyncService.isCurrentlySyncing()).toBe(false));
        await SyncService.forceSync();
        await SyncService.forceSync();
        expect(SyncService.getSyncQueue()[0]).toMatchObject({ status: 'FAILED', retryCount: 3 });
        localStorage.setItem('pdv_master_session', JSON.stringify({ id: 'operator-2' }));
        await SyncService.forceSync();
        expect(apiService.post).toHaveBeenCalledTimes(3);
        localStorage.setItem('pdv_master_session', JSON.stringify({ id: 'operator-1' }));
        vi.mocked(apiService.post).mockResolvedValue({ success: true });
        await SyncService.forceSync();
        expect(SyncService.getSyncQueue()).toEqual([]);
    });

});
