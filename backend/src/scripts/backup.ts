// Backup do banco via pg_dump (relatório item 14)
//
// Gera um dump no formato custom (-Fc) por execução, com retenção
// configurável — um dump que não sai do servidor não é backup.
//
// Comandos:
//   npm run db:backup                     (usa pg_dump do PATH)
//   PG_DUMP_CMD="docker exec pdv-master-postgres pg_dump" npm run db:backup
//
// Variáveis: BACKUP_DIR (padrão: backend/backups), BACKUP_KEEP (padrão: 7),
// DATABASE_NAME/DATABASE_USER/DATABASE_HOST/DATABASE_PORT/DATABASE_PASSWORD
// (para pg_dump nativo; no docker exec o -U/-d vale dentro do container).
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';

const DEFAULT_DIR = path.join(__dirname, '../../backups');

export interface BackupOptions {
    dir?: string;
    keep?: number;
    database?: string;
    user?: string;
    pgDump?: string;
}

export interface BackupResult {
    file: string;
    bytes: number;
}

const runDump = (command: string, args: string[], env: NodeJS.ProcessEnv): Promise<Buffer> =>
    new Promise((resolve, reject) => {
        // shell: true para aceitar comando composto (ex.: docker exec ... pg_dump)
        const child = spawn(command, args, { shell: true, env });
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];

        child.stdout.on('data', (chunk) => stdout.push(chunk));
        child.stderr.on('data', (chunk) => stderr.push(chunk));
        child.on('error', reject);
        child.on('close', (code) => {
            if (code === 0) {
                resolve(Buffer.concat(stdout));
            } else {
                const detail = Buffer.concat(stderr).toString('utf8').slice(0, 500);
                reject(new Error(`pg_dump terminou com código ${code}: ${detail || 'sem stderr'}`));
            }
        });
    });

const timestamp = (date = new Date()): string => {
    const pad = (n: number) => String(n).padStart(2, '0');
    return (
        `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
        `_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
    );
};

export async function createBackup(opts: BackupOptions = {}): Promise<BackupResult> {
    const dir = opts.dir ?? process.env.BACKUP_DIR ?? DEFAULT_DIR;
    const keep = opts.keep ?? Number(process.env.BACKUP_KEEP ?? 7);
    const pgDump = opts.pgDump ?? process.env.PG_DUMP_CMD ?? 'pg_dump';
    const database = opts.database ?? process.env.DATABASE_NAME ?? 'pdv_master';
    const user = opts.user ?? process.env.DATABASE_USER ?? 'pdv_master_user';

    fs.mkdirSync(dir, { recursive: true });

    const env: NodeJS.ProcessEnv = {
        ...process.env,
        PGHOST: process.env.DATABASE_HOST || 'localhost',
        PGPORT: process.env.DATABASE_PORT || '5432',
        PGPASSWORD: process.env.DATABASE_PASSWORD
    };

    // -Fc (custom format) vai para o stdout; o arquivo é gravado aqui.
    const dump = await runDump(pgDump, ['-U', user, '-d', database, '-Fc'], env);

    if (dump.length === 0) {
        throw new Error('pg_dump devolveu dump vazio — backup NÃO gerado');
    }

    const file = path.join(dir, `pdv_master_${timestamp()}.dump`);
    fs.writeFileSync(file, dump);

    // Retenção: mantém apenas os `keep` arquivos mais recentes (nome = data).
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.dump')).sort();
    for (const stale of files.slice(0, Math.max(0, files.length - keep))) {
        fs.rmSync(path.join(dir, stale));
    }

    console.log(`✅ Backup gerado: ${file} (${dump.length} bytes) — retenção: ${keep}`);
    return { file, bytes: dump.length };
}

if (require.main === module) {
    createBackup()
        .then((result) => console.log(result.file))
        .catch((error) => {
            console.error('❌ Backup failed:', error instanceof Error ? error.message : error);
            process.exit(1);
        });
}
