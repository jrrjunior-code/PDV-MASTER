import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { startTestApi, TestApi } from '../test/harness.js';
import { saleRoutes } from './sales.js';
import { registerRoutes } from './cashRegister.js';

/**
 * Integração venda → estoque → caixa contra um Postgres real (harness em
 * ../test/harness.ts). É o contrato das ações 1–4 do relatório de produção:
 * sale.register_id, saldo do caixa, estoque debitado uma única vez e DEBIT.
 */

let api: TestApi;
let registerId = '';
let tokenNoRegister = '';
let saleIdCash = '';
const ids: Record<string, string> = {};

beforeAll(async () => {
    api = await startTestApi([
        { path: '/api/sales', router: saleRoutes },
        { path: '/api/register', router: registerRoutes }
    ]);

    const cashier = await api.createUser('Caixa Sem Registro', 'caixa-it@pdvmaster.br');
    tokenNoRegister = api.sign(cashier);
    registerId = await api.createRegister(api.adminId, 100);

    for (const code of ['IT-DEBIT', 'IT-CASH', 'IT-NOREG']) {
        const product = await api.createProduct({ code, price: 10, stock: 10 });
        ids[code] = product.id;
    }
}, 60000);

afterAll(async () => {
    await api?.close();
}, 30000);

describe('POST /api/sales — fluxo transacional (relatório itens 1–4)', () => {
    it('aceita pagamento DEBIT', async () => {
        const res = await api.post('/api/sales', {
            items: [{ productId: ids['IT-DEBIT'], quantity: 2 }],
            paymentMethod: 'DEBIT',
        }, api.token);

        expect(res.status).toBe(201);
        expect(res.body.sale.payment_method).toBe('DEBIT');
    });

    it('confirma somente uma venda ao receber dois pedidos iguais simultaneamente', async () => {
        const product = await api.createProduct({ code: 'IT-REPLAY', price: 10, stock: 10 });
        const payload = {
            requestId: randomUUID(),
            registerId,
            items: [{ productId: product.id, quantity: 2 }],
            paymentMethod: 'DEBIT',
        };
        const [first, retry] = await Promise.all([
            api.post('/api/sales', payload, api.token),
            api.post('/api/sales', payload, api.token),
        ]);
        expect(first.status).toBe(201);
        expect(retry.status).toBe(201);
        expect(retry.body.sale.id).toBe(first.body.sale.id);
        expect(Number((await one('SELECT stock FROM products WHERE id = $1', [product.id])).stock)).toBe(8);
        expect(Number((await one('SELECT COUNT(*) AS count FROM sale_payments WHERE sale_id = $1', [first.body.sale.id])).count)).toBe(1);
        const changed = await api.post('/api/sales', { ...payload, items: [{ productId: product.id, quantity: 1 }] }, api.token);
        expect(changed.status).toBe(409);
    });

    it('rejeita pagamentos divergentes sem movimentar o estoque', async () => {
        const product = await api.createProduct({ code: 'IT-AMOUNT', price: 10, stock: 10 });
        const result = await api.post('/api/sales', {
            items: [{ productId: product.id, quantity: 2 }],
            paymentMethod: 'CASH',
            payments: [{ method: 'CASH', amount: 15 }],
        }, api.token);
        expect(result.status).toBe(400);
        expect(Number((await one('SELECT stock FROM products WHERE id = $1', [product.id])).stock)).toBe(10);
    });

    it('não contabiliza Pix no dinheiro físico da gaveta', async () => {
        const product = await api.createProduct({ code: 'IT-PIX', price: 10, stock: 10 });
        const result = await api.post('/api/sales', {
            requestId: randomUUID(),
            registerId,
            items: [{ productId: product.id, quantity: 1 }],
            paymentMethod: 'PIX',
        }, api.token);

        expect(result.status).toBe(201);
        const register = await one('SELECT current_balance FROM cash_registers WHERE id = $1', [registerId]);
        expect(Number(register.current_balance)).toBe(100);
        expect((await one('SELECT method FROM sale_payments WHERE sale_id = $1', [result.body.sale.id])).method).toBe('PIX');
    });

    it('venda em dinheiro vincula o caixa, debita estoque uma única vez e atualiza o saldo', async () => {
        const res = await api.post('/api/sales', {
            items: [{ productId: ids['IT-CASH'], quantity: 2 }],
            paymentMethod: 'CASH',
        }, api.token);

        expect(res.status).toBe(201);
        saleIdCash = res.body.sale.id;

        // item 1: a venda precisa ficar ligada ao caixa aberto
        expect(res.body.sale.register_id).toBe(registerId);
        // item 1: a coluna discount precisa existir (o INSERT já a referencia)
        expect(Number(res.body.sale.discount)).toBe(0);

        // item 3: estoque debitado exatamente uma vez, e o kardex fecha com o estoque
        const product = await one('SELECT stock FROM products WHERE id = $1', [ids['IT-CASH']]);
        const kardex = await one(
            `SELECT balance_after FROM kardex
             WHERE product_id = $1 AND type = 'SALE'
             ORDER BY created_at DESC LIMIT 1`,
            [ids['IT-CASH']]
        );
        expect(Number(product.stock)).toBe(8);
        expect(Number(kardex.balance_after)).toBe(8);
        expect(Number(product.stock)).toBe(Number(kardex.balance_after));

        // item 2: o saldo do caixa acompanha a venda (100 de fundo + 20 vendidos)
        const register = await one('SELECT current_balance FROM cash_registers WHERE id = $1', [registerId]);
        expect(Number(register.current_balance)).toBe(120);
    });

    it('cancelamento restaura estoque e saldo do caixa exatamente uma vez', async () => {
        const res = await api.post(`/api/sales/${saleIdCash}/cancel`, { reason: 'teste de integracao' }, api.token);
        expect(res.status).toBe(200);

        const product = await one('SELECT stock FROM products WHERE id = $1', [ids['IT-CASH']]);
        expect(Number(product.stock)).toBe(10);

        const register = await one('SELECT current_balance FROM cash_registers WHERE id = $1', [registerId]);
        expect(Number(register.current_balance)).toBe(100);
    });

    it('suprimento de caixa atualiza o saldo exatamente uma vez', async () => {
        const res = await api.post('/api/register/transaction', {
            type: 'SUPPLY',
            amount: 50,
            description: 'suprimento teste',
        }, api.token);
        expect(res.status).toBe(200);

        const register = await one('SELECT current_balance FROM cash_registers WHERE id = $1', [registerId]);
        expect(Number(register.current_balance)).toBe(150);
    });

    it('venda sem caixa aberto é rejeitada com 400 e não mexe no estoque', async () => {
        const res = await api.post('/api/sales', {
            items: [{ productId: ids['IT-NOREG'], quantity: 1 }],
            paymentMethod: 'CASH',
        }, tokenNoRegister);

        expect(res.status).toBe(400);

        const product = await one('SELECT stock FROM products WHERE id = $1', [ids['IT-NOREG']]);
        expect(Number(product.stock)).toBe(10);
    });
});

const one = async (text: string, params: unknown[] = []) => {
    const res = await api.db.query(text, params as any);
    return res.rows[0];
};
