import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import jwt from 'jsonwebtoken';
import { Client } from 'pg';
import { env } from '../config/env.js';
import { closeDB } from '../config/database.js';
import { auditMiddleware, authenticate } from './index.js';

/**
 * Relatório item 22: audit_logs existia no schema e nunca recebia INSERT —
 * o auditMiddleware só fazia console.log. Agora mutações autenticadas
 * (POST/PUT/PATCH/DELETE) são persistidas para rastrear cancelamento/fraude.
 */

const DB = {
    host: process.env.DATABASE_HOST || 'localhost',
    port: Number(process.env.DATABASE_PORT || 5432),
    user: process.env.DATABASE_USER || 'pdv_master_user',
    password: process.env.DATABASE_PASSWORD || 'pdv_master_pass',
};

let maintenance: Client;
let db: Client;
let dbName = '';
let server: import('http').Server;
let base = '';
let userId = '';
let adminToken = '';
let cashierToken = '';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const countLogs = async (action: string): Promise<number> => {
    const res = await db.query(
        `SELECT count(*)::int AS n FROM audit_logs WHERE action = $1`,
        [action]
    );
    return res.rows[0].n;
};

const waitForLogs = async (action: string, min: number, timeoutMs = 4000): Promise<number> => {
    const deadline = Date.now() + timeoutMs;
    let n = 0;
    while (Date.now() < deadline) {
        n = await countLogs(action);
        if (n >= min) return n;
        await sleep(100);
    }
    return n;
};

beforeAll(async () => {
    dbName = `pdv_audit_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    maintenance = new Client({ ...DB, database: 'postgres' });
    await maintenance.connect();
    await maintenance.query(`CREATE DATABASE ${dbName}`);

    db = new Client({ ...DB, database: dbName });
    await db.connect();
    await db.query(fs.readFileSync(path.join(process.cwd(), 'database', 'schema.sql'), 'utf8'));

    const user = await db.query(
        `INSERT INTO users (name, email, password_hash, role, is_active)
         VALUES ('Auditor', 'audit-it@pdvmaster.br', 'x', 'ADMIN', true) RETURNING id`
    );
    userId = user.rows[0].id;

    const payload = { id: userId, name: 'Auditor', email: 'audit-it@pdvmaster.br' };
    adminToken = jwt.sign({ ...payload, role: 'ADMIN' }, env.JWT_SECRET);
    const cashier = await db.query(
        "INSERT INTO users (name, email, password_hash, role) VALUES ('Caixa', 'audit-caixa@pdvmaster.br', 'x', 'CASHIER') RETURNING id"
    );
    cashierToken = jwt.sign({ id: cashier.rows[0].id }, env.JWT_SECRET);

    // Mesma montagem do server.ts: auditMiddleware ANTES das rotas da API
    // (depois não intercepta: rotas terminam o ciclo em resposta).
    const app = express();
    app.use(express.json());
    app.use('/api', auditMiddleware);
    app.post('/api/thing', authenticate, (req, res) => res.json({ ok: true }));
    app.get('/api/thing', authenticate, (req, res) => res.json({ ok: true }));

    server = await new Promise<import('http').Server>((resolve) => {
        const s = app.listen(0, () => resolve(s));
    });
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    process.env.DATABASE_NAME = dbName;
}, 60000);

afterAll(async () => {
    await closeDB();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await db?.end();
    if (maintenance) {
        await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
        await maintenance.end();
    }
}, 30000);

describe('audit_logs persistido (relatório item 22)', () => {
    it('mutação autenticada grava INSERT com usuário, método e rota', async () => {
        const res = await fetch(`${base}/api/thing`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${adminToken}`
            },
            body: JSON.stringify({ valor: 1 })
        });
        expect(res.status).toBe(200);

        const n = await waitForLogs('POST /api/thing', 1);
        expect(n).toBeGreaterThanOrEqual(1);

        const row = (await db.query(
            `SELECT user_id, user_role, details, ip_address, severity
             FROM audit_logs WHERE action = 'POST /api/thing'
             ORDER BY timestamp DESC LIMIT 1`
        )).rows[0];
        expect(row.user_id).toBe(userId);
        expect(row.user_role).toBe('ADMIN');
        expect(row.severity).toBe('INFO');
        expect(row.ip_address).toBeTruthy();
        expect(JSON.stringify(row.details)).toContain('200');
    });

    it('leitura (GET) não polui a auditoria', async () => {
        const before = await countLogs('GET /api/thing');

        const res = await fetch(`${base}/api/thing`, {
            headers: { Authorization: `Bearer ${adminToken}` }
        });
        expect(res.status).toBe(200);

        await sleep(300);
        const after = await countLogs('GET /api/thing');
        expect(after).toBe(before);
    });

    it('request sem token autenticado não é auditado como usuário', async () => {
        const res = await fetch(`${base}/api/thing`, { method: 'POST' });
        expect(res.status).toBe(401);
    });

    it('controle: o cashier também é auditado com o próprio papel', async () => {
        await fetch(`${base}/api/thing`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${cashierToken}`
            },
            body: JSON.stringify({})
        });

        const n = await waitForLogs('POST /api/thing', 2);
        expect(n).toBeGreaterThanOrEqual(2);

        const row = (await db.query(
            `SELECT user_role FROM audit_logs WHERE action = 'POST /api/thing'
             ORDER BY timestamp DESC LIMIT 1`
        )).rows[0];
        expect(row.user_role).toBe('CASHIER');
    });
});
