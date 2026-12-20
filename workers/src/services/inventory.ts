/**
 * InventoryService — Substitui triggers PostgreSQL de estoque
 * 
 * No PG: trigger AFTER INSERT ON kardex → UPDATE products SET stock = balance_after
 * No D1: Transação atômica via db.batch() garantindo consistência
 * 
 * Multi-tenant: Todas as queries filtram por tenant_id
 */

import type { D1Database } from '@cloudflare/workers-types';

export interface KardexEntry {
  product_id: string;
  type: 'SALE' | 'ADJUSTMENT' | 'SUPPLY' | 'BLEED' | 'OPENING' | 'CLOSING';
  quantity: number;
  balance_after: number;
  sale_id?: string;
  register_id?: string;
  reference_doc?: string;
  description: string;
  operator_id?: string;
  tenant_id?: string;  // Auto-preenchido pelo service
}

export interface ProductStockResult {
  product_id: string;
  previous_stock: number;
  new_stock: number;
  movement_quantity: number;
  movement_type: string;
}

export class InventoryService {
  constructor(
    private db: D1Database,
    private tenantId: string
  ) {}

  /**
   * Registra movimento de estoque + atualiza products.stock em uma única transação
   * Substitui: trigger kardex_stock_update (PG)
   */
  async recordMovement(entry: KardexEntry): Promise<ProductStockResult> {
    const kardexId = crypto.randomUUID();
    const now = new Date().toISOString();
    const tid = this.tenantId;

    // 1. Busca estoque atual para validação (com tenant_id)
    const product = await this.db.prepare(
      `SELECT id, stock FROM products WHERE id = ? AND tenant_id = ?`
    ).bind(entry.product_id, tid).first<{ id: string; stock: number }>();

    if (!product) {
      throw new Error(`Produto não encontrado: ${entry.product_id}`);
    }

    const previousStock = product.stock;
    const newStock = entry.balance_after;

    // Validação de consistência (opcional mas recomendada)
    const expectedStock = entry.type === 'SALE' || entry.type === 'BLEED'
      ? previousStock - entry.quantity
      : previousStock + entry.quantity;

    if (Math.abs(newStock - expectedStock) > 0.001) {
      console.warn(`[InventoryService] Inconsistência detectada: expected=${expectedStock}, got=${newStock}`);
    }

    // 2. Transação atômica: INSERT kardex + UPDATE products (com guarda de estoque para saídas)
    const isDebit = entry.type === 'SALE' || entry.type === 'BLEED';
    const updateStmt = isDebit
      ? this.db.prepare(`
          UPDATE products SET stock = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND stock >= ?
        `).bind(newStock, now, entry.product_id, tid, entry.quantity)
      : this.db.prepare(`
          UPDATE products SET stock = ?, updated_at = ? WHERE id = ? AND tenant_id = ?
        `).bind(newStock, now, entry.product_id, tid);

    const results = await this.db.batch([
      this.db.prepare(`
        INSERT INTO kardex (id, tenant_id, product_id, type, quantity, balance_after, sale_id, register_id, reference_doc, description, operator_id, date, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        kardexId, tid,
        entry.product_id,
        entry.type,
        entry.quantity,
        entry.balance_after,
        entry.sale_id ?? null,
        entry.register_id ?? null,
        entry.reference_doc ?? null,
        entry.description,
        entry.operator_id ?? null,
        now,
        now
      ),
      updateStmt
    ]);

    if (results.some(r => !r.success) || (isDebit && results[1]?.meta && results[1].meta.changes === 0)) {
      throw new Error('Falha ao registrar movimento de estoque');
    }

    return {
      product_id: entry.product_id,
      previous_stock: previousStock,
      new_stock: newStock,
      movement_quantity: entry.quantity,
      movement_type: entry.type
    };
  }

  async recordSale(
    productId: string,
    quantity: number,
    saleId: string,
    operatorId: string,
    registerId: string,
    description: string
  ): Promise<ProductStockResult> {
    const tid = this.tenantId;
    const product = await this.db.prepare(
      `SELECT stock FROM products WHERE id = ? AND tenant_id = ?`
    ).bind(productId, tid).first<{ stock: number }>();

    if (!product) throw new Error(`Produto não encontrado: ${productId}`);
    if (product.stock < quantity) {
      throw new Error(`Estoque insuficiente: ${product.stock} < ${quantity}`);
    }

    return this.recordMovement({
      product_id: productId,
      type: 'SALE',
      quantity,
      balance_after: product.stock - quantity,
      sale_id: saleId,
      register_id: registerId,
      description,
      operator_id: operatorId,
      tenant_id: tid
    });
  }

  async recordSupply(
    productId: string,
    quantity: number,
    operatorId: string,
    registerId: string,
    referenceDoc: string,
    description: string
  ): Promise<ProductStockResult> {
    const tid = this.tenantId;
    const product = await this.db.prepare(
      `SELECT stock FROM products WHERE id = ? AND tenant_id = ?`
    ).bind(productId, tid).first<{ stock: number }>();

    if (!product) throw new Error(`Produto não encontrado: ${productId}`);

    return this.recordMovement({
      product_id: productId,
      type: 'SUPPLY',
      quantity,
      balance_after: product.stock + quantity,
      register_id: registerId,
      reference_doc: referenceDoc,
      description,
      operator_id: operatorId,
      tenant_id: tid
    });
  }

  async recordAdjustment(
    productId: string,
    newStock: number,
    operatorId: string,
    description: string
  ): Promise<ProductStockResult> {
    const tid = this.tenantId;
    const product = await this.db.prepare(
      `SELECT stock FROM products WHERE id = ? AND tenant_id = ?`
    ).bind(productId, tid).first<{ stock: number }>();

    if (!product) throw new Error(`Produto não encontrado: ${productId}`);

    const quantity = newStock - product.stock;

    return this.recordMovement({
      product_id: productId,
      type: 'ADJUSTMENT',
      quantity: Math.abs(quantity),
      balance_after: newStock,
      description,
      operator_id: operatorId,
      tenant_id: tid
    });
  }

  async recordBleed(
    productId: string,
    quantity: number,
    operatorId: string,
    description: string
  ): Promise<ProductStockResult> {
    const tid = this.tenantId;
    const product = await this.db.prepare(
      `SELECT stock FROM products WHERE id = ? AND tenant_id = ?`
    ).bind(productId, tid).first<{ stock: number }>();

    if (!product) throw new Error(`Produto não encontrado: ${productId}`);
    if (product.stock < quantity) {
      throw new Error(`Estoque insuficiente para sangria: ${product.stock} < ${quantity}`);
    }

    return this.recordMovement({
      product_id: productId,
      type: 'BLEED',
      quantity,
      balance_after: product.stock - quantity,
      description,
      operator_id: operatorId,
      tenant_id: tid
    });
  }

  async getKardexHistory(
    productId: string,
    { limit = 50, offset = 0, type, startDate, endDate }: {
      limit?: number;
      offset?: number;
      type?: string;
      startDate?: string;
      endDate?: string;
    } = {}
  ) {
    let query = `
      SELECT k.*, p.name as product_name, p.code as product_code
      FROM kardex k
      JOIN products p ON k.product_id = p.id AND p.tenant_id = k.tenant_id
      WHERE k.product_id = ? AND k.tenant_id = ?
    `;
    const params: (string | number)[] = [productId, this.tenantId];

    if (type) { query += ` AND k.type = ?`; params.push(type); }
    if (startDate) { query += ` AND k.date >= ?`; params.push(startDate); }
    if (endDate) { query += ` AND k.date <= ?`; params.push(endDate); }

    query += ` ORDER BY k.date DESC, k.created_at DESC LIMIT ? OFFSET ?`;
    params.push(limit, offset);

    return this.db.prepare(query).bind(...params).all();
  }

  async getLowStockProducts(): Promise<Array<{
    id: string; code: string; name: string; stock: number; min_stock: number; unit: string;
  }>> {
    const result = await this.db.prepare(`
      SELECT id, code, name, stock, min_stock, unit
      FROM products
      WHERE is_active = 1 AND stock <= min_stock AND tenant_id = ?
      ORDER BY (stock - min_stock) ASC
    `).bind(this.tenantId).all<{ id: string; code: string; name: string; stock: number; min_stock: number; unit: string }>();
    return result.results;
  }

  async getInventoryValue(): Promise<{ total_cost: number; total_items: number; product_count: number }> {
    const result = await this.db.prepare(`
      SELECT 
        SUM(stock * cost) as total_cost,
        SUM(stock) as total_items,
        COUNT(*) as product_count
      FROM products
      WHERE is_active = 1 AND tenant_id = ?
    `).bind(this.tenantId).first<{ total_cost: number; total_items: number; product_count: number }>();

    return result ?? { total_cost: 0, total_items: 0, product_count: 0 };
  }
}