// Tipos do Frente de Caixa (POS) — espelham o modelo do frontend legado.

export interface IProduct {
  id: string;
  code: string;
  name: string;
  price: number;
  cost?: number;
  stock: number;
  unit: string;
  barcode?: string;
  description?: string;
  imageUrl?: string | null;
}

export interface ICartItem extends IProduct {
  qty: number;
  total: number;
  /** Desconto em R$ aplicado à linha (limitado ao total bruto). */
  discount?: number;
}

/** Desconto global do carrinho, em R$ ou %. */
export interface ICartGlobalDiscount {
  type: 'AMOUNT' | 'PERCENT';
  value: number;
}

export interface ICustomer {
  id: string;
  name: string;
  document?: string;
  email?: string;
  phone?: string;
  address?: string;
}

export interface ISaleItem {
  id?: string;
  code?: string;
  name: string;
  unit?: string;
  price?: number;
  qty: number;
  total: number;
  discount?: number;
}

export type PaymentMethod = 'CREDIT' | 'DEBIT' | 'CASH' | 'PIX';

export interface ISalePayment {
  method: string;
  amount: number;
}

export interface ISale {
  id: string;
  date: string;
  items: ISaleItem[];
  total: number;
  subtotal: number;
  discount: number;
  paymentMethod: PaymentMethod;
  payments?: ISalePayment[];
  globalDiscount?: ICartGlobalDiscount;
  fiscalStatus: 'PENDING' | 'AUTHORIZED' | 'REJECTED' | 'OFFLINE';
  operatorId?: string;
  registerId?: string;
  accessKey?: string;
  customerId?: string;
  amountPaid?: number;
  change?: number;
}

export interface ISettings {
  company: {
    corporateName: string;
    fantasyName: string;
    cnpj: string;
    ie: string;
    address: string;
    phone: string;
  };
  fiscal: {
    environment: string;
  };
  payment: {
    pixKey: string;
    pixKeyType: string;
  };
  appearance: {
    logoUrl: string | null;
  };
  acbr?: {
    enabled: boolean;
  };
}

export interface ICashRegister {
  id: string;
  status: 'OPEN' | 'CLOSED' | 'COUNTING';
  openedAt: string;
  closedAt?: string;
  openingBalance: number;
  currentBalance: number;
  finalCount?: number;
  difference?: number;
  operatorId: string;
  operatorName?: string;
}

export interface IRegisterSummary {
  opening: number;
  salesCash: number;
  totalSales: number;
  supply: number;
  bleed: number;
  calculated: number;
}
