// Database migration runner (relatório item 13)
//
// Substitui o "split por ';' com console.warn": cada arquivo de
// database/migrations (NNNN_descricao.sql) é executado INTEIRO dentro de uma
// transação e registrado em schema_migrations com checksum. SQL inválido
// derruba a migração com rollback; checksum divergente (arquivo alterado
// depois de aplicado) também derruba o boot.
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { query, queryOne, transaction } from '../config/database';

export interface RunMigrationsResult {
    applied: string[];
    alreadyApplied: number;
}

const DEFAULT_DIR = path.join(__dirname, '../../database/migrations');

const normalize = (sql: string): string => sql.replace(/\r\n/g, '\n');
const checksum = (sql: string): string =>
    crypto.createHash('sha256').update(normalize(sql)).digest('hex');

async function ensureMigrationsTable(): Promise<void> {
    await query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version VARCHAR(100) PRIMARY KEY,
            name VARCHAR(255) NOT NULL,
            checksum VARCHAR(64) NOT NULL,
            applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
}

function listMigrations(dir: string): Array<{ version: string; name: string; file: string }> {
    if (!fs.existsSync(dir)) {
        throw new Error(`Diretório de migrations não encontrado: ${dir}`);
    }

    return fs
        .readdirSync(dir)
        .filter((file) => file.endsWith('.sql'))
        .sort()
        .map((file) => {
            if (!/^\d{4}_.+\.sql$/.test(file)) {
                throw new Error(`Nome de migração inválido (esperado NNNN_descricao.sql): ${file}`);
            }
            const version = file.replace(/\.sql$/, '');
            return { version, name: version.replace(/^\d{4}_/, ''), file: path.join(dir, file) };
        });
}

export async function runMigrations(opts: { dir?: string } = {}): Promise<RunMigrationsResult> {
    const dir = opts.dir ?? DEFAULT_DIR;

    console.log('🚀 Starting database migrations...');
    await ensureMigrationsTable();

    const applied: string[] = [];
    let alreadyApplied = 0;

    for (const migration of listMigrations(dir)) {
        const sql = normalize(fs.readFileSync(migration.file, 'utf8'));
        const sum = checksum(sql);

        const existing = await queryOne(
            'SELECT checksum FROM schema_migrations WHERE version = $1',
            [migration.version]
        );

        if (existing) {
            if (existing.checksum !== sum) {
                throw new Error(
                    `Checksum divergente na migração ${migration.version} (${migration.name}): ` +
                    'o arquivo foi alterado depois de aplicado (drift) — restaure o arquivo original ' +
                    'ou crie uma nova migração.'
                );
            }
            alreadyApplied++;
            continue;
        }

        try {
            await transaction(async (client) => {
                await client.query(sql);
                await client.query(
                    'INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)',
                    [migration.version, migration.name, sum]
                );
            });
            applied.push(migration.version);
            console.log(`✅ Migration ${migration.version} aplicada`);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new Error(`Migration ${migration.version} (${migration.name}) falhou e foi revertida: ${message}`);
        }
    }

    console.log(
        `🎉 Migrations: ${applied.length} aplicada(s), ${alreadyApplied} já existente(s)`
    );
    return { applied, alreadyApplied };
}

if (require.main === module) {
    runMigrations()
        .then((result) => {
            if (result.applied.length === 0) console.log('ℹ️  Banco já está atualizado.');
        })
        .catch((error) => {
            console.error('❌ Migration failed:', error instanceof Error ? error.message : error);
            process.exit(1);
        });
}
