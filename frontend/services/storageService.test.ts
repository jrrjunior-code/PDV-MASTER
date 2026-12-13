import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { StorageService } from './storageService';
import { apiService } from './apiService';
import { IProduct, ISale, ISettings, TransactionType } from '../types';
import { createMockProduct, createMockSale, createMockUser } from '../src/test/utils';

vi.mock('./apiService', () => ({
  apiService: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn()
  }
}));

vi.mock('./auditService', () => ({
  AuditService: { log: vi.fn() }
}));

const KEY_TOKEN = 'token';
const KEY_SESSION = 'pdv_master_session';

describe('StorageService', () => {
  it('separa vendas de todos os meios do saldo físico e das movimentações', async () => {
    vi.mocked(apiService.get).mockResolvedValue({
      register: { opening_balance: '100.00', current_balance: '114.50' },
      transactions: [
        { type: 'SALE', amount: '8.50' }, { type: 'SALE', amount: 3 },
        { type: 'SUPPLY', amount: 5 }, { type: 'BLEED', amount: 2 }
      ],
      totalSales: '49.80',
    });
    expect(await StorageService.getRegisterSummary('turno')).toEqual({
      opening: 100, calculated: 114.5, salesCash: 11.5, totalSales: 49.8, supply: 5, bleed: 2
    });
  });

  beforeEach(() => {
    // clearAllMocks preserva implementações, então um mockRejectedValue de um
    // teste vaza para o seguinte; mockReset zera chamadas e comportamento.
    Object.values(apiService).forEach((fn) => vi.mocked(fn).mockReset());
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Auth', () => {
    it('stores the token and session and returns the user', async () => {
      const user = createMockUser();
      vi.mocked(apiService.post).mockResolvedValue({ user, token: 'jwt-token' });

      const result = await StorageService.login('usuario@teste.com', 'senha123');

      expect(apiService.post).toHaveBeenCalledWith('/auth/login', {
        email: 'usuario@teste.com',
        password: 'senha123'
      });
      expect(result).toEqual(user);
      expect(localStorage.getItem(KEY_TOKEN)).toBe('jwt-token');
      expect(JSON.parse(localStorage.getItem(KEY_SESSION)!)).toEqual(user);
    });

    it('rejects an invalid authentication response without storing a session', async () => {
      vi.mocked(apiService.post).mockResolvedValue({ user: createMockUser() });

      await expect(StorageService.login('x@y.com', 'senha')).rejects.toThrow('Resposta de autenticação inválida.');
      expect(localStorage.getItem(KEY_TOKEN)).toBeNull();
      expect(localStorage.getItem(KEY_SESSION)).toBeNull();
    });

    it('propagates authentication request failures', async () => {
      vi.mocked(apiService.post).mockRejectedValue(new Error('offline'));

      await expect(StorageService.login('x@y.com', 'senha')).rejects.toThrow('offline');
    });

    it('reads and clears the current session', async () => {
      vi.mocked(apiService.post).mockResolvedValue({ message: 'Logout realizado com sucesso' });
      const user = createMockUser();
      localStorage.setItem(KEY_TOKEN, 'jwt-token');
      localStorage.setItem(KEY_SESSION, JSON.stringify(user));

      expect(StorageService.getCurrentUser()).toEqual(user);

      await StorageService.logout();

      expect(localStorage.getItem(KEY_TOKEN)).toBeNull();
      expect(localStorage.getItem(KEY_SESSION)).toBeNull();
      expect(StorageService.getCurrentUser()).toBeNull();
    });
  });

  describe('Settings', () => {
    it('merges the backend payload over the defaults', async () => {
      vi.mocked(apiService.get).mockResolvedValue({
        company: { name: 'Mercado Teste', cnpj: '12345678000199' },
        fiscal: { environment: '2' }
      });

      const settings = await StorageService.getSettings();

      expect(apiService.get).toHaveBeenCalledWith('/settings');
      expect(settings.company).toEqual({ name: 'Mercado Teste', cnpj: '12345678000199' });
      expect(settings.fiscal.environment).toBe('2');
      expect(settings.appearance).toBeDefined();
    });

    it('falls back to the defaults when the backend has nothing', async () => {
      vi.mocked(apiService.get).mockResolvedValue(null);

      const settings = await StorageService.getSettings();

      expect(settings.company).toBeDefined();
    });

    it('sends only the persistent groups to the batch endpoint', async () => {
      const settings = {
        company: { name: 'A' },
        fiscal: { environment: '1' },
        payment: { pixKey: '123' },
        acbr: { enabled: false },
        appearance: { logoUrl: 'x.png' }
      } as unknown as ISettings;

      await StorageService.saveSettings(settings);

      expect(apiService.post).toHaveBeenCalledWith('/settings/batch', {
        settings: {
          company: settings.company,
          fiscal: settings.fiscal,
          payment: settings.payment,
          acbr: settings.acbr
        }
      });
    });
  });

  describe('Products', () => {
    it('returns an empty list when the backend fails', async () => {
      vi.mocked(apiService.get).mockRejectedValue(new Error('boom'));

      await expect(StorageService.getProducts()).resolves.toEqual([]);
    });

    it('PUTs an existing product and POSTs a new one', async () => {
      const existing = createMockProduct() as unknown as IProduct;
      const fresh = createMockProduct({ id: undefined }) as unknown as IProduct;
      vi.mocked(apiService.put).mockResolvedValue(existing);
      vi.mocked(apiService.post).mockResolvedValue(fresh);

      await StorageService.saveProduct(existing);
      expect(apiService.put).toHaveBeenCalledWith(`/products/${existing.id}`, existing);
      expect(apiService.post).not.toHaveBeenCalled();

      await StorageService.saveProduct(fresh);
      expect(apiService.post).toHaveBeenCalledWith('/products', fresh);
    });
  });

  describe('Sales', () => {
    it('maps the cart to the backend payload and never sends a client total', async () => {
      const sale = createMockSale({
        id: 'aaaaaaaa-1111-1111-1111-111111111111',
        total: 59.98
      }) as unknown as ISale;
      const serverResponse = {
        sale: {
          id: 'server-sale-1',
          date: '2026-11-06T10:00:00.000Z',
          total: 59.98,
          subtotal: 59.98,
          discount: 0,
          payment_method: 'CASH',
          operator_id: 'server-operator-1',
          register_id: 'server-register-1',
          customer_id: null
        },
        items: [
          {
            product_id: 'test-product-1',
            product_code: 'PROD001',
            product_name: 'Produto Teste',
            unit_price: 29.99,
            quantity: 2,
            total: 59.98
          }
        ]
      };
      vi.mocked(apiService.post).mockResolvedValue(serverResponse);

      const result = await StorageService.createSale(sale);

      const payload = vi.mocked(apiService.post).mock.calls[0][1] as any;
      expect(payload.items).toEqual([
        {
          productId: 'test-product-1',
          quantity: 2,
          price: 29.99,
          discount: 0
        }
      ]);
      expect(payload.total).toBeUndefined();
      expect(payload.subtotal).toBeUndefined();
      expect(payload.paymentMethod).toBe('CASH');

      // O recibo lê lastSale.items[].name/qty/total e lastSale.paymentMethod:
      // o snake_case do backend precisa chegar convertido para o POS não quebrar.
      expect(result).toMatchObject({
        id: 'server-sale-1',
        paymentMethod: 'CASH',
        operatorId: 'server-operator-1',
        registerId: 'server-register-1',
        fiscalStatus: 'PENDING',
        total: 59.98,
        items: [
          {
            id: 'test-product-1',
            code: 'PROD001',
            name: 'Produto Teste',
            price: 29.99,
            qty: 2,
            total: 59.98
          }
        ]
      });
    });

    it('returns null instead of a sale the backend did not record', async () => {
      const sale = createMockSale() as unknown as ISale;
      vi.mocked(apiService.post).mockResolvedValue({ message: 'ok' });

      await expect(StorageService.createSale(sale)).resolves.toBeNull();
    });

    it('propagates a rejected sale so the UI cannot assume it was recorded', async () => {
      const sale = createMockSale({
        id: 'aaaaaaaa-1111-1111-1111-111111111111'
      }) as unknown as ISale;
      vi.mocked(apiService.post).mockRejectedValue(
        Object.assign(new Error('Preço divergente'), { status: 409 })
      );

      await expect(StorageService.createSale(sale)).rejects.toThrow('Preço divergente');
    });
  });

  describe('Customers', () => {
    it('posts the customer payload to the customers endpoint', async () => {
      vi.mocked(apiService.post).mockResolvedValue({});

      await StorageService.saveCustomer({ name: 'Cliente Novo' } as any);

      expect(apiService.post).toHaveBeenCalledWith('/customers', { name: 'Cliente Novo' });
    });
  });

  describe('Products (relatório item 6)', () => {
    it('returns the server product so callers get the real id', async () => {
      const fresh = createMockProduct({ id: undefined }) as unknown as IProduct;
      vi.mocked(apiService.post).mockResolvedValue({ ...fresh, id: 'server-generated-id' });

      const saved = await StorageService.saveProduct(fresh);

      expect(saved.id).toBe('server-generated-id');
    });

    it('records ENTRY movements as SUPPLY (the backend enum has no ENTRY)', async () => {
      vi.mocked(apiService.post).mockResolvedValue({});

      await StorageService.updateStock('product-1', 5, TransactionType.ENTRY, 'NF-42', 'entrada');

      expect(apiService.post).toHaveBeenCalledWith('/products/product-1/stock', {
        quantity: 5,
        type: 'SUPPLY',
        documentRef: 'NF-42',
        notes: 'entrada'
      });
    });
  });

  describe('Cash register normalization (relatório item 8)', () => {
    const rawOpen = {
      id: 'reg-1',
      status: 'OPEN',
      operator_id: 'user-1',
      opened_at: '2026-11-07T10:00:00.000Z',
      opening_balance: '100.00',
      current_balance: '150.00'
    };

    it('maps the current register to the camelCase shape the POS reads', async () => {
      vi.mocked(apiService.get).mockResolvedValue({ ...rawOpen, openingBalance: 100, currentBalance: 150 });

      const register = await StorageService.getCurrentRegister('user-1');

      expect(register).toMatchObject({
        id: 'reg-1',
        openedAt: '2026-11-07T10:00:00.000Z',
        operatorId: 'user-1',
        openingBalance: 100,
        currentBalance: 150
      });
    });

    it('maps closedAt and finalCount of the last closed register', async () => {
      vi.mocked(apiService.get).mockResolvedValue([{
        id: 'reg-2',
        status: 'CLOSED',
        operator_id: 'user-1',
        opened_at: '2026-11-07T10:00:00.000Z',
        closed_at: '2026-11-07T18:00:00.000Z',
        opening_balance: '100.00',
        current_balance: '200.00',
        final_count: '195.00',
        difference: '-5.00'
      }]);

      const register = await StorageService.getLastClosedRegister();

      expect(register).toMatchObject({
        openedAt: '2026-11-07T10:00:00.000Z',
        closedAt: '2026-11-07T18:00:00.000Z',
        openingBalance: 100,
        currentBalance: 200,
        finalCount: 195,
        difference: -5
      });
    });

    it('normalizes the register returned when opening the box', async () => {
      vi.mocked(apiService.post).mockResolvedValue({
        register: { ...rawOpen, current_balance: '100.00' }
      });

      const register = await StorageService.openRegister(100, 'user-1');

      expect(register).toMatchObject({
        openedAt: '2026-11-07T10:00:00.000Z',
        openingBalance: 100,
        currentBalance: 100
      });
    });
  });
});
