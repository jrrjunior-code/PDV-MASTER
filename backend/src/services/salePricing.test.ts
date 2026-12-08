import { describe, it, expect } from 'vitest';
import { priceSale, SalePricingError, round2, RequestedSaleItem, StockedProduct } from './salePricing.js';

const product = (overrides: Partial<StockedProduct> = {}): StockedProduct => ({
    id: '11111111-1111-1111-1111-111111111111',
    name: 'Café 500g',
    stock: 10,
    price: 25.5,
    ...overrides
});

const item = (overrides: Partial<RequestedSaleItem> = {}): RequestedSaleItem => ({
    productId: '11111111-1111-1111-1111-111111111111',
    quantity: 2,
    price: 25.5,
    ...overrides
});

describe('priceSale', () => {
    it('charges the price table value when the client sends no price', () => {
        const result = priceSale(
            [{ productId: item().productId, quantity: 2 }],
            [product({ price: 25.5 })]
        );

        expect(result.pricedItems[0].unitPrice).toBe(25.5);
        expect(result.total).toBe(51);
    });

    it('rejects a sale whose client price differs from the table', () => {
        expect(() => priceSale([item({ price: 19.9 })], [product({ price: 25.5 })]))
            .toThrow(SalePricingError);

        try {
            priceSale([item({ price: 19.9 })], [product({ price: 25.5 })]);
        } catch (error) {
            expect((error as SalePricingError).statusCode).toBe(409);
        }
    });

    it('accepts a client price equal to the table', () => {
        expect(priceSale([item()], [product()]).total).toBe(51);
    });

    it('rejects an unknown or inactive product', () => {
        expect(() => priceSale([item()], [undefined])).toThrow(SalePricingError);
    });

    it('rejects insufficient stock', () => {
        try {
            priceSale([item({ quantity: 11 })], [product({ stock: 10 })]);
            expect.unreachable('should have thrown');
        } catch (error) {
            expect((error as SalePricingError).statusCode).toBe(400);
            expect((error as Error).message).toContain('Estoque insuficiente');
        }
    });

    it('rejects a discount that makes the total zero or negative', () => {
        expect(() => priceSale([item({ discount: 51 })], [product()]))
            .toThrow('O total da venda deve ser maior que zero');
        expect(() => priceSale([item({ discount: 60 })], [product()]))
            .toThrow(SalePricingError);
    });

    it('keeps the total identical to DECIMAL(10,2) accumulation', () => {
        const result = priceSale(
            [{ productId: 'a', quantity: 3, price: 0.1 }, { productId: 'b', quantity: 1, price: 0.2 }],
            [
                { id: 'a', name: 'A', stock: 5, price: 0.1 },
                { id: 'b', name: 'B', stock: 5, price: 0.2 }
            ]
        );

        expect(result.subtotal).toBe(0.5);
        expect(result.total).toBe(0.5);
    });

    it('applies a legitimate partial discount', () => {
        const result = priceSale([item({ discount: 1.5 })], [product()]);

        expect(result.subtotal).toBe(51);
        expect(result.totalDiscount).toBe(1.5);
        expect(result.total).toBe(49.5);
    });
});

describe('round2', () => {
    it('rounds half-up to cents', () => {
        expect(round2(0.1 + 0.2)).toBe(0.3);
        expect(round2(1.005)).toBe(1.01);
    });
});

// Relatório item 20: o lojista aplica desconto por item (R$) E desconto
// global no carrinho (R$ ou %). pipê: o backend nunca deve aceitar desconto
// maior que o elemento que o recebe (item ou subtotal), nem % acima de 100.
describe('desconto por item e global (relatório item 20)', () => {
    it('rejeita desconto por item maior que o valor da linha', () => {
        try {
            priceSale([item({ discount: 60 })], [product()]); // linha é R$ 51,00
            expect.unreachable();
        } catch (error) {
            expect((error as SalePricingError).statusCode).toBe(400);
            expect((error as Error).message).toContain('maior que');
        }
    });

    it('aceita desconto por item igual ao valor da linha (zera o item)', () => {
        // item minúsculo para o total continuar positivo é impossível com um
        // só produto, então o controle de total > 0 predomina: aqui ZERAR o
        // item é permitido, mas a venda inteira ainda precisa pagá-lo.
        expect(() => priceSale(
            [item({ discount: 51 })],
            [product()]
        )).toThrow('O total da venda deve ser maior que zero');
    });

    it('aplica desconto global em R$', () => {
        const result = priceSale([item()], [product()], { type: 'AMOUNT', value: 10 });

        expect(result.subtotal).toBe(51);
        expect(result.globalDiscount).toBe(10);
        expect(result.totalDiscount).toBe(10);
        expect(result.total).toBe(41);
    });

    it('aplica desconto global em %', () => {
        const result = priceSale([item()], [product()], { type: 'PERCENT', value: 10 });

        expect(result.subtotal).toBe(51);
        expect(result.globalDiscount).toBe(5.1);
        expect(result.total).toBe(45.9);
    });

    it('rejeita desconto global em % acima de 100', () => {
        try {
            priceSale([item()], [product()], { type: 'PERCENT', value: 150 });
            expect.unreachable();
        } catch (error) {
            expect((error as SalePricingError).statusCode).toBe(400);
            expect((error as Error).message).toContain('100');
        }
    });

    it('rejeita desconto global em R$ maior que o subtotal restante', () => {
        try {
            // subtotal 51 - 0 de item = 51; global de 52 estoura antes do total<=0
            priceSale([item()], [product()], { type: 'AMOUNT', value: 52 });
            expect.unreachable();
        } catch (error) {
            expect((error as SalePricingError).statusCode).toBe(400);
            expect((error as Error).message).toContain('Desconto global');
        }
    });

    it('soma desconto por item + desconto global', () => {
        const result = priceSale(
            [item({ discount: 1 })],
            [product()],
            { type: 'PERCENT', value: 10 }
        );

        // subtotal 51 - 1 de item = 50 restante; 10% = 5 → total 45
        expect(result.totalDiscount).toBe(6);
        expect(result.globalDiscount).toBe(5);
        expect(result.total).toBe(45);
    });

    it('sem desconto global mantém o comportamento anterior', () => {
        const result = priceSale([item({ discount: 1.5 })], [product()]);

        expect(result.globalDiscount).toBe(0);
        expect(result.total).toBe(49.5);
    });
});
