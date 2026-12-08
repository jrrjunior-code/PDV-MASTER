import { describe, it, expect, afterEach } from 'vitest';
import { parseDatabaseUrl, getDBConfig } from './database.js';

/**
 * Itens 15 e 16 do relatório:
 *  - 15: DATABASE_URL era validada no env.ts mas ignorada por database.ts —
 *    se alguém configurar só a URL (Supabase/Cloud SQL), caía em localhost;
 *  - 16: produção exigia DATABASE_SSL=true mesmo para Postgres interno
 *    (compose setava false → boot falhava); a exigência passa a valer só
 *    para host público.
 */

const ENV_KEYS = ['DATABASE_URL', 'DATABASE_HOST', 'DATABASE_PORT', 'DATABASE_NAME', 'DATABASE_USER', 'DATABASE_PASSWORD'];
const saved: Record<string, string | undefined> = {};

const setEnv = (values: Record<string, string | undefined>) => {
    for (const key of ENV_KEYS) {
        if (!(key in saved)) saved[key] = process.env[key];
    }
    for (const [key, value] of Object.entries(values)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
};

afterEach(() => {
    for (const key of ENV_KEYS) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
    }
});

describe('DATABASE_URL (relatório item 15)', () => {
    it('parseia uma URL postgres completa', () => {
        expect(parseDatabaseUrl('postgresql://alice:s3nh4@db.exemplo.test:5433/pdv_master'))
            .toEqual({
                host: 'db.exemplo.test',
                port: 5433,
                database: 'pdv_master',
                user: 'alice',
                password: 's3nh4'
            });
    });

    it('aceita URL sem porta (default 5432) e com parâmetros de query', () => {
        expect(parseDatabaseUrl('postgres://bob@servidor/pdv?sslmode=require'))
            .toEqual({
                host: 'servidor',
                port: 5432,
                database: 'pdv',
                user: 'bob',
                password: '',
                query: 'sslmode=require'
            });
    });

    it('getDBConfig usa DATABASE_URL quando presente (não cai em localhost)', () => {
        setEnv({
            DATABASE_URL: 'postgres://url_user:url_pass@host-da-url:6543/banco_da_url',
            DATABASE_HOST: 'localhost',
            DATABASE_PORT: '5432'
        });

        const config = getDBConfig();
        expect(config.host).toBe('host-da-url');
        expect(config.port).toBe(6543);
        expect(config.database).toBe('banco_da_url');
        expect(config.user).toBe('url_user');
        expect(config.password).toBe('url_pass');
    });

    it('sem DATABASE_URL mantém o comportamento por variáveis separadas', () => {
        setEnv({
            DATABASE_URL: undefined,
            DATABASE_HOST: 'postgres',
            DATABASE_PORT: '5432',
            DATABASE_NAME: 'pdv_local',
            DATABASE_USER: 'user_local',
            DATABASE_PASSWORD: 'pass_local'
        });

        const config = getDBConfig();
        expect(config.host).toBe('postgres');
        expect(config.database).toBe('pdv_local');
        expect(config.user).toBe('user_local');
    });

    it('DATABASE_URL inválida não é ignorada silenciosamente', () => {
        setEnv({ DATABASE_URL: 'uma-url-que-nao-e-postgres' });
        expect(() => parseDatabaseUrl(process.env.DATABASE_URL!)).toThrow();
    });
});
