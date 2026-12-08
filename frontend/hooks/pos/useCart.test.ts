import { describe, it, expect } from 'vitest';
import { act } from 'react';
import { renderHook } from '@testing-library/react';
import { useCart } from './useCart';
import { IProduct } from '../../types';

/**
 * Relatório item 20: desconto no carrinho — por item (R$, limitado ao valor
 * da linha) e global (R$ ou %). O total exibido no POS passa a ser o líquido
 * e o subtotal/total de desconto seguem separados para o backend auditar.
 */

const product = (overrides: Partial<IProduct> = {}): IProduct => ({
    id: '11111111-1111-1111-1111-111111111111',
    code: '789000000001',
    name: 'Café 500g',
    price: 25.5,
    cost: 12,
    stock: 10,
    ncm: '0901',
    cest: '',
    origin: '0',
    taxGroup: 'A',
    unit: 'UN',
    minStock: 2,
    ...overrides
});

const actAdd = (result: any, p: IProduct, times = 1) => {
    for (let i = 0; i < times; i++) {
        act(() => result.current.addToCart(p));
    }
};

describe('useCart com descontos (relatório item 20)', () => {
    it('sem desconto: total é a soma bruta das linhas', () => {
        const { result } = renderHook(() => useCart());

        actAdd(result, product());
        actAdd(result, product({ id: '22222222-2222-2222-2222-222222222222', name: 'Açúcar', price: 7 }), 2);

        expect(result.current.subtotal).toBe(25.5 + 14);
        expect(result.current.total).toBe(25.5 + 14);
        expect(result.current.discountTotal).toBe(0);
    });

    it('desconto por item R$ reduz o total da linha e é limitado ao valor da linha', () => {
        const { result } = renderHook(() => useCart());

        actAdd(result, product());
        act(() => result.current.applyItemDiscount(product().id, 5));

        expect(result.current.itemDiscounts).toBe(5);
        expect(result.current.subtotal).toBe(25.5);
        expect(result.current.total).toBe(20.5);

        // acima do valor da linha: fica no teto
        act(() => result.current.applyItemDiscount(product().id, 100));
        expect(result.current.itemDiscounts).toBe(25.5);
        expect(result.current.total).toBe(0);
    });

    it('desconto negativo é ignorado', () => {
        const { result } = renderHook(() => useCart());

        actAdd(result, product());
        act(() => result.current.applyItemDiscount(product().id, -3));
        expect(result.current.itemDiscounts).toBe(0);
    });

    it('desconto global em % é aplicado sobre o restante', () => {
        const { result } = renderHook(() => useCart());

        actAdd(result, product());
        act(() => result.current.applyItemDiscount(product().id, 5));
        act(() => result.current.setGlobalDiscount({ type: 'PERCENT', value: 10 }));

        // 25.5 - 5 = 20.5 restante; 10% = 2.05 → total 18.45
        expect(result.current.globalDiscountAmount).toBe(2.05);
        expect(result.current.discountTotal).toBe(7.05);
        expect(result.current.total).toBeCloseTo(18.45);
    });

    it('desconto global em % > 100 é rejeitado', () => {
        const { result } = renderHook(() => useCart());

        actAdd(result, product());
        act(() => result.current.setGlobalDiscount({ type: 'PERCENT', value: 150 }));
        expect(result.current.globalDiscount).toBeNull();

        act(() => result.current.setGlobalDiscount({ type: 'PERCENT', value: -5 }));
        expect(result.current.globalDiscount).toBeNull();
    });

    it('desconto global em R$ é limitado ao restante e nunca nega o total', () => {
        const { result } = renderHook(() => useCart());

        actAdd(result, product());
        act(() => result.current.setGlobalDiscount({ type: 'AMOUNT', value: 999 }));
        // limitado: restante é 25.5 (sem desconto por item) — mas o total não
        // pode ficar negativo/zero: fica 0.00? Não: sem desconto por item, o
        // teto é o subtotal, porém total <= 0 é inválido → clampa para < subtotal.
        expect(result.current.globalDiscountAmount).toBeLessThan(25.5);
        expect(result.current.total).toBeGreaterThan(0);
    });

    it(' troco de tipo R$/% recalcula o global', () => {
        const { result } = renderHook(() => useCart());

        actAdd(result, product());
        act(() => result.current.setGlobalDiscount({ type: 'AMOUNT', value: 10 }));
        act(() => result.current.setGlobalDiscount({ type: 'PERCENT', value: 20 }));

        expect(result.current.globalDiscountAmount).toBeCloseTo(5.1);
        expect(result.current.total).toBeCloseTo(20.4);
    });

    it('clearCart zera descontos', () => {
        const { result } = renderHook(() => useCart());

        actAdd(result, product());
        act(() => result.current.setGlobalDiscount({ type: 'PERCENT', value: 10 }));
        act(() => result.current.clearCart());

        expect(result.current.cart).toHaveLength(0);
        expect(result.current.globalDiscount).toBeNull();
        expect(result.current.total).toBe(0);
        expect(result.current.discountTotal).toBe(0);
    });
});
