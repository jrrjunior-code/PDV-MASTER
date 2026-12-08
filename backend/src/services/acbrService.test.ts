import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';

/**
 * Arquitetura fiscal (relatório itens 11, 12): o ACBr Monitor roda na estação
 * do lojista, não dentro do container — o endpoint precisa ser configurável
 * por env (ACBR_HOST/ACBR_PORT) com a linha `acbr` em settings como override
 * por instalação.
 *
 * ACBR_* é setado ANTES do primeiro import do código porque env.ts faz o parse
 * de process.env uma única vez no carregamento do módulo — por isso os imports
 * são dinâmicos e rodam dentro do beforeAll (o tsconfig é CommonJS).
 */

process.env.ACBR_HOST = 'acbr-estacao.test';
process.env.ACBR_PORT = '3450';

type Endpoint = { host: string; port: number };

let resolveAcbrEndpoint: (
    stored?: { host?: string; port?: number } | null,
    fromEnv?: { host?: string; port?: string | number }
) => Endpoint;
let acbrService: { getSettings(): Promise<Endpoint> };
let closeDB: () => Promise<void>;

const DB = {
    host: process.env.DATABASE_HOST || 'localhost',
    port: Number(process.env.DATABASE_PORT || 5432),
    user: process.env.DATABASE_USER || 'pdv_master_user',
    password: process.env.DATABASE_PASSWORD || 'pdv_master_pass',
};

let maintenance: Client;
let db: Client;
let dbName = '';

beforeAll(async () => {
    ({ acbrService, resolveAcbrEndpoint } = await import('./acbrService.js'));
    ({ closeDB } = await import('../config/database.js'));

    dbName = `pdv_acbr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    maintenance = new Client({ ...DB, database: 'postgres' });
    await maintenance.connect();
    await maintenance.query(`CREATE DATABASE ${dbName}`);

    db = new Client({ ...DB, database: dbName });
    await db.connect();
    await db.query(fs.readFileSync(path.join(process.cwd(), 'database', 'schema.sql'), 'utf8'));

    process.env.DATABASE_NAME = dbName;
}, 60000);

afterAll(async () => {
    await closeDB();
    await db?.end();
    if (maintenance) {
        await maintenance.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
        await maintenance.end();
    }
}, 30000);

describe('resolução do endpoint do ACBr (relatório item 11)', () => {
    it('sem configuração devolve o default documentado (localhost:3434)', () => {
        expect(resolveAcbrEndpoint()).toEqual({ host: 'localhost', port: 3434 });
    });

    it('usa ACBR_HOST/ACBR_PORT do env quando não há override', () => {
        expect(resolveAcbrEndpoint(null, { host: '10.1.2.3', port: '3440' }))
            .toEqual({ host: '10.1.2.3', port: 3440 });
    });

    it('linha acbr em settings vence o env (override por instalação)', () => {
        expect(
            resolveAcbrEndpoint(
                { host: '192.168.0.9', port: 3441 },
                { host: 'host.docker.internal', port: '3434' }
            )
        ).toEqual({ host: '192.168.0.9', port: 3441 });
    });

    it('valores vazios/inválidos caem no próximo nível da cadeia', () => {
        expect(resolveAcbrEndpoint({ host: '', port: 0 }, { host: 'só-env', port: 'abc' }))
            .toEqual({ host: 'só-env', port: 3434 });
    });
});

describe('acbrService.getSettings contra o banco (relatório item 11)', () => {
    it('sem linha acbr usa o env do container/estação', async () => {
        const settings = await acbrService.getSettings();
        expect(settings).toEqual({ host: 'acbr-estacao.test', port: 3450 });
    });

    it('com linha acbr no settings o valor da instalação vence', async () => {
        await db.query(
            `INSERT INTO settings (key, value, description, is_system)
             VALUES ('acbr', $1, 'Endpoint do ACBr Monitor', false)
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
            [JSON.stringify({ host: 'estacao-loja.local', port: 3460 })]
        );

        const settings = await acbrService.getSettings();
        expect(settings).toEqual({ host: 'estacao-loja.local', port: 3460 });
    });
});
