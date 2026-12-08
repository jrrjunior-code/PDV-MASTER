import { describe, it, expect } from 'vitest';
import { buildReceiptHtml } from './receiptHtml';

/**
 * Relatório item 21: reimpressão de cupom. Vendas concluídas continuam
 * auditáveis: o relatório de vendas imprime de novo qualquer venda (recibo
 * 80mm), inclusive itens, desconto, troco e operador.
 */

const sale = {
    id: 'a1b2c3d4-0000-4000-8000-000000000001',
    date: new Date('2026-11-08T14:30:00Z').toISOString(),
    items: [
        {
            id: 'p1',
            name: 'Arroz 5kg',
            code: '789000000001',
            qty: 2,
            total: 31.8,
            price: 15.9,
            cost: 10,
            stock: 5,
            ncm: '1006',
            cest: '',
            origin: '0',
            taxGroup: 'A',
            unit: 'UN',
            minStock: 2,
        },
        {
            id: 'p2',
            name: 'Feijão 1kg',
            code: '789000000002',
            qty: 1,
            total: 8.49,
            price: 8.49,
            cost: 5,
            stock: 9,
            ncm: '0713',
            cest: '',
            origin: '0',
            taxGroup: 'A',
            unit: 'UN',
            minStock: 3,
        },
    ],
    total: 40.29,
    subtotal: 42.29,
    discount: 2,
    paymentMethod: 'DEBIT' as const,
    fiscalStatus: 'AUTHORIZED' as const,
    operatorName: 'Maria',
    customerName: 'João da Silva',
};

describe('buildReceiptHtml (relatório item 21)', () => {
    it('imprime um item por linha com qty x preço unitário e total', () => {
        const html = buildReceiptHtml(sale);

        expect(html).toContain('Arroz 5kg');
        expect(html).toContain('2 x 15,90');
        expect(html).toContain('31,80');
        expect(html).toContain('Feijão 1kg');
    });

    it('mostra subtotal, desconto e total', () => {
        const html = buildReceiptHtml(sale);

        expect(html).toContain('42,29');
        expect(html).toContain('2,00');
        expect(html).toContain('40,29');
        expect(html).toContain('CUPOM NÃO FISCAL');
    });

    it('mostra operador, cliente, forma de pagamento e data/hora', () => {
        const html = buildReceiptHtml(sale);

        expect(html).toContain('Maria');
        expect(html).toContain('João da Silva');
        expect(html).toContain('DEBIT');
        expect(html).toContain('08/11/2026');
    });

    it('mostra troco e valor pago quando a venda é em dinheiro', () => {
        const cashSale = {
            ...sale,
            paymentMethod: 'CASH' as const,
            amountPaid: 50,
            change: 9.71,
        };
        const html = buildReceiptHtml(cashSale);

        expect(html).toContain('50,00');
        expect(html).toContain('9,71');
    });

    it('não traz troco quando não é venda em dinheiro', () => {
        const html = buildReceiptHtml(sale);

        expect(html).not.toContain('Troco');
    });

    it('inclui o id da venda para conciliação', () => {
        expect(buildReceiptHtml(sale)).toContain('00000000001');
    });
});
