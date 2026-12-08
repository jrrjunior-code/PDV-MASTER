import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'http';
import { app } from '../server.js';

/**
 * Destino de /api/sync (relatório itens 7 e 19):
 *  - item 19: a rota usava deviceAuth, que aceita qualquer UUID sem validar
 *    token, e POST /sync/push escrevia no banco sem JWT;
 *  - item 7: o front nunca envia x-device-id/x-device-token — o caminho real
 *    de sincronização é o reenvio direto pelo apiService com JWT.
 * A rota foi removida: qualquer caminho /api/sync deve cair no 404.
 */

let server: Server;
let base = '';

beforeAll(async () => {
    server = await new Promise<Server>((resolve) => {
        const s = app.listen(0, () => resolve(s));
    });
    const address = server.address() as { port: number };
    base = `http://127.0.0.1:${address.port}`;
}, 30000);

afterAll(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
});

describe('/api/sync removida (relatório itens 7 e 19)', () => {
    it('POST /api/sync/push devolve 404 mesmo com deviceId UUID válido', async () => {
        const res = await fetch(`${base}/api/sync/push`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                deviceId: '3f2b1e44-1c9d-4a8e-9a3f-0b7c6d5e4f21',
                operations: [{ collection: 'SALES', operation: 'CREATE', data: {} }]
            })
        });

        expect(res.status).toBe(404);
    });

    it('GET /api/sync/status devolve 404', async () => {
        const res = await fetch(`${base}/api/sync/status`);
        expect(res.status).toBe(404);
    });

    it('controle: rotas com JWT continuam protegidas', async () => {
        const res = await fetch(`${base}/api/products`);
        expect(res.status).toBe(401);
    });

    it('controle: /health continua respondendo', async () => {
        const res = await fetch(`${base}/health`);
        expect(res.status).toBe(200);
    });
});
