import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { closeDB } from '../config/database.js';
import { runMigrations } from './migrate.js';

/**
 * Migrations versionadas (relatório item 13): arquivos SQL em
 * database/migrations aplicados em ordem, registrados em schema_migrations com
 * checksum — erro de SQL derruba a migração (rollback), nunca é engolido.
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
let migrationsDir = '';

const one = async (text: string, params: unknown[] = []) => {
    const res = await db.query(text, params as any);
    return res.rows[0];
};

beforeAll(async () => {
    dbName = `pdv_mig_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    maintenance = new Client({ ...DB, database: 'postgres' });
    await maintenance.connect();
    await maintenance.query(`CREATE DATABASE ${dbName}`);

    db = new Client({ ...DB, database: dbName });
    await db.connect();

    // Base do initdb: schema.sql primeiro, migrations em seguida.
    await db.query(fs.readFileSync(path.join(process.cwd(), 'database', 'schema.sql'), 'utf8'));

    // Cópia das migrations num diretório temporário (os testes podem alterar).
    migrationsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdv-migrations-'));
    const source = path.join(process.cwd(), 'database', 'migrations');
    for (const file of fs.readdirSync(source)) {
        fs.copyFileSync(path.join(source, file), path.join(migrationsDir, file));
    }

    process.env.DATABASE_NAME = dbName;
}, 60000);

afterAll(async () => {
    await closeDB();
    await db?.end();
    if (migrationsDir) fs.rmSync(migrationsDir, { recursive: true, force: true });
    if (maintenance) {
        await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
        await maintenance.end();
    }
}, 30000);

describe('migrations versionadas (relatório item 13)', () => {
    it('aplica o baseline e registra em schema_migrations', async () => {
        const result = await runMigrations({ dir: migrationsDir });

        expect(result.applied).toContain('0001_baseline');

        const row = await one(`SELECT version, applied_at, checksum FROM schema_migrations WHERE version = '0001_baseline'`);
        expect(row).toBeTruthy();
        expect(row.applied_at).toBeTruthy();
        expect(row.checksum).toBeTruthy();
    });

    it('segunda execução é idempotente (nada reaplicado)', async () => {
        const initial = await one(`SELECT count(*)::int AS n FROM schema_migrations`);
        const result = await runMigrations({ dir: migrationsDir });
        const final = await one(`SELECT count(*)::int AS n FROM schema_migrations`);

        expect(result.applied).toHaveLength(0);
        expect(initial.n).toBeGreaterThan(0);
        expect(final.n).toBe(initial.n);
    });

    it('migração nova é aplicada uma única vez e reflete no schema', async () => {
        fs.writeFileSync(
            path.join(migrationsDir, '0002_probe.sql'),
            'ALTER TABLE users ADD COLUMN IF NOT EXISTS migration_probe INT;'
        );

        const first = await runMigrations({ dir: migrationsDir });
        expect(first.applied).toContain('0002_probe');

        const col = await one(
            `SELECT count(*)::int AS n FROM information_schema.columns
             WHERE table_name = 'users' AND column_name = 'migration_probe'`
        );
        expect(col.n).toBe(1);

        const second = await runMigrations({ dir: migrationsDir });
        expect(second.applied).not.toContain('0002_probe');
    });

    it('SQL inválido derruba a migração com erro e faz rollback', async () => {
        fs.writeFileSync(
            path.join(migrationsDir, '0003_bad.sql'),
            'CREATE TABLE probe_rollback(x int);\nTHIS IS NOT VALID SQL;'
        );

        await expect(runMigrations({ dir: migrationsDir })).rejects.toThrow();

        // versão não registrada…
        const row = await one(`SELECT count(*)::int AS n FROM schema_migrations WHERE version = '0003_bad'`);
        expect(row.n).toBe(0);

        // …e nada daquela migração sobreviveu (transação)
        const probe = await one(`SELECT to_regclass('public.probe_rollback') AS t`);
        expect(probe.t).toBeNull();
    });

    it('detecta drift: checksum de migração já aplicada mudou', async () => {
        fs.appendFileSync(path.join(migrationsDir, '0002_probe.sql'), '\n-- alterado depois de aplicada\n');

        await expect(runMigrations({ dir: migrationsDir })).rejects.toThrow(/checksum/i);
    });
});
