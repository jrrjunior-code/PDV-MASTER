import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'http';
import { Pool } from 'pg';
import { app } from '../server.js';
import { startTestApi, type TestApi } from '../test/harness.js';
import { checkDatabaseHealth } from '../config/database.js';

/**
 * Relatório itens 24 e 26:
 *  - 24: /security-status expunha a configuração de segurança publicamente;
 *  - 26: /health respondia healthy mesmo com o Postgres fora — agora testa
 *    SELECT 1 e devolve 503 quando o banco não responde.
 */

let server: Server;
let base = '';

let fixture: TestApi;
let cashierToken: string;

beforeAll(async () => {
    fixture = await startTestApi([]);
    const cashier = await fixture.createUser('Caixa', 'server-test-caixa@pdvmaster.br');
    cashierToken = fixture.sign(cashier);
    server = await new Promise<Server>((resolve) => {
        const s = app.listen(0, () => resolve(s));
    });
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}, 30000);

afterAll(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await fixture?.close();
});

describe('/security-status restrito (relatório item 24)', () => {
    it('sem token devolve 401', async () => {
        const res = await fetch(`${base}/security-status`);
        expect(res.status).toBe(401);
    });

    it('token de cashier devolve 403', async () => {
        const res = await fetch(`${base}/security-status`, {
            headers: { Authorization: `Bearer ${cashierToken}` }
        });
        expect(res.status).toBe(403);
    });

    it('admin devolve 200 com o status', async () => {
        const res = await fetch(`${base}/security-status`, {
            headers: { Authorization: `Bearer ${fixture.token}` }
        });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.security).toBeTruthy();
    });
});

describe('/health com banco (relatório item 26)', () => {
    it('banco respondendo: 200 com database up', async () => {
        const res = await fetch(`${base}/health`);
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.status).toBe('healthy');
        expect(body.database).toBe('up');
    });

    it('checkDatabaseHealth devolve ok=false quando o banco não responde', async () => {
        const deadPool = new Pool({
            host: '127.0.0.1',
            port: 1,
            database: 'inexistente',
            user: 'x',
            password: 'x',
            connectionTimeoutMillis: 500
        });

        const result = await checkDatabaseHealth(deadPool);
        expect(result.ok).toBe(false);
        await deadPool.end().catch(() => undefined);
    });

    it('checkDatabaseHealth devolve ok=true com pool saudável', async () => {
        const result = await checkDatabaseHealth();
        expect(result.ok).toBe(true);
        expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    });
});
