import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { startTestApi, TestApi } from '../test/harness.js';
import { customerRoutes } from './customers.js';
import { productRoutes } from './products.js';

/**
 * Cadastros (relatório itens 5 e 6):
 *  - item 5: documento de cliente é normalizado para dígitos antes do insert
 *    e documento inválido vira 400 (não 500 violando o CHECK do schema);
 *  - item 6: estoque inicial entra só na criação do produto e o endpoint de
 *    estoque aplica o movimento exatamente uma vez (kardex = fonte única).
 */

let api: TestApi;

beforeAll(async () => {
    api = await startTestApi([
        { path: '/api/customers', router: customerRoutes },
        { path: '/api/products', router: productRoutes }
    ]);
    for (const file of ['0003_suppliers.sql', '0005_nfe_inventory_units.sql', '0006_supplier_management.sql']) {
        await api.db.query(fs.readFileSync(path.join(process.cwd(), 'database/migrations', file), 'utf8'));
    }
}, 60000);

afterAll(async () => {
    await api?.close();
}, 30000);

const one = async (text: string, params: unknown[] = []) => {
    const res = await api.db.query(text, params as any);
    return res.rows[0];
};

describe('POST /api/customers — documento normalizado (item 5)', () => {
    it('aceita CPF com máscara e grava apenas os dígitos', async () => {
        const res = await api.post('/api/customers', {
            name: 'Cliente Mascara',
            document: '123.456.789-00',
        }, api.token);

        expect(res.status).toBe(201);
        expect(res.body.document).toBe('12345678900');
    });

    it('aceita CNPJ com máscara e grava apenas os dígitos', async () => {
        const res = await api.post('/api/customers', {
            name: 'Empresa Mascara',
            document: '12.345.678/0001-95',
        }, api.token);

        expect(res.status).toBe(201);
        expect(res.body.document).toBe('12345678000195');
    });

    it('rejeita documento com tamanho inválido com 400 (não 500)', async () => {
        const res = await api.post('/api/customers', {
            name: 'Cliente Ruim',
            document: 'abc123',
        }, api.token);

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/documento/i);
    });

    it('normaliza o documento também na atualização (PUT)', async () => {
        const created = await api.post('/api/customers', {
            name: 'Cliente PUT',
            document: '987.654.321-00',
        }, api.token);
        expect(created.status).toBe(201);

        const updated = await api.put(`/api/customers/${created.body.id}`, {
            document: '111.222.333-44',
        }, api.token);

        expect(updated.status).toBe(200);
        expect(updated.body.document).toBe('11122233344');
    });
});

describe('POST /products/:id/stock — estoque com fonte única (item 6)', () => {
    it('cria o produto com o estoque informado, sem movimento extra', async () => {
        const product = await api.createProduct({ code: 'CAD-NOVO', price: 10, stock: 10 });

        const row = await one('SELECT stock FROM products WHERE id = $1', [product.id]);
        expect(Number(row.stock)).toBe(10);

        const kardexCount = await one(
            'SELECT COUNT(*)::int AS n FROM kardex WHERE product_id = $1',
            [product.id]
        );
        expect(kardexCount.n).toBe(0);
    });

    it('SUPPLY debita o estoque exatamente uma vez e o kardex fecha com o saldo', async () => {
        const product = await api.createProduct({ code: 'CAD-SUPPLY', price: 10, stock: 10 });

        const res = await api.post(`/api/products/${product.id}/stock`, {
            quantity: 5,
            type: 'SUPPLY',
            documentRef: 'NF-1',
            notes: 'entrada teste',
        }, api.token);
        expect(res.status).toBe(200);
        expect(res.body.newStock).toBe(15);

        const row = await one('SELECT stock FROM products WHERE id = $1', [product.id]);
        expect(Number(row.stock)).toBe(15);

        const kardex = await one(
            `SELECT balance_after FROM kardex
             WHERE product_id = $1 ORDER BY created_at DESC LIMIT 1`,
            [product.id]
        );
        expect(Number(kardex.balance_after)).toBe(Number(row.stock));
    });

    it('ADJUSTMENT aplica o ajuste exatamente uma vez', async () => {
        const product = await api.createProduct({ code: 'CAD-ADJ', price: 10, stock: 10 });

        const res = await api.post(`/api/products/${product.id}/stock`, {
            quantity: 2,
            type: 'ADJUSTMENT',
        }, api.token);
        expect(res.status).toBe(200);

        const row = await one('SELECT stock FROM products WHERE id = $1', [product.id]);
        expect(Number(row.stock)).toBe(12);
    });
});

describe('Permissões e importações transacionais', () => {
    it('oculta estoque e custo e bloqueia a importação para o caixa', async () => {
        const cashier = await api.createUser('Caixa', 'caixa-permissoes@pdvmaster.br');
        const token = api.sign(cashier);
        const catalog = await api.get('/api/products', token);
        expect(catalog.status).toBe(200);
        expect(catalog.body[0]).not.toHaveProperty('stock');
        expect(catalog.body[0]).not.toHaveProperty('cost');
        const result = await api.post('/api/products/import', { products: [{ code: 'IT-CSV', name: 'Café' }] }, token);
        expect(result.status).toBe(403);
    });

    it('preserva o estoque se a coluna estiver vazia e registra o zero explícito', async () => {
        const product = await api.createProduct({ code: 'IT-CSV', price: 10, stock: 15 });
        const first = await api.post('/api/products/import', { products: [{ code: 'IT-CSV', name: 'Café' }] }, api.token);
        expect(first.status).toBe(200);
        expect(Number((await one('SELECT stock FROM products WHERE id = $1', [product.id])).stock)).toBe(15);
        const second = await api.post('/api/products/import', { products: [{ code: 'IT-CSV', name: 'Café', stock: 0 }] }, api.token);
        expect(second.status).toBe(200);
        expect(Number((await one('SELECT stock FROM products WHERE id = $1', [product.id])).stock)).toBe(0);
        expect(Number((await one('SELECT quantity FROM kardex WHERE product_id = $1', [product.id])).quantity)).toBe(-15);
    });

    it('grava fornecedor e estoque na mesma entrada de NF-e e impede duplicação', async () => {
        const accessKey = '1'.repeat(44);
        const invoice = {
            accessKey,
            supplier: { name: 'Fornecedor de teste', document: '12345678000195' },
            products: [{ code: 'IT-NFE', name: 'Farinha', quantity: 2.5, unit: 'KG', cost: 10, ncm: '11010010' }],
        };
        const first = await api.post('/api/products/invoice-entry', invoice, api.token);
        expect(first.status).toBe(201);
        expect(Number((await one("SELECT stock FROM products WHERE code = 'IT-NFE'")).stock)).toBe(2.5);
        const second = await api.post('/api/products/invoice-entry', invoice, api.token);
        expect(second.status).toBe(409);
        expect(Number((await one('SELECT count(*) AS n FROM kardex WHERE reference_doc = $1', [accessKey])).n)).toBe(1);
    });
});
