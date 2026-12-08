import { describe, it, expect } from 'vitest';
import { isDatabaseSslRequired } from './env.js';

/**
 * Relatório item 16: env.ts exigia DATABASE_SSL=true em produção, mas o
 * docker-compose.prod.yml seta DATABASE_SSL: false para o Postgres interno —
 * o boot do backend falhava. A exigência passa a valer só quando o host do
 * banco é público (rede externa), não para hostname interno/privado.
 */

describe('isDatabaseSslRequired (relatório item 16)', () => {
    it('não exige SSL para o serviço interno do compose', () => {
        expect(isDatabaseSslRequired('postgres')).toBe(false);
    });

    it('não exige SSL para localhost/loopback', () => {
        expect(isDatabaseSslRequired('localhost')).toBe(false);
        expect(isDatabaseSslRequired('127.0.0.1')).toBe(false);
    });

    it('não exige SSL para IP de rede privada (RFC1918)', () => {
        expect(isDatabaseSslRequired('10.0.0.15')).toBe(false);
        expect(isDatabaseSslRequired('192.168.1.10')).toBe(false);
        expect(isDatabaseSslRequired('172.20.0.3')).toBe(false);
    });

    it('exige SSL para host público (banco gerenciado na nuvem)', () => {
        expect(isDatabaseSslRequired('db.exemplo.test')).toBe(true);
        expect(isDatabaseSslRequired('203.0.113.9')).toBe(true);
    });

    it('Cloud SQL via socket não depende de SSL de rede', () => {
        expect(isDatabaseSslRequired('db.publico.test', 'projeto:regiao:instancia')).toBe(false);
    });
});
