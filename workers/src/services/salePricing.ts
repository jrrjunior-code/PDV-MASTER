/**
 * SalePricing — validação e cálculo de preços de venda (porta de
 * worker/src/services/salePricing.ts para o Worker D1).
 *
 * O preço enviado pelo cliente é apenas conferido contra a tabela de
 * produtos; nunca é usado como valor cobrado. Descontos por item (R$) e
 * desconto global (R$ ou %) são validados individualmente.
 */

export interface RequestedSaleItem {
  productId: string;
  quantity: number;
  price?: number;
  discount?: number;
}

export interface StockedProduct {
  id: string;
  code?: string;
  name: string;
  stock: number;
  price: number;
}

export interface PricedSaleItem {
  item: RequestedSaleItem;
  product: StockedProduct;
  unitPrice: number;
  itemTotal: number;
  itemDiscount: number;
}

export interface GlobalDiscount {
  type: 'AMOUNT' | 'PERCENT';
  value: number;
}

export interface PricedSale {
  pricedItems: PricedSaleItem[];
  subtotal: number;
  totalDiscount: number;
  globalDiscount: number;
  total: number;
}

export const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

export class SalePricingError extends Error {
  constructor(message: string, public readonly statusCode: number) {
    super(message);
    this.name = 'SalePricingError';
  }
}

export function priceSale(
  items: RequestedSaleItem[],
  products: Array<StockedProduct | undefined>,
  globalDiscount?: GlobalDiscount
): PricedSale {
  const pricedItems: PricedSaleItem[] = [];
  let subtotal = 0;
  let itemDiscountTotal = 0;

  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    const product = products[index];

    if (!item) {
      throw new SalePricingError('Item de venda inválido', 400);
    }

    if (!product) {
      throw new SalePricingError(`Produto ${item.productId} não encontrado ou inativo`, 400);
    }

    if (product.stock < item.quantity) {
      throw new SalePricingError(`Estoque insuficiente para produto ${product.name}`, 400);
    }

    if (item.price !== undefined && Math.abs(product.price - Number(item.price)) > 0.005) {
      throw new SalePricingError(
        `Preço divergente em "${product.name}": tabela ${product.price.toFixed(2)}, ` +
        `vendido ${Number(item.price).toFixed(2)}. Recarregue os produtos.`,
        409
      );
    }

    const itemDiscount = round2(Number(item.discount) || 0);
    const itemTotal = round2(product.price * item.quantity);

    if (itemDiscount < 0) {
      throw new SalePricingError(`Desconto inválido em "${product.name}"`, 400);
    }

    if (itemDiscount > itemTotal) {
      throw new SalePricingError(
        `Desconto maior que o valor do item "${product.name}" ` +
        `(item ${itemTotal.toFixed(2)}, desconto ${itemDiscount.toFixed(2)})`,
        400
      );
    }

    subtotal = round2(subtotal + itemTotal);
    itemDiscountTotal = round2(itemDiscountTotal + itemDiscount);
    pricedItems.push({ item, product, unitPrice: product.price, itemTotal, itemDiscount });
  }

  const remaining = round2(subtotal - itemDiscountTotal);
  let globalDiscountAmount = 0;

  if (globalDiscount) {
    const value = round2(Number(globalDiscount.value) || 0);

    if (globalDiscount.type === 'PERCENT') {
      if (value < 0 || value > 100) {
        throw new SalePricingError('Desconto global em % deve estar entre 0 e 100', 400);
      }
      globalDiscountAmount = round2(remaining * (value / 100));
    } else if (globalDiscount.type === 'AMOUNT') {
      if (value < 0) {
        throw new SalePricingError('Desconto global inválido', 400);
      }
      if (value > remaining) {
        throw new SalePricingError(
          `Desconto global maior que o restante dos itens (${remaining.toFixed(2)}, desconto ${value.toFixed(2)})`,
          400
        );
      }
      globalDiscountAmount = value;
    } else {
      throw new SalePricingError('Tipo de desconto global inválido', 400);
    }
  }

  const totalDiscount = round2(itemDiscountTotal + globalDiscountAmount);
  const total = round2(remaining - globalDiscountAmount);

  if (total <= 0) {
    throw new SalePricingError('O total da venda deve ser maior que zero', 400);
  }

  return { pricedItems, subtotal, totalDiscount, globalDiscount: globalDiscountAmount, total };
}
