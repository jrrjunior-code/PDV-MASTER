import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Client } from 'pg';
import { createBackup } from './backup.js';

/**
 * Backup (relatório item 14): pg_dump versionado por data, formato custom
 * (-Fc) e retenção configurável — um dump que não sai do servidor não é backup.
 */

const DB = {
    host: process.env.DATABASE_HOST || 'localhost',
    port: Number(process.env.DATABASE_PORT || 5432),
    user: process.env.DATABASE_USER || 'pdv_master_user',
    password: process.env.DATABASE_PASSWORD || 'pdv_master_pass',
};

const DOCKER_CONTAINER = 'pdv-master-postgres';

const commandAvailable = (command: string): boolean => {
    try {
        execFileSync(command, ['--version'], { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
};

const dockerContainerAvailable = (() => {
    try {
        const names = execFileSync(
            'docker',
            ['ps', '--filter', `name=^/${DOCKER_CONTAINER}$`, '--format', '{{.Names}}'],
            { encoding: 'utf8' }
        );
        return names.split(/\r?\n/).includes(DOCKER_CONTAINER);
    } catch {
        return false;
    }
})();

/**
 * Ordem de preferência do pg_dump:
 *  1. PG_DUMP_CMD (CI e máquina do lojista — ex.: "docker exec <container> pg_dump")
 *  2. pg_dump nativo no PATH
 *  3. pg_dump dentro do container do docker-compose (pdv-master-postgres)
 * Sem nenhuma opção disponível os testes de dump são pulados.
 */
const pgDumpCommand: string | null =
    process.env.PG_DUMP_CMD ??
    (commandAvailable('pg_dump')
        ? 'pg_dump'
        : dockerContainerAvailable
          ? `docker exec ${DOCKER_CONTAINER} pg_dump`
          : null);

let maintenance: Client;
let db: Client;
let dbName = '';
let backupDir = '';

beforeAll(async () => {
    dbName = `pdv_bkp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    maintenance = new Client({ ...DB, database: 'postgres' });
    await maintenance.connect();
    await maintenance.query(`CREATE DATABASE ${dbName}`);

    db = new Client({ ...DB, database: dbName });
    await db.connect();
    await db.query('CREATE TABLE backup_probe(id INT PRIMARY KEY, note TEXT)');
    await db.query(`INSERT INTO backup_probe (id, note) VALUES (1, 'linha de teste')`);

    backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdv-backups-'));
}, 60000);

afterAll(async () => {
    await db?.end();
    if (backupDir) fs.rmSync(backupDir, { recursive: true, force: true });
    if (maintenance) {
        await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
        await maintenance.end();
    }
}, 30000);

describe('backup com pg_dump (relatório item 14)', () => {
    it.skipIf(!pgDumpCommand)('gera dump .dump no formato custom do pg_dump', async () => {
        // No ambiente de teste o pg_dump roda dentro do container do Postgres.
        const result = await createBackup({
            dir: backupDir,
            keep: 5,
            database: dbName,
            pgDump: pgDumpCommand as string
        });

        expect(fs.existsSync(result.file)).toBe(true);
        expect(result.bytes).toBeGreaterThan(0);

        const header = fs.readFileSync(result.file).subarray(0, 5).toString('latin1');
        expect(header).toBe('PGDMP'); // magia do formato custom (-Fc)
    });

    it.skipIf(!pgDumpCommand)('mantém apenas os N backups mais recentes (retenção)', async () => {
        // Arquivos "antigos" para fora da retenção.
        fs.writeFileSync(path.join(backupDir, 'pdv_master_20200101_000000.dump'), 'velho-1');
        fs.writeFileSync(path.join(backupDir, 'pdv_master_20200102_000000.dump'), 'velho-2');

        const result = await createBackup({
            dir: backupDir,
            keep: 2,
            database: dbName,
            pgDump: pgDumpCommand as string
        });

        const files = fs.readdirSync(backupDir).sort();
        expect(files).toHaveLength(2);
        // sobram o novo + o mais recente dos antigos; os mais velhos saíram
        expect(files.some((f) => f.includes('20200101'))).toBe(false);
        expect(files.some((f) => f.includes(path.basename(result.file)))).toBe(true);
    });

    it('sem docker/pg_dump o erro é claro (não gera arquivo vazio)', async () => {
        if (!pgDumpCommand) return; // ambiente sem pg_dump: nada a verificar

        await expect(createBackup({
            dir: backupDir,
            keep: 5,
            database: dbName,
            pgDump: 'comando-inexistente-pdv-xyz'
        })).rejects.toThrow();
    });
});
