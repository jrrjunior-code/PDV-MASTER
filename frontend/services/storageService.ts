import { IProduct, IKardexEntry, ISale, TransactionType, ICustomer, IFinancialRecord, IUser, ISettings, ICashRegister, ICashTransaction, ISupplier } from '../types';
import { AuditService } from './auditService';
import { apiService } from './apiService';

// --- INITIAL SEED DATA ---
const DEFAULT_SETTINGS: ISettings = {
  id: '1',
  company: {
    corporateName: 'Minha Loja LTDA',
    fantasyName: 'PDV MASTER Supermercados',
    cnpj: '00.000.000/0001-00',
    ie: '',
    taxRegime: '1',
    address: 'Rua Exemplo, 1000 - Centro, SP',
    phone: '(11) 90000-0000'
  },
  fiscal: {
    environment: '2',
    nfeSeries: 1,
    nfceSeries: 1,
    cscId: '000001',
    cscToken: 'TOKEN-DE-HOMOLOGACAO-SEFAZ'
  },
  payment: {
    pixKey: '00.000.000/0001-00',
    pixKeyType: 'CNPJ'
  },
  appearance: {
    logoUrl: null,
    primaryColor: '#0ea5e9'
  },
  acbr: {
    host: 'localhost',
    port: 3434,
    enabled: false
  }
};

const KEYS = {
  SESSION: 'pdv_master_session',
  TOKEN: 'token'
};

/**
 * O backend devolve caixa em snake_case (opening_balance, opened_at…), mas o
 * POS/relatórios leem ICashRegister em camelCase (openingBalance, openedAt…) —
 * daí o `Invalid Date`/`NaN` nos cupons (relatório item 8).
 */
const normalizeRegister = (raw: any): ICashRegister | null => {
  if (!raw) return null;
  const num = (...keys: (string | undefined)[]): number | undefined => {
    for (const key of keys) {
      const value = key ? raw[key] : undefined;
      if (value !== undefined && value !== null && value !== '') return Number(value);
    }
    return undefined;
  };
  return {
    ...raw,
    id: raw.id,
    status: raw.status,
    openedAt: raw.openedAt ?? raw.opened_at,
    closedAt: raw.closedAt ?? raw.closed_at,
    operatorId: raw.operatorId ?? raw.operator_id,
    operatorName: raw.operatorName ?? raw.operator_name,
    openingBalance: num('openingBalance', 'opening_balance') ?? 0,
    currentBalance: num('currentBalance', 'current_balance') ?? 0,
    finalCount: num('finalCount', 'final_count'),
    difference: num('difference', 'difference')
  } as ICashRegister;
};

