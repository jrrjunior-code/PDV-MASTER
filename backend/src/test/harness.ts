import fs from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import express, { Router } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { closeDB } from '../config/database.js';

/**
 * Base de integração para as rotas do backend: cria um banco Postgres
 * descartável por execução (pdv_it_<rand>), aplica database/schema.sql,
 * monta um app Express com as rotas pedidas e devolve um token JWT do
 * administrador (criado pelo próprio harness — o schema não semeia usuário).
 *
 * O pool do backend lê process.env na primeira conexão, então DATABASE_NAME
 * é sobrescrito aqui antes de qualquer query das rotas.
 */

const DB = {
    host: env.DATABASE_HOST,
    port: Number(env.DATABASE_PORT),
    user: env.DATABASE_USER,
    password: env.DATABASE_PASSWORD,
};

export interface TestApi {
    baseUrl: string;
    db: Client;
    adminId: string;
    token: string;
    sign: (user: { id: string; name: string; email: string; role?: string }) => string;
    createUser: (name: string, email: string, role?: 'ADMIN' | 'CASHIER') => Promise<{ id: string; name: string; email: string }>;
    createRegister: (operatorId: string, openingBalance?: number) => Promise<string>;
    createProduct: (fields: { code: string; price?: number; stock?: number }) => Promise<{ id: string; stock: number }>;
    post: (route: string, body: unknown, auth?: string) => Promise<{ status: number; body: any }>;
    put: (route: string, body: unknown, auth?: string) => Promise<{ status: number; body: any }>;
    get: (route: string, auth?: string) => Promise<{ status: number; body: any }>;
    close: () => Promise<void>;
}

export async function startTestApi(routes: Array<{ path: string; router: Router }>): Promise<TestApi> {
    const dbName = `pdv_it_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const maintenance = new Client({ ...DB, database: 'postgres' });
    await maintenance.connect();
    await maintenance.query(`CREATE DATABASE ${dbName}`);

    const db = new Client({ ...DB, database: dbName });
    await db.connect();

    const schemaPath = path.join(process.cwd(), 'database', 'schema.sql');
    await db.query(fs.readFileSync(schemaPath, 'utf8'));

    process.env.DATABASE_NAME = dbName;

    const app = express();
    app.use(express.json());
    for (const route of routes) {
        app.use(route.path, route.router);
    }
    const server = await new Promise<ReturnType<express.Express['listen']>>((resolve) => {
        const s = app.listen(0, () => resolve(s));
    });
    const address = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const one = async (text: string, params: unknown[] = []) => {
        const res = await db.query(text, params as any);
        return res.rows[0];
    };

    // O schema não semeia usuário nenhum (relatório item 9): o harness cria o
    // próprio admin para assinar os tokens de teste.
    const admin = await one(
        `INSERT INTO users (name, email, password_hash, role, is_active)
         VALUES ('Administrador', 'admin@pdvmaster.br', 'x', 'ADMIN', true)
         RETURNING id, name, email`
    );

    const sign: TestApi['sign'] = (user) => jwt.sign(
        { id: user.id, name: user.name, email: user.email, role: user.role || 'CASHIER' },
        env.JWT_SECRET,
        { expiresIn: '1h' }
    );

    const createUser: TestApi['createUser'] = async (name, email, role = 'CASHIER') =>
        one(
            `INSERT INTO users (name, email, password_hash, role)
             VALUES ($1, $2, 'x', $3) RETURNING id, name, email`,
            [name, email, role]
        );

    const createRegister: TestApi['createRegister'] = async (operatorId, openingBalance = 100) =>
        (await one(
            `INSERT INTO cash_registers (operator_id, status, opened_at, opening_balance, current_balance)
             VALUES ($1, 'OPEN', NOW(), $2, $2) RETURNING id`,
            [operatorId, openingBalance]
        )).id;

    const createProduct: TestApi['createProduct'] = async ({ code, price = 10, stock = 10 }) => {
        const row = await one(
            `INSERT INTO products (code, name, price, cost, stock, ncm, unit)
             VALUES ($1, $1, $2, 5, $3, '0000.00.00', 'UN') RETURNING id, stock`,
            [code, price, stock]
        );
        return { id: row.id, stock: Number(row.stock) };
    };

    const request = async (method: string, route: string, body: unknown | undefined, auth?: string) => {
        const res = await fetch(`${baseUrl}${route}`, {
            method,
            headers: {
                'Content-Type': 'application/json',
                ...(auth !== undefined ? { Authorization: `Bearer ${auth}` } : {})
            },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { status: res.status, body: await res.json().catch(() => ({})) };
    };

    return {
        baseUrl,
        db,
        adminId: admin.id,
        token: sign({ ...admin, role: 'ADMIN' }),
        sign,
        createUser,
        createRegister,
        createProduct,
        post: (route, body, auth) => request('POST', route, body, auth),
        put: (route, body, auth) => request('PUT', route, body, auth),
        get: (route, auth) => request('GET', route, undefined, auth),
        close: async () => {
            await new Promise<void>((resolve) => server.close(() => resolve()));
            await closeDB();
            await db.end();
            await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
            await maintenance.end();
        }
    };
}
