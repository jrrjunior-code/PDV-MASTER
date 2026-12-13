import { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import { ICartItem, ICartGlobalDiscount, IProduct } from '../../types';

// Relatório item 20: o carrinho agora carrega desconto por item (R$,
// limitado ao valor da linha) e desconto global (R$ ou %), aplicado sobre
// o restante. O `total` é sempre o líquido cobrado e `subtotal` é a soma
// bruta das linhas — o backend valida os mesmos limites (salePricing).

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

export const useCart = () => {
  const [cart, setCart] = useState<ICartItem[]>([]);
  const [globalDiscount, setGlobalDiscountState] = useState<ICartGlobalDiscount | null>(null);
  const cartEndRef = useRef<HTMLDivElement>(null);

  // Linha bruta: preço x quantidade (item.total é a linha líquida)
  const subtotal = useMemo(() =>
    cart.reduce((acc, item) => acc + (item.price ?? 0) * (item.qty ?? 0), 0),
    [cart]
  );

  const itemDiscounts = useMemo(() =>
    round2(cart.reduce((acc, item) => acc + Math.max(0, Math.min(item.discount || 0, item.total ?? (item.price ?? 0) * (item.qty ?? 0))), 0)),
    [cart]
  );

  // Restante após os descontos por item — base do desconto global
  const remaining = useMemo(() => round2(subtotal - itemDiscounts), [subtotal, itemDiscounts]);

  const globalDiscountAmount = useMemo(() => {
    if (!globalDiscount) return 0;

    if (globalDiscount.type === 'PERCENT') {
      return round2(remaining * (globalDiscount.value / 100));
    }

    return globalDiscount.value;
  }, [globalDiscount, remaining]);

  useEffect(() => {
    if (!cart.length || remaining <= 0) setGlobalDiscountState(null);
    else if (globalDiscount?.type === 'AMOUNT' && globalDiscount.value >= remaining) {
      setGlobalDiscountState(remaining > 0.01 ? { type: 'AMOUNT', value: round2(remaining - 0.01) } : null);
    }
  }, [cart.length, remaining, globalDiscount]);

  const total = useMemo(() =>
    Math.max(0, round2(remaining - globalDiscountAmount)),
    [remaining, globalDiscountAmount]
  );

  const discountTotal = useMemo(() =>
    round2(itemDiscounts + globalDiscountAmount),
    [itemDiscounts, globalDiscountAmount]
  );

  useEffect(() => {
    if (cart.length > 0) {
      cartEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [cart]);

  const addToCart = useCallback((product: IProduct) => {
    setCart(prev => {
      const existing = prev.find(p => p.id === product.id);
      if (existing) {
        return prev.map(p =>
          p.id === product.id
            ? { ...p, qty: p.qty + 1, total: (p.qty + 1) * p.price }
            : p
        );
      }
      return [...prev, { ...product, qty: 1, total: product.price, discount: 0 }];
    });
  }, []);

  const updateItemQuantity = useCallback((productId: string, newQty: number) => {
    setCart(prev =>
      prev.map(p => {
        if (p.id === productId) {
          if (newQty <= 0) {
            return null; // Marcar para remoção
          }
          return { ...p, qty: newQty, total: newQty * p.price };
        }
        return p;
      }).filter((p): p is ICartItem => p !== null)
    );
  }, []);

  // Relatório item 20: desconto em R$ da linha — psuficiente: fica no teto
  // do valor bruto da linha; negativo é descartado.
  const applyItemDiscount = useCallback((productId: string, discount: number) => {
    setCart(prev =>
      prev.map(p => {
        if (p.id !== productId) return p;
        const lineTotal = round2((p.price ?? 0) * (p.qty ?? 0));
        const safe = discount < 0 ? 0 : Math.min(round2(discount), lineTotal);
        return { ...p, discount: safe };
      })
    );
  }, []);

  // Global: %-fora-da-faixa e R$ acima do restante (menos R$ 0,01, para o
  // total nunca fechar negativo/zero — o backend rejeita total <= 0).
  const setGlobalDiscount = useCallback((discount: ICartGlobalDiscount | null) => {
    if (!discount || discount.value == null || discount.value === undefined) {
      setGlobalDiscountState(null);
      return;
    }

    if (discount.type === 'PERCENT') {
      const value = round2(discount.value);
      if (value < 0 || value > 100) return;
      setGlobalDiscountState({ type: 'PERCENT', value });
      return;
    }

    if (discount.type === 'AMOUNT') {
      const value = round2(discount.value);
      if (value < 0) return;
      const capped = Math.max(0.01, Math.min(value, round2(remaining - 0.01)));
      setGlobalDiscountState({ type: 'AMOUNT', value: round2(capped) });
      return;
    }

    setGlobalDiscountState(null);
  }, [remaining]);

  const removeLastItem = useCallback(() => {
    setCart(prev => prev.slice(0, -1));
  }, []);

  const clearCart = useCallback(() => {
    setCart([]);
    setGlobalDiscountState(null);
  }, []);

  return {
    cart,
    cartEndRef,
    total,
    subtotal,
    itemDiscounts,
    globalDiscount,
    globalDiscountAmount,
    discountTotal,
    addToCart,
    updateItemQuantity,
    applyItemDiscount,
    setGlobalDiscount,
    removeLastItem,
    clearCart,
  };
};
