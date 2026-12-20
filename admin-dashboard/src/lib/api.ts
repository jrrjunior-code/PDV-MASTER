import axios, { AxiosError, InternalAxiosRequestConfig, AxiosResponse } from 'axios';

const API_BASE =
  (import.meta as any).env?.VITE_API_BASE ||
  ((import.meta as any).env?.PROD
    ? 'https://pdv-master-worker.pdv-master.workers.dev/api'
    : '/api');

export const api = axios.create({
  baseURL: API_BASE,
  headers: { 'Content-Type': 'application/json' },
  timeout: 30_000,
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('access_token');
  if (token && config.headers) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  const activeTenantId = localStorage.getItem('active_tenant_id');
  if (activeTenantId && config.headers) {
    config.headers['X-Tenant-ID'] = activeTenantId;
  }
  return config;
});

let isRefreshing = false;
let failedQueue: Array<{ resolve: (value: string) => void; reject: (reason: unknown) => void }> = [];

const processQueue = (error: Error | null, token: string | null = null) => {
  failedQueue.forEach((prom) => (error ? prom.reject(error) : prom.resolve(token!)));
  failedQueue = [];
};

api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean };

    const isAuthEndpoint =
      originalRequest.url?.includes('/auth/login') ||
      originalRequest.url?.includes('/auth/refresh') ||
      originalRequest.url?.includes('/auth/logout');

    if (error.response?.status === 401 && !originalRequest._retry && !isAuthEndpoint) {
      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        }).then((token) => {
          if (originalRequest.headers) originalRequest.headers.Authorization = `Bearer ${token}`;
          return api(originalRequest);
        }).catch((err) => Promise.reject(err));
      }

      originalRequest._retry = true;
      isRefreshing = true;

      try {
        const refreshToken = localStorage.getItem('refresh_token');
        if (!refreshToken) throw new Error('No refresh token');

        const response = await axios.post(`${API_BASE}/auth/refresh`, {
          refresh_token: refreshToken,
        });
        const { access_token } = response.data;

        localStorage.setItem('access_token', access_token);
        api.defaults.headers.common.Authorization = `Bearer ${access_token}`;
        processQueue(null, access_token);
        return api(originalRequest);
      } catch (err) {
        processQueue(err as Error, null);
        localStorage.removeItem('access_token');
        localStorage.removeItem('refresh_token');
        delete api.defaults.headers.common.Authorization;
        window.location.href = '/login';
        return Promise.reject(err);
      } finally {
        isRefreshing = false;
      }
    }
    return Promise.reject(error);
  }
);

export interface PaginatedResponse<T> {
  results: T[];
  total: number;
}

export interface Product {
  id: string;
  code: string;
  name: string;
  price: number;
  cost: number;
  stock: number;
  min_stock: number;
  ncm?: string;
  cest?: string;
  origin: string;
  tax_group: string;
  unit: string;
  barcode?: string;
  description?: string;
  is_active: number;
  image_url?: string;
  created_at: string;
  updated_at: string;
}

