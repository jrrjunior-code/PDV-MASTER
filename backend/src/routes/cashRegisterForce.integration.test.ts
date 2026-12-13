import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { startTestApi, TestApi } from '../test/harness.js';
import { registerRoutes } from './cashRegister.js';

/**
 * Fechamento forçado de caixa (administrador): lista os turnos abertos e
 * encerra qualquer um deles usando o saldo do sistema como contagem física.
 */

let api: TestApi;
let cashierToken = '';
let cashierRegisterId = '';
let adminRegisterId = '';

beforeAll(async () => {
    api = await startTestApi([{ path: '/api/register', router: registerRoutes }]);

    const cashier = await api.createUser('Operador Forcado', 'forcado-it@pdvmaster.br');
    cashierToken = api.sign(cashier);
    cashierRegisterId = await api.createRegister(cashier.id, 50);
    adminRegisterId = await api.createRegister(api.adminId, 100);

    await api.db.query('UPDATE cash_registers SET current_balance = 77.35 WHERE id = $1', [cashierRegisterId]);
}, 60000);

afterAll(async () => {
    await api?.close();
}, 30000);

describe('GET /api/register/open — caixas abertos', () => {
    it('lista todos os turnos abertos com o nome do operador', async () => {
        const res = await api.get('/api/register/open', api.token);

        expect(res.status).toBe(200);
        expect(res.body.map((r: any) => r.id).sort()).toEqual([adminRegisterId, cashierRegisterId].sort());
        const cashier = res.body.find((r: any) => r.id === cashierRegisterId);
        expect(cashier.operator_name).toBe('Operador Forcado');
        expect(Number(cashier.currentBalance)).toBe(77.35);
    });

    it('nega o acesso para operadores comuns', async () => {
        const res = await api.get('/api/register/open', cashierToken);
        expect(res.status).toBe(403);
    });
});

describe('POST /api/register/:id/force-close — fechamento forçado', () => {
    it('nega o fechamento forçado para operadores comuns', async () => {
        const res = await api.post(`/api/register/${cashierRegisterId}/force-close`, {}, cashierToken);
        expect(res.status).toBe(403);
        const stillOpen = await api.db.query('SELECT status FROM cash_registers WHERE id = $1', [cashierRegisterId]);
        expect(stillOpen.rows[0].status).toBe('OPEN');
    });

    it('recusa identificador inválido', async () => {
        const res = await api.post('/api/register/nao-e-uuid/force-close', {}, api.token);
        expect(res.status).toBe(400);
    });

    it('encerra o turno usando o saldo do sistema como contagem física', async () => {
        const res = await api.post(`/api/register/${cashierRegisterId}/force-close`, {}, api.token);

        expect(res.status).toBe(200);
        expect(res.body.register.status).toBe('CLOSED');
        expect(res.body.register.closed_at).toBeTruthy();
        expect(Number(res.body.register.final_count)).toBe(77.35);
        expect(Number(res.body.register.difference)).toBe(0);
        expect(Number(res.body.register.system_calculated)).toBe(77.35);
    });

    it('responde 404 quando o caixa já está fechado', async () => {
        const res = await api.post(`/api/register/${cashierRegisterId}/force-close`, {}, api.token);
        expect(res.status).toBe(404);
    });

    it('deixa de listar o turno encerrado', async () => {
        const res = await api.get('/api/register/open', api.token);
        expect(res.status).toBe(200);
        expect(res.body.map((r: any) => r.id)).toEqual([adminRegisterId]);
    });
});
