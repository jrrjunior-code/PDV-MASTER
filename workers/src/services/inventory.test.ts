/**
 * InventoryService — Unit Tests (Vitest + Miniflare)
 * 
 * Run: npm test
 * Requires: D1 local database (cf d1 execute pdv-master --local --file=../backend/database/schema_d1.sql)
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { InventoryService } from './inventory';

// Mock D1Database
const createMockDB = () => {
  const tables: Record<string, any[]> = {
    products: [],
    kardex: []
  };

  return {
    prepare: vi.fn((sql: string) => {
      return {
        bind: vi.fn((...params: any[]) => {
          return {
            first: vi.fn(async () => {
              if (sql.includes('SELECT stock FROM products')) {
                const product = tables.products.find(p => p.id === params[0]);
                return product ? { stock: product.stock } : null;
              }
              if (sql.includes('SELECT * FROM products WHERE id')) {
                return tables.products.find(p => p.id === params[0]) || null;
              }
              return null;
            }),
            all: vi.fn(async () => ({ results: [] })),
            run: vi.fn(async () => ({ success: true, meta: { changes: 1 } }))
          };
        })
      };
    }),
    batch: vi.fn(async (stmts: any[]) => stmts.map(() => ({ success: true }))),
    _tables: tables // for test setup
  } as any;
};

describe('InventoryService', () => {
  let service: InventoryService;
  let mockDB: ReturnType<typeof createMockDB>;

  beforeEach(() => {
    mockDB = createMockDB();
    service = new InventoryService(mockDB);
    
    // Seed product
    mockDB._tables.products.push({
      id: 'prod-1',
      code: '7891000100103',
      name: 'Arroz 5kg',
      price: 29.90,
      cost: 22.50,
      stock: 100,
      min_stock: 20,
      unit: 'UN',
      is_active: 1
    });
  });

  describe('recordSale', () => {
    it('deve decrementar estoque e registrar kardex', async () => {
      const result = await service.recordSale(
        'prod-1', 5, 'sale-1', 'user-1', 'register-1', 'Venda PDV'
      );

      expect(result.product_id).toBe('prod-1');
      expect(result.previous_stock).toBe(100);
      expect(result.new_stock).toBe(95);
      expect(result.movement_quantity).toBe(5);
      expect(result.movement_type).toBe('SALE');

      // Verifica se kardex foi inserido
      const kardex = mockDB._tables.kardex.find(k => k.product_id === 'prod-1');
      expect(kardex).toBeDefined();
      expect(kardex!.type).toBe('SALE');
      expect(kardex!.quantity).toBe(5);
      expect(kardex!.balance_after).toBe(95);
    });

    it('deve lançar erro se estoque insuficiente', async () => {
      await expect(service.recordSale('prod-1', 150, 'sale-1', 'user-1', 'reg-1', 'Venda'))
        .rejects.toThrow('Estoque insuficiente');
    });

    it('deve lançar erro se produto não existe', async () => {
      await expect(service.recordSale('prod-inexistente', 1, 'sale-1', 'user-1', 'reg-1', 'Venda'))
        .rejects.toThrow('Produto não encontrado');
    });
  });

  describe('recordSupply', () => {
    it('deve incrementar estoque e registrar kardex', async () => {
      const result = await service.recordSupply(
        'prod-1', 50, 'user-1', 'register-1', 'NF-123', 'Suprimento'
      );

      expect(result.new_stock).toBe(150);
      expect(result.movement_type).toBe('SUPPLY');
    });
  });

  describe('recordAdjustment', () => {
    it('deve ajustar para valor absoluto (positivo)', async () => {
      const result = await service.recordAdjustment('prod-1', 200, 'user-1', 'Contagem física');
      expect(result.new_stock).toBe(200);
      expect(result.movement_quantity).toBe(100);
    });

    it('deve ajustar para valor absoluto (negativo)', async () => {
      const result = await service.recordAdjustment('prod-1', 50, 'user-1', 'Perda');
      expect(result.new_stock).toBe(50);
      expect(result.movement_quantity).toBe(50);
    });
  });

  describe('recordBleed', () => {
    it('deve decrementar estoque (sangria/perda)', async () => {
      const result = await service.recordBleed('prod-1', 10, 'user-1', 'Quebra');
      expect(result.new_stock).toBe(90);
      expect(result.movement_type).toBe('BLEED');
    });

    it('deve lançar erro se estoque insuficiente para sangria', async () => {
      await expect(service.recordBleed('prod-1', 150, 'user-1', 'Quebra'))
        .rejects.toThrow('Estoque insuficiente para sangria');
    });
  });

  describe('getLowStockProducts', () => {
    it('deve retornar produtos com estoque <= min_stock', async () => {
      mockDB._tables.products.push({
        id: 'prod-2', code: '2', name: 'Feijão 1kg', stock: 10, min_stock: 20, unit: 'UN', is_active: 1
      });
      mockDB._tables.products.push({
        id: 'prod-3', code: '3', name: 'Óleo 900ml', stock: 5, min_stock: 10, unit: 'UN', is_active: 1
      });

      // Mock do prepare().all()
      mockDB.prepare = vi.fn((sql: string) => ({
        all: vi.fn(async () => ({
          results: mockDB._tables.products
            .filter(p => p.is_active === 1 && p.stock <= p.min_stock)
            .map(p => ({ id: p.id, code: p.code, name: p.name, stock: p.stock, min_stock: p.min_stock, unit: p.unit }))
        }))
      }));

      const lowStock = await service.getLowStockProducts();
      expect(lowStock.results.length).toBe(2);
      expect(lowStock.results[0].name).toBe('Óleo 900ml'); // Ordenado por (stock - min_stock) ASC
    });
  });

  describe('getInventoryValue', () => {
    it('deve calcular valor total do estoque (custo)', async () => {
      mockDB._tables.products.push({
        id: 'prod-2', stock: 50, cost: 5.00, is_active: 1
      });

      mockDB.prepare = vi.fn((sql: string) => ({
        first: vi.fn(async () => ({
          total_cost: 100 * 22.50 + 50 * 5.00, // 2250 + 250 = 2500
          total_items: 150,
          product_count: 2
        }))
      }));

      const value = await service.getInventoryValue();
      expect(value.total_cost).toBe(2500);
      expect(value.total_items).toBe(150);
      expect(value.product_count).toBe(2);
    });
  });
});