export interface Customer {
  id: string;
  name: string;
  document?: string;
  email?: string;
  phone?: string;
  address?: string;
  credit_limit: number;
  current_debt: number;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface Sale {
  id: string;
  total: number;
  subtotal: number;
  discount: number;
  payment_method: string;
  customer_id?: string;
  operator_id: string;
  register_id?: string;
  date: string;
  fiscal_status: string;
  is_cancelled: number;
  cancellation_reason?: string;
  access_key?: string;
  notes?: string;
  item_count?: number;
  operator_name?: string;
  customer_name?: string;
}

export interface Supplier {
  id: string;
  name: string;
  fantasy_name?: string;
  document: string;
  email?: string;
  phone?: string;
  cellphone?: string;
  address?: string;
  postal_code?: string;
  city?: string;
  state?: string;
  neighborhood?: string;
  street_complement?: string;
  street_number?: string;
  reference_point?: string;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface CashRegister {
  id: string;
  status: 'OPEN' | 'CLOSED' | 'COUNTING';
  opened_at?: string;
  operator_id: string;
  opening_balance: number;
  current_balance: number;
  system_calculated?: number;
  user_counted?: number;
  difference?: number;
  closed_at?: string;
  final_count?: number;
  operator_name?: string;
}

export interface Transaction {
  id: string;
  register_id: string;
  type: string;
  amount: number;
  description: string;
  reference_id?: string;
  operator_id: string;
  date: string;
  operator_name?: string;
}

export interface FinancialRecord {
  id: string;
  type: 'INCOME' | 'EXPENSE';
  description: string;
  amount: number;
  category: string;
  date: string;
  status: 'PAID' | 'PENDING' | 'OVERDUE';
  due_date?: string;
  notes?: string;
}

export interface User {
  id: string;
  name: string;
  email: string;
  role: 'ADMIN' | 'MANAGER' | 'CASHIER';
  is_active: boolean;
  must_change_password: boolean;
  token_version: number;
}

export interface Settings {
  company: Record<string, unknown>;
  fiscal: Record<string, unknown>;
  payment: Record<string, unknown>;
  system: Record<string, unknown>;
}

export interface PosConfig {
  company: {
    corporateName?: string;
    fantasyName?: string;
    cnpj?: string;
    ie?: string;
    address?: string;
    phone?: string;
  };
  fiscal: { environment?: string };
  payment: { pixKey?: string; pixKeyType?: string };
  appearance: { logoUrl?: string | null };
  acbr: { enabled?: boolean };
}

export interface RegisterSummaryResponse {
  register: {
    id: string;
    opening_balance?: number;
    current_balance?: number;
    openingBalance?: number;
    currentBalance?: number;
    [key: string]: unknown;
  };
  transactions: Transaction[];
  totalSales: number;
}

export interface SalesSummary {
  total_sales: number;
  total_revenue: number;
  total_subtotal: number;
  total_discount: number;
  avg_ticket: number;
}

export interface InventoryValue {
  total_cost: number;
  total_items: number;
  product_count: number;
}

export interface KardexEntry {
  id: string;
  product_id: string;
  product_code: string;
  product_name: string;
  product_unit: string;
  type: 'SALE' | 'ADJUSTMENT' | 'SUPPLY' | 'BLEED' | 'OPENING' | 'CLOSING';
  quantity: number;
  balance_after: number;
  sale_id?: string;
  register_id?: string;
  reference_doc?: string;
  description: string;
  operator_id?: string;
  operator_name?: string;
  date: string;
}

export const apiHelpers = {
  login: (email: string, password: string) =>
    api.post<{ access_token: string; refresh_token: string; expires_in: number; user: User }>('/auth/login', { email, password }),
  me: () => api.get<{ user: User }>('/auth/me'),
  changePassword: (current_password: string, new_password: string) =>
    api.post('/auth/change-password', { current_password, new_password }),

  listProducts: (params?: { limit?: number; offset?: number; search?: string; active?: string }) =>
    api.get<{ results: Product[]; total: number }>('/products', { params }),
  getProduct: (id: string) => api.get<Product>(`/products/${id}`),
  createProduct: (data: Partial<Product>) => api.post<Product>('/products', data),
  updateProduct: (id: string, data: Partial<Product>) => api.patch<Product>(`/products/${id}`, data),
  deleteProduct: (id: string) => api.delete(`/products/${id}`),
  searchProducts: (q: string) => api.get<{ results: Product[] }>('/products/search', { params: { q } }),
  lowStock: () => api.get<Product[]>('/products/low-stock'),
  stockSale: (id: string, data: { quantity: number; sale_id: string; register_id: string; description: string }) =>
    api.post(`/products/${id}/stock/sale`, data),
  stockSupply: (id: string, data: { quantity: number; register_id: string; reference_doc: string; description: string }) =>
    api.post(`/products/${id}/stock/supply`, data),
  stockAdjustment: (id: string, data: { new_stock: number; description: string }) =>
    api.post(`/products/${id}/stock/adjustment`, data),
  exportProducts: (params?: { active?: string; search?: string }) =>
    api.get('/products/export', { params, responseType: 'blob' }),

  listSales: (params?: { limit?: number; offset?: number; date_from?: string; date_to?: string; operator_id?: string; customer_id?: string; payment_method?: string; status?: string }) =>
    api.get<{ results: Sale[]; total: number }>('/sales', { params }),
  createSale: (data: unknown) => api.post('/sales', data),
  getSale: (id: string) => api.get<any>(`/sales/${id}`),
  cancelSale: (id: string, reason: string) => api.post(`/sales/${id}/cancel`, { reason }),
  salesAnalytics: (params?: { startDate?: string; endDate?: string; date_from?: string; date_to?: string }) =>
    api.get<any>('/sales/analytics/summary', { params }),
  dailySummary: () => api.get<any>('/sales/daily/summary'),
  emitNfce: (saleId: string) => api.post<any>(`/fiscal/emitir-nfce/${saleId}`),

  listCustomers: (params?: { limit?: number; offset?: number; search?: string }) =>
    api.get<{ results: Customer[]; total: number }>('/customers', { params }),

  listSuppliers: (params?: { limit?: number; offset?: number; search?: string; document?: string; include_inactive?: string }) =>
    api.get<{ results: Supplier[]; total: number }>('/suppliers', { params }),
  getSupplier: (id: string) => api.get<Supplier>(`/suppliers/${id}`),
  createSupplier: (data: Partial<Supplier>) => api.post<Supplier>('/suppliers', data),
  updateSupplier: (id: string, data: Partial<Supplier>) => api.patch<Supplier>(`/suppliers/${id}`, data),
  deleteSupplier: (id: string) => api.delete(`/suppliers/${id}`),

  importProducts: (products: any[]) => api.post<{ imported: number }>('/products/import', { products }),
  invoiceEntry: (data: any) => api.post<{ imported: number }>('/products/invoice-entry', data),

  uploadFile: (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    return api.post<{ message: string; filename: string; path: string; url: string }>('/uploads', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },

  openRegister: (opening_balance: number, description?: string) =>
    api.post<{ register_id: string; transaction_id: string }>('/cash-register/open', { opening_balance, description }),
  getCurrentRegister: () => api.get<{ register: CashRegister }>('/cash-register/current'),
  recordTransaction: (data: { type: string; amount: number; description: string; reference_id?: string }) =>
    api.post('/cash-register/transaction', data),
  closeRegister: (user_counted: number, description?: string) =>
    api.post('/cash-register/close', { user_counted, description }),
  getTransactions: (registerId: string, params?: { limit?: number; offset?: number; type?: string }) =>
    api.get<{ results: Transaction[] }>(`/cash-register/${registerId}/transactions`, { params }),
  getSummary: (registerId: string) => api.get<RegisterSummaryResponse>(`/cash-register/${registerId}/summary`),
  validateRegister: (registerId: string) => api.get(`/cash-register/${registerId}/validate`),

  // Admin cash register endpoints
  listClosedRegisters: (params?: { limit?: number; offset?: number }) =>
    api.get<{ results: CashRegister[]; total: number }>('/cash-register/closed', { params }),
  listOpenRegisters: (params?: { limit?: number; offset?: number }) =>
    api.get<{ results: CashRegister[]; total: number }>('/cash-register/open', { params }),
  listAllTransactions: (params?: { limit?: number; offset?: number; type?: string; register_id?: string }) =>
    api.get<{ results: Transaction[]; total: number }>('/cash-register/transactions', { params }),
  forceCloseRegister: (registerId: string, data: { user_counted?: number; description?: string }) =>
    api.post(`/cash-register/${registerId}/force-close`, data),

  listFinancial: (params?: { limit?: number; offset?: number; type?: string; status?: string; date_from?: string; date_to?: string }) =>
    api.get<{ results: FinancialRecord[]; total: number }>('/financial', { params }),
  getFinancialSummary: (params?: { date_from?: string; date_to?: string }) =>
    api.get<{ income: number; expense: number; net: number; pending: number; overdue: number }>('/financial/summary/dashboard', { params }),
  deleteFinancial: (id: string) => api.delete(`/financial/${id}`),

  getPixQrCode: (params?: { amount?: number; tx_id?: string }) =>
    api.get<{ qrCode: string; amount?: number; txId?: string; merchantName: string; merchantCity: string }>('/pix/qrcode', { params }),

  salesSummary: (params?: { date_from?: string; date_to?: string }) => api.get<any>('/reports/sales-summary', { params }),
  inventoryValue: () => api.get<any>('/reports/inventory-value'),
  kardex: (params?: {
    product_id?: string;
    type?: string;
    date_from?: string;
    date_to?: string;
    q?: string;
    limit?: number;
    offset?: number;
  }) =>
    api.get<{ results: KardexEntry[]; total: number; limit: number; offset: number }>('/reports/kardex', { params }),

  getPosConfig: () => api.get<PosConfig>('/pos/config'),

  getSettings: () => api.get<Record<string, unknown>>('/settings'),
  getSetting: (key: string) => api.get<{ key: string; value: unknown }>(`/settings/${key}`),
  updateSetting: (key: string, value: unknown) => api.patch(`/settings/${key}`, { value }),
  batchUpdateSettings: (settings: Record<string, unknown>) => api.post('/settings/batch', { settings }),

  listAuditLogs: (params?: { limit?: number; offset?: number; action?: string; user_id?: string }) =>
    api.get<{ results: any[]; total: number }>('/audit', { params }),

  listUsers: () => api.get<{ results: User[]; total: number }>('/users'),
  createUser: (data: { name: string; email: string; password: string; role: User['role'] }) => api.post<User>('/users', data),
  updateUser: (id: string, data: Partial<User>) => api.patch<User>(`/users/${id}`, data),
  deleteUser: (id: string) => api.delete(`/users/${id}`),
};

export default api;
export type { AxiosResponse };