export const StorageService = {
  // --- AUTH (LOCAL BACKEND) ---
  login: async (email: string, password: string): Promise<IUser> => {
    try {
      const response = await apiService.post('/auth/login', { email, password });

      if (!response || !response.token) {
        throw new Error('Resposta de autenticação inválida.');
      }

      const { user, token } = response;

      localStorage.setItem(KEYS.TOKEN, token);
      localStorage.setItem(KEYS.SESSION, JSON.stringify(user));

      AuditService.log('LOGIN', `Acesso realizado: ${user.name}`, 'INFO', user);
      return user;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Erro ao autenticar.';
      console.error('Login error:', message);
      throw new Error(message);
    }
  },

  logout: async () => {
    const user = StorageService.getCurrentUser();
    if (user) AuditService.log('LOGOUT', `Saída do sistema: ${user.name}`, 'INFO');
    const revocation = navigator.onLine && user ? apiService.post('/auth/logout').catch(() => undefined) : undefined;
    localStorage.removeItem(KEYS.TOKEN);
    localStorage.removeItem(KEYS.SESSION);
    const cleanup = typeof indexedDB === 'undefined' ? undefined : import('./offlineCacheService')
      .then(({ default: cache }) => cache.clearAll()).catch(() => undefined);
    await Promise.all([revocation, cleanup]);
  },

  changeInitialPassword: async (currentPassword: string, newPassword: string, confirmPassword: string) => {
    await apiService.post('/auth/change-password', { currentPassword, newPassword, confirmPassword });
    localStorage.removeItem(KEYS.TOKEN);
    localStorage.removeItem(KEYS.SESSION);
  },

  getCurrentUser: (): IUser | null => {
    const data = localStorage.getItem(KEYS.SESSION);
    return data ? JSON.parse(data) : null;
  },

  // --- SETTINGS (LOCAL BACKEND) ---
  getSettings: async (): Promise<ISettings> => {
    try {
      const data = await apiService.get('/settings');
      if (!data) return DEFAULT_SETTINGS;

      const settings: any = { ...DEFAULT_SETTINGS };
      if (data.company) settings.company = data.company;
      if (data.fiscal) settings.fiscal = data.fiscal;
      if (data.payment) settings.payment = data.payment;
      if (data.app_logo_path) settings.appearance.logoUrl = data.app_logo_path;
      if (data.acbr) settings.acbr = data.acbr;

      return settings;
    } catch (error) {
      console.error('Error fetching settings:', error);
      return DEFAULT_SETTINGS;
    }
  },

  saveSettings: async (settings: ISettings) => {
    const updates = {
      company: settings.company,
      fiscal: settings.fiscal,
      payment: settings.payment,
      acbr: settings.acbr
    };

    await apiService.post('/settings/batch', { settings: updates });
    AuditService.log('SETTINGS_CHANGE', 'Configurações do sistema alteradas no Backend Local', 'WARNING');
  },

  // --- PRODUCTS (LOCAL BACKEND) ---
  getProducts: async ({ requireCurrent = false } = {}): Promise<IProduct[]> => {
    try {
      if (requireCurrent && !navigator.onLine) {
        throw new Error('Conecte-se à internet para exportar o estoque atual.');
      }
      const products = await apiService.get('/products?active=true');
      if (!Array.isArray(products)) {
        throw new Error('O servidor retornou uma lista de produtos inválida.');
      }
      return products;
    } catch (error) {
      if (requireCurrent) throw error;
      console.error('Error fetching products:', error);
      return [];
    }
  },

  // Devolve a linha do servidor: um produto novo só ganha id no banco, e o
  // chamador (ex.: importação de NF-e) precisa desse id para o movimento de
  // estoque subsequente (relatório item 6).
  saveProduct: async (product: IProduct): Promise<IProduct> => {
    const saved: IProduct | undefined = product.id
      ? await apiService.put(`/products/${product.id}`, product)
      : await apiService.post('/products', product);
    AuditService.log('STOCK_UPDATE', `Produto salvo no Backend Local: ${product.name}`, 'INFO');
    return saved && saved.id ? saved : product;
  },

  // --- SALES (LOCAL BACKEND) ---
createSale: async (sale: ISale & { payments?: { method: string; amount: number }[] }): Promise<ISale | null> => {
        // Map frontend sale to backend sale format
        const backendSale = {
            requestId: sale.id,
            registerId: sale.registerId,
            items: sale.items.map(item => ({
                productId: item.id,
                quantity: item.qty,
                price: item.price,
                discount: item.discount ?? 0
            })),
            // Relatório item 20: desconto global (R$ ou %) — total/discount
            // enviados são apenas conferência: o backend recalcula tudo.
            discount: sale.globalDiscount,
            customerId: sale.customerId,
            paymentMethod: sale.paymentMethod,
            payments: sale.payments,
            notes: `Venda #${sale.id.slice(0, 8)}`
        };

        let response;
        try {
            response = await apiService.post('/sales', backendSale);
        } catch (error) {
            if (!(error instanceof TypeError) || !sale.operatorId || !sale.registerId) throw error;
            const { default: SyncService } = await import('./syncService');
            SyncService.queueOperation('CREATE', 'SALES', {
                endpoint: '/sales', data: backendSale, operatorId: sale.operatorId,
            });
            return { ...sale, synced: 0 };
        }
        AuditService.log('SALE_COMPLETE', `Venda #${sale.id?.slice(0, 8) || 'UNKNOWN'} salva no Backend Local`, 'INFO');

        // O backend devolve { sale, items } em snake_case, com os itens fora do sale.
        // O recibo do POS lê lastSale.items[].name/qty/total e lastSale.paymentMethod,
        // então o shape precisa ser normalizado aqui ou o render do recibo quebra.
        const serverSale = response?.sale;
        if (!serverSale) return null;

        return {
            ...sale,
            id: serverSale.id,
            date: serverSale.date ?? sale.date,
            total: serverSale.total,
            subtotal: serverSale.subtotal,
            discount: serverSale.discount,
            paymentMethod: serverSale.payment_method ?? sale.paymentMethod,
            operatorId: serverSale.operator_id ?? sale.operatorId,
            registerId: serverSale.register_id ?? sale.registerId,
            customerId: serverSale.customer_id ?? sale.customerId,
            fiscalStatus: serverSale.fiscal_status ?? 'PENDING',
            accessKey: serverSale.access_key,
            payments: response.payments || sale.payments,
            items: (response.items ?? []).map((item: any) => ({
                id: item.product_id,
                code: item.product_code,
                name: item.product_name,
                price: item.unit_price,
                qty: item.quantity,
                total: item.total
            }))
        };
    },

  // --- CUSTOMERS (LOCAL BACKEND) ---
  getCustomers: async (search?: string): Promise<ICustomer[]> => {
    try {
      const customers = await apiService.get('/customers?active=true' + (search ? `&search=${encodeURIComponent(search)}` : ''));
      return customers || [];
    } catch (error) {
      console.error('Error fetching customers:', error);
      return [];
    }
  },

  saveCustomer: async (customer: Omit<ICustomer, 'id'> & { id?: string }) => {
    if (customer.id) {
      await apiService.put(`/customers/${customer.id}`, customer);
    } else {
      await apiService.post('/customers', customer);
    }
    AuditService.log('CUSTOMER_UPDATE', `Cliente salvo no Backend Local: ${customer.name}`, 'INFO');
  },

  getSuppliers: async (): Promise<ISupplier[]> => apiService.get('/suppliers'),

  getSupplierByDocument: async (document: string): Promise<ISupplier | null> => {
    const suppliers = await apiService.get(`/suppliers?document=${encodeURIComponent(document)}`);
    return suppliers[0] ?? null;
  },

  saveSupplier: async (supplier: Partial<ISupplier>): Promise<ISupplier> => apiService.post('/suppliers', supplier),

  importInvoiceEntry: async (invoice: import('./nfeService').INfeData) => {
    await apiService.post('/products/invoice-entry', invoice);
  },

  // --- FINANCE (LOCAL BACKEND) ---
  getFinancialRecords: async (): Promise<IFinancialRecord[]> => {
    const page = await StorageService.getFinancialRecordsPage(1);
    return page.records;
  },

  getFinancialRecordsPage: async (page: number): Promise<{
    records: IFinancialRecord[];
    totals: { income: number; expense: number };
    pagination: { page: number; totalPages: number };
  }> => apiService.get(`/finance?page=${page}`),

  addFinancialRecord: async (record: IFinancialRecord) => {
    await apiService.post('/finance', record);
    AuditService.log('FINANCE_UPDATE', `Lançamento financeiro salvo: ${record.description}`, 'INFO');
  },

  // --- CASH REGISTER (LOCAL BACKEND) ---
  getCurrentRegister: async (operatorId: string): Promise<ICashRegister | null> => {
    try {
      const register = await apiService.get(`/register/current`);
      return normalizeRegister(register);
    } catch (error) {
      return null;
    }
  },

  getLastClosedRegister: async (): Promise<ICashRegister | null> => {
    try {
      const registers = await apiService.get('/register/closed');
      return registers.length > 0 ? normalizeRegister(registers[0]) : null;
    } catch (error) {
      return null;
    }
  },

  // Somente administradores: caixas abertos de todos os operadores.
  getOpenRegisters: async (): Promise<ICashRegister[]> => {
    try {
      const registers = await apiService.get('/register/open');
      return (Array.isArray(registers) ? registers : [])
        .map((register: any) => normalizeRegister(register))
        .filter(Boolean) as ICashRegister[];
    } catch (error) {
      console.error('Error fetching open registers:', error);
      return [];
    }
  },

  openRegister: async (openingBalance: number, operatorId: string): Promise<ICashRegister> => {
    const response = await apiService.post('/register/open', { openingBalance });
    AuditService.log('REGISTER_OPEN', `Caixa aberto no Backend Local com R$ ${openingBalance.toFixed(2)}`, 'INFO');
    return normalizeRegister(response.register)!;
  },

  closeRegister: async (registerId: string, userCountedAmount: number): Promise<ICashRegister | null> => {
    const response = await apiService.post('/register/close', { userCountedAmount });
    AuditService.log('REGISTER_CLOSE', 'Caixa fechado.', 'INFO');
    return normalizeRegister(response?.register);
  },

  // Fechamento forçado (administrador): usa o saldo do sistema como contagem
  // física, sem exigir o operador do caixa.
  forceCloseRegister: async (registerId: string): Promise<ICashRegister | null> => {
    const response = await apiService.post(`/register/${registerId}/force-close`);
    AuditService.log('REGISTER_CLOSE', 'Caixa encerrado pelo administrador (fechamento forçado).', 'WARNING');
    return normalizeRegister(response?.register);
  },

  getRegisterSummary: async (registerId: string) => {
    try {
      const { register, transactions, totalSales } = await apiService.get(`/register/${registerId}/summary`);
      const sum = (type: string) => transactions.reduce(
        (cents: number, tx: ICashTransaction) =>
          tx.type === type ? cents + Math.round(Number(tx.amount) * 100) : cents, 0
      ) / 100;
      const summary = {
        opening: Number(register.openingBalance ?? register.opening_balance),
        calculated: Number(register.currentBalance ?? register.current_balance),
        salesCash: sum('SALE'),
        supply: sum('SUPPLY'),
        bleed: sum('BLEED'),
        totalSales: Number(totalSales),
      };
      if (!Object.values(summary).every(Number.isFinite)) throw new Error('Resumo de caixa inválido');
      return summary;
    } catch (error) {
      console.error('Error fetching register summary:', error);
      return null;
    }
  },

  addCashTransaction: async (tx: ICashTransaction) => {
    await apiService.post('/register/transaction', tx);
  },

  // --- REPORTS (LOCAL BACKEND) ---
  getSales: async (): Promise<ISale[]> => {
    const response = await apiService.get('/sales');
    return response.sales || [];
  },

  getSalesByPeriod: async (start: string, end: string): Promise<ISale[]> => {
    const response = await apiService.get(`/sales?startDate=${start}&endDate=${end}`);
    return response.sales || [];
  },

  // Reimpressão de cupom (relatório item 21): GET /api/sales/:id mapeado
  // para o formato do cupom (items com name/qty/price do ICartItem).
  getSaleById: async (id: string) => {
    try {
      const data = await apiService.get(`/sales/${id}`);
      const sale = data?.sale || {};

      return {
        ...sale,
        date: sale.date ?? sale.created_at,
        paymentMethod: sale.payment_method ?? sale.paymentMethod,
        operatorName: sale.operator_name ?? sale.operatorName,
        customerName: sale.customer_name ?? sale.customerName,
        items: (data?.items || []).map((item: any) => ({
          ...item,
          id: item.id ?? item.product_id,
          code: item.product_code ?? item.code,
          name: item.product_name ?? item.name,
          qty: item.quantity ?? item.qty,
          price: item.unit_price ?? item.price,
          total: Number(item.total) || 0
        }))
      };
    } catch (error) {
      console.error('Erro ao buscar venda para reimpressão:', error);
      return null;
    }
  },

  getFinancialRecordsByPeriod: async (start: string, end: string): Promise<IFinancialRecord[]> => {
    return await apiService.get(`/finance?startDate=${start}&endDate=${end}`);
  },

  getKardex: async (): Promise<IKardexEntry[]> => {
    try {
      const data = await apiService.get('/reports/kardex');
      const raw = Array.isArray(data) ? data : data.kardex || data.entries || [];
      const typeMap: Record<string, string> = {
        'SALE': 'SALE',
        'ENTRY': 'ENTRY',
        'ADJUSTMENT': 'ADJUSTMENT',
        'SUPPLY': 'SUPPLY',
        'BLEED': 'BLEED',
        'OPENING': 'OPENING',
        'CLOSING': 'CLOSING',
        'VENDA': 'SALE',
        'ENTRADA': 'ENTRY',
        'AJUSTE': 'ADJUSTMENT',
        'SUPRIMENTO': 'SUPPLY',
        'SANGRIA': 'BLEED',
        'ABERTURA': 'OPENING',
        'FECHAMENTO': 'CLOSING'
      };
      return raw.map((entry: any) => ({
        id: entry.id,
        productId: entry.product_id || entry.productId,
        productName: entry.product_name || entry.productName || 'Produto Desconhecido',
        date: entry.date,
        type: typeMap[entry.type] || entry.type,
        quantity: Number(entry.quantity) || 0,
        balanceAfter: Number(entry.balance_after || entry.balanceAfter) || 0,
        documentRef: entry.document_ref || entry.documentRef,
        description: entry.description || ''
      }));
    } catch (error) {
      console.error('Error fetching kardex:', error);
      return [];
    }
  },

  updateStock: async (productId: string, quantity: number, type: TransactionType, documentRef: string, notes?: string) => {
    try {
      // O enum do backend não tem ENTRY: entradas de estoque são SUPPLY
      // (relatório item 6 — o validador recusava o tipo enviado pelo front).
      const backendType = type === TransactionType.ENTRY ? TransactionType.SUPPLY : type;
      await apiService.post(`/products/${productId}/stock`, { quantity, type: backendType, documentRef, notes });
      AuditService.log('STOCK_UPDATE', `Estoque atualizado para o produto ${productId}.`, 'INFO');
    } catch (error) {
      console.error('Error updating stock:', error);
    }
  },

  saveProductsBatch: async (products: Partial<IProduct>[]) => {
    await apiService.post('/products/import', { products });
  },

  getUsers: async () => {
    return await apiService.get('/admin/users');
  },

  getClosedRegisters: async (): Promise<ICashRegister[]> => {
    const registers = await apiService.get('/register/closed');
    return (Array.isArray(registers) ? registers : [])
      .map((register: any) => normalizeRegister(register))
      .filter(Boolean) as ICashRegister[];
  },

  getAllCashTransactions: async () => {
    try {
      return await apiService.get('/register/transactions');
    } catch (error) {
      console.error('Error fetching cash transactions:', error);
      return [];
    }
  },

  saveUser: async (user: any) => {
    if (user.id) {
      await apiService.put(`/admin/users/${user.id}`, user);
    } else {
      await apiService.post('/admin/users', user);
    }
    AuditService.log('USER_SAVE', `Usuário ${user.name} (${user.role}) salvo/atualizado`, 'INFO');
  },

  deleteUser: async (userId: string) => {
    await apiService.delete(`/admin/users/${userId}`);
    AuditService.log('USER_DELETE', `Usuário desativado: ${userId}`, 'WARNING');
  }
};
