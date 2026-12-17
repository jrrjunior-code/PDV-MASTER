/**
 * CashRegisterService — Unit Tests
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { CashRegisterService } from './cashRegister';

const createMockDB = () => {
  const tables: Record<string, any[]> = {
    cash_registers: [],
    cash_transactions: [],
    users: [{ id: 'user-1', name: 'Operador Teste' }]
  };

  return {
    prepare: vi.fn((sql: string) => {
      return {
        bind: vi.fn((...params: any[]) => {
          return {
            first: vi.fn(async () => {
              if (sql.includes('SELECT current_balance FROM cash_registers')) {
                const reg = tables.cash_registers.find(r => r.id === params[0]);
                return reg ? { current_balance: reg.current_balance } : null;
              }
              if (sql.includes('SELECT cr.*, u.name as operator_name FROM cash_registers')) {
                const reg = tables.cash_registers.find(r => r.id === params[0]);
                if (reg) return { ...reg, operator_name: 'Operador Teste' };
                return null;
              }
              if (sql.includes('SELECT type, amount FROM cash_transactions')) {
                const txs = tables.cash_transactions.filter(t => t.register_id === params[0]);
                const net = txs.reduce((sum, t) => {
                  if (t.type === 'SALE' || t.type === 'SUPPLY') return sum + t.amount;
                  if (t.type === 'BLEED') return sum - t.amount;
                  return sum;
                }, 0);
                return { net_movement: net };
              }
              return null;
            }),
            all: vi.fn(async () => {
              if (sql.includes('SELECT ct.*, u.name as operator_name FROM cash_transactions')) {
                const txs = tables.cash_transactions
                  .filter(t => t.register_id === params[0])
                  .map(t => ({ ...t, operator_name: 'Operador Teste' }));
                return { results: txs };
              }
              if (sql.includes('SELECT type, COUNT(*) as count, SUM(amount) as total_amount')) {
                const txs = tables.cash_transactions.filter(t => t.register_id === params[0]);
                const grouped = txs.reduce((acc, t) => {
                  if (!acc[t.type]) acc[t.type] = { type: t.type, count: 0, total_amount: 0 };
                  acc[t.type].count++;
                  acc[t.type].total_amount += t.amount;
                  return acc;
                }, {} as Record<string, any>);
                return { results: Object.values(grouped) };
              }
              return { results: [] };
            }),
            run: vi.fn(async () => ({ success: true, meta: { changes: 1 } }))
          };
        })
      };
    }),
    batch: vi.fn(async (stmts: any[]) => stmts.map(() => ({ success: true }))),
    _tables: tables
  } as any;
};

describe('CashRegisterService', () => {
  let service: CashRegisterService;
  let mockDB: ReturnType<typeof createMockDB>;

  beforeEach(() => {
    mockDB = createMockDB();
    service = new CashRegisterService(mockDB);
  });

  describe('openRegister', () => {
    it('deve criar caixa aberto com transação de abertura', async () => {
      const result = await service.openRegister('user-1', 500, 'Abertura manhã');

      expect(result.register_id).toBeDefined();
      expect(result.transaction_id).toBeDefined();

      const register = mockDB._tables.cash_registers.find(r => r.id === result.register_id);
      expect(register).toBeDefined();
      expect(register!.status).toBe('OPEN');
      expect(register!.opening_balance).toBe(500);
      expect(register!.current_balance).toBe(500);
      expect(register!.operator_id).toBe('user-1');

      const tx = mockDB._tables.cash_transactions.find(t => t.id === result.transaction_id);
      expect(tx).toBeDefined();
      expect(tx!.type).toBe('OPENING');
      expect(tx!.amount).toBe(500);
    });
  });

  describe('recordTransaction', () => {
    let registerId: string;

    beforeEach(async () => {
      const result = await service.openRegister('user-1', 500);
      registerId = result.register_id;
    });

    it('deve registrar venda (SALE) e incrementar saldo', async () => {
      const result = await service.recordTransaction({
        register_id: registerId,
        type: 'SALE',
        amount: 150,
        description: 'Venda #123',
        reference_id: 'sale-123',
        operator_id: 'user-1'
      });

      expect(result.new_balance).toBe(650);

      const tx = mockDB._tables.cash_transactions.find(t => t.id === result.transaction_id);
      expect(tx!.type).toBe('SALE');
      expect(tx!.amount).toBe(150);
    });

    it('deve registrar suprimento (SUPPLY) e incrementar saldo', async () => {
      const result = await service.recordTransaction({
        register_id: registerId,
        type: 'SUPPLY',
        amount: 200,
        description: 'Suprimento',
        operator_id: 'user-1'
      });

      expect(result.new_balance).toBe(700);
    });

    it('deve registrar sangria (BLEED) e decrementar saldo', async () => {
      const result = await service.recordTransaction({
        register_id: registerId,
        type: 'BLEED',
        amount: 100,
        description: 'Sangria',
        operator_id: 'user-1'
      });

      expect(result.new_balance).toBe(400);
    });

    it('deve registrar ajuste (ADJUSTMENT)', async () => {
      const result = await service.recordTransaction({
        register_id: registerId,
        type: 'ADJUSTMENT',
        amount: 50,
        description: 'Ajuste',
        operator_id: 'user-1'
      });

      expect(result.new_balance).toBe(550);
    });
  });

  describe('closeRegister', () => {
    let registerId: string;

    beforeEach(async () => {
      const result = await service.openRegister('user-1', 500);
      registerId = result.register_id;
      
      // Simula algumas vendas
      await service.recordTransaction({ register_id: registerId, type: 'SALE', amount: 300, description: 'Vendas', operator_id: 'user-1' });
      await service.recordTransaction({ register_id: registerId, type: 'SUPPLY', amount: 100, description: 'Suprimento', operator_id: 'user-1' });
      await service.recordTransaction({ register_id: registerId, type: 'BLEED', amount: 50, description: 'Sangria', operator_id: 'user-1' });
    });

    it('deve fechar caixa com contagem do usuário', async () => {
      // Saldo atual: 500 + 300 + 100 - 50 = 850
      const result = await service.closeRegister(registerId, 'user-1', 845, 'Fechamento');

      expect(result.status).toBe('CLOSED');
      expect(result.final_count).toBe(845);
      expect(result.system_calculated).toBe(850);
      expect(result.user_counted).toBe(845);
      expect(result.difference).toBe(-5); // 845 - 850

      const closingTx = mockDB._tables.cash_transactions.find(t => t.type === 'CLOSING');
      expect(closingTx).toBeDefined();
      expect(closingTx!.amount).toBe(845);
    });
  });

  describe('cancelLastTransaction', () => {
    let registerId: string;

    beforeEach(async () => {
      const result = await service.openRegister('user-1', 500);
      registerId = result.register_id;
      await service.recordTransaction({ register_id: registerId, type: 'SALE', amount: 100, description: 'Venda', operator_id: 'user-1' });
    });

    it('deve cancelar última transação e reverter saldo', async () => {
      // Saldo antes: 600
      await service.cancelLastTransaction(registerId, 'user-1');

      const register = mockDB._tables.cash_registers.find(r => r.id === registerId);
      expect(register!.current_balance).toBe(500); // Revertido

      // Deve ter criado transação de ajuste para auditoria
      const adjTx = mockDB._tables.cash_transactions.find(t => t.type === 'ADJUSTMENT' && t.description.includes('Cancelamento'));
      expect(adjTx).toBeDefined();
    });
  });

  describe('validateRegisterIntegrity', () => {
    it('deve validar integridade (soma transações = saldo atual - abertura)', async () => {
      const result = await service.openRegister('user-1', 500);
      const registerId = result.register_id;
      
      await service.recordTransaction({ register_id: registerId, type: 'SALE', amount: 300, description: 'Vendas', operator_id: 'user-1' });
      await service.recordTransaction({ register_id: registerId, type: 'BLEED', amount: 50, description: 'Sangria', operator_id: 'user-1' });

      const validation = await service.validateRegisterIntegrity(registerId);

      expect(validation.valid).toBe(true);
      expect(validation.expected).toBe(750); // 500 + 300 - 50
      expect(validation.actual).toBe(750);
      expect(validation.difference).toBe(0);
    });
  });

  describe('getTransactionSummary', () => {
    it('deve agrupar transações por tipo', async () => {
      const result = await service.openRegister('user-1', 500);
      const registerId = result.register_id;
      
      await service.recordTransaction({ register_id: registerId, type: 'SALE', amount: 300, description: 'Venda 1', operator_id: 'user-1' });
      await service.recordTransaction({ register_id: registerId, type: 'SALE', amount: 200, description: 'Venda 2', operator_id: 'user-1' });
      await service.recordTransaction({ register_id: registerId, type: 'BLEED', amount: 50, description: 'Sangria', operator_id: 'user-1' });

      const summary = await service.getTransactionSummary(registerId);
      
      const sale = summary.find(s => s.type === 'SALE');
      expect(sale).toBeDefined();
      expect(sale!.count).toBe(2);
      expect(sale!.total_amount).toBe(500);

      const bleed = summary.find(s => s.type === 'BLEED');
      expect(bleed).toBeDefined();
      expect(bleed!.count).toBe(1);
      expect(bleed!.total_amount).toBe(50);
    });
  });
});