import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { Client } from 'pg';
import { closeDB } from '../config/database.js';
import { seed } from './seed.js';

/**
 * Admin padrão (relatório item 9): o schema não pode semear senha conhecida
 * (`admin123`); o admin é criado no primeiro boot com a senha vinda do env
 * ADMIN_INITIAL_PASSWORD e com must_change_password = true.
 *
 * Banco Postgres descartável por execução (mesmo padrão do harness).
 */

const DB = {
    host: process.env.DATABASE_HOST || 'localhost',
    port: Number(process.env.DATABASE_PORT || 5432),
    user: process.env.DATABASE_USER || 'pdv_master_user',
    password: process.env.DATABASE_PASSWORD || 'pdv_master_pass',
};

const ADMIN_EMAIL = 'admin@pdvmaster.br';

let maintenance: Client;
let db: Client;
let dbName = '';

const one = async (text: string, params: unknown[] = []) => {
    const res = await db.query(text, params as any);
    return res.rows[0];
};

beforeAll(async () => {
    dbName = `pdv_seed_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    maintenance = new Client({ ...DB, database: 'postgres' });
    await maintenance.connect();
    await maintenance.query(`CREATE DATABASE ${dbName}`);

    db = new Client({ ...DB, database: dbName });
    await db.connect();
    await db.query(fs.readFileSync(path.join(process.cwd(), 'database', 'schema.sql'), 'utf8'));

    // O pool do seed lê process.env na primeira conexão (mesmo truque do harness).
    process.env.DATABASE_NAME = dbName;
}, 60000);

afterAll(async () => {
    delete process.env.ADMIN_INITIAL_PASSWORD;
    await closeDB();
    await db?.end();
    if (maintenance) {
        await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
        await maintenance.end();
    }
}, 30000);

describe('admin padrão (relatório item 9)', () => {
    it('schema.sql não semeia nenhum usuário admin', async () => {
        const row = await one(
            `SELECT count(*)::int AS n FROM users WHERE email = $1`,
            [ADMIN_EMAIL]
        );
        expect(row.n).toBe(0);
    });

    it('seed cria o admin no primeiro boot com a senha do env e must_change_password', async () => {
        process.env.ADMIN_INITIAL_PASSWORD = 'SenhaInicial#2026';

        await seed();

        const user = await one(
            `SELECT password_hash, role, is_active, must_change_password
             FROM users WHERE email = $1`,
            [ADMIN_EMAIL]
        );
        expect(user).toBeTruthy();
        expect(user.role).toBe('ADMIN');
        expect(user.is_active).toBe(true);
        // senha vem do env, nunca de um default conhecido
        expect(await bcrypt.compare('SenhaInicial#2026', user.password_hash)).toBe(true);
        expect(await bcrypt.compare('admin123', user.password_hash)).toBe(false);
        // flag que obriga a troca no primeiro acesso
        expect(user.must_change_password).toBe(true);
    });

    it('seed nunca reseta a senha de um admin já existente', async () => {
        const hash = await bcrypt.hash('SenhaQueNaoDeveMudar#1', 4);
        await db.query(
            `UPDATE users SET password_hash = $1 WHERE email = $2`,
            [hash, ADMIN_EMAIL]
        );

        await seed();

        const user = await one(`SELECT password_hash FROM users WHERE email = $1`, [ADMIN_EMAIL]);
        expect(await bcrypt.compare('SenhaQueNaoDeveMudar#1', user.password_hash)).toBe(true);
        expect(await bcrypt.compare('admin123', user.password_hash)).toBe(false);
    });

    it('sem ADMIN_INITIAL_PASSWORD a senha gerada não é default conhecido', async () => {
        delete process.env.ADMIN_INITIAL_PASSWORD;
        await db.query(`DELETE FROM users WHERE email = $1`, [ADMIN_EMAIL]);

        await seed();

        const user = await one(
            `SELECT password_hash, must_change_password FROM users WHERE email = $1`,
            [ADMIN_EMAIL]
        );
        expect(user).toBeTruthy();
        expect(await bcrypt.compare('admin123', user.password_hash)).toBe(false);
        expect(await bcrypt.compare('PDV@2024!', user.password_hash)).toBe(false);
        expect(user.must_change_password).toBe(true);
    });
});
