/**
 * CashRegisterService — Substitui triggers PostgreSQL de saldo de caixa
 * 
 * No PG: trigger AFTER INSERT/DELETE ON cash_transactions → UPDATE cash_registers.current_balance
 * No D1: Transação atômica via db.batch() garantindo consistência
 * 
 * Multi-tenant: Todas as queries filtram por tenant_id
 */

import { D1Database } from '@cloudflare/workers-types';

export type TransactionType = 'SALE' | 'ADJUSTMENT' | 'SUPPLY' | 'BLEED' | 'OPENING' | 'CLOSING';

export interface CashTransactionInput {
  register_id: string;
  type: TransactionType;
  amount: number;
  description: string;
  reference_id?: string;
  operator_id: string;
  tenant_id?: string;
}

export interface CashRegisterState {
  id: string;
  tenant_id: string;
  status: 'OPEN' | 'CLOSED' | 'COUNTING';
  opened_at: string | null;
  operator_id: string;
  operator_name: string;
  opening_balance: number;
  current_balance: number;
  system_calculated: number | null;
  user_counted: number | null;
  difference: number | null;
  closed_at: string | null;
  final_count: number | null;
  created_at: string;
}

export interface TransactionSummary {
  type: TransactionType;
  count: number;
  total_amount: number;
}

export class CashRegisterService {
  constructor(
    private db: D1Database,
    private tenantId: string
  ) {}

  private tid() { return this.tenantId; }

  private calculateDelta(type: TransactionType, amount: number): number {
    switch (type) {
      case 'SALE': case 'SUPPLY': case 'OPENING': return amount;
      case 'BLEED': return -amount;
      case 'CLOSING': return 0;
      case 'ADJUSTMENT': return amount;
      default: return 0;
    }
  }

  async openRegister(
    operatorId: string,
    openingBalance: number,
    description: string = 'Abertura de caixa'
  ): Promise<{ register_id: string; transaction_id: string }> {
    const tid = this.tid();
    const registerId = crypto.randomUUID();
    const transactionId = crypto.randomUUID();
    const now = new Date().toISOString();

    const results = await this.db.batch([
      this.db.prepare(`
        INSERT INTO cash_registers (id, tenant_id, status, opened_at, operator_id, opening_balance, current_balance, created_at)
        VALUES (?, ?, 'OPEN', ?, ?, ?, ?, ?)
      `).bind(registerId, this.tid(), now, operatorId, openingBalance, openingBalance, now),

      this.db.prepare(`
        INSERT INTO cash_transactions (id, tenant_id, register_id, type, amount, description, operator_id, date, created_at)
        VALUES (?, ?, ?, 'OPENING', ?, ?, ?, ?, ?)
      `).bind(transactionId, tid, registerId, openingBalance, description, operatorId, now, now)
    ]);

    if (results.some(r => !r.success)) throw new Error('Falha ao abrir caixa');
    return { register_id: registerId, transaction_id: transactionId };
  }

  async recordTransaction(input: CashTransactionInput): Promise<{ transaction_id: string; new_balance: number }> {
    const tid = this.tid();
    const transactionId = crypto.randomUUID();
    const now = new Date().toISOString();
    const delta = this.calculateDelta(input.type, input.amount);

    const results = await this.db.batch([
      this.db.prepare(`
        INSERT INTO cash_transactions (id, tenant_id, register_id, type, amount, description, reference_id, operator_id, date, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(transactionId, tid, input.register_id, input.type, input.amount, input.description, input.reference_id ?? null, input.operator_id, now, now),

      this.db.prepare(`
        UPDATE cash_registers SET current_balance = current_balance + ? WHERE id = ? AND tenant_id = ?
      `).bind(delta, input.register_id, tid)
    ]);

    if (results.some(r => !r.success)) throw new Error('Falha ao registrar transação de caixa');

    const register = await this.db.prepare(
      `SELECT current_balance FROM cash_registers WHERE id = ? AND tenant_id = ?`
    ).bind(input.register_id, tid).first<{ current_balance: number }>();

    return { transaction_id: transactionId, new_balance: register?.current_balance ?? 0 };
  }

  async recordSale(registerId: string, amount: number, saleId: string, operatorId: string, description: string = 'Venda') {
    return this.recordTransaction({ register_id: registerId, type: 'SALE', amount, description, reference_id: saleId, operator_id: operatorId, tenant_id: this.tid() });
  }

  async recordSupply(registerId: string, amount: number, operatorId: string, description: string = 'Suprimento') {
    return this.recordTransaction({ register_id: registerId, type: 'SUPPLY', amount, description, operator_id: operatorId, tenant_id: this.tid() });
  }

  async recordBleed(registerId: string, amount: number, operatorId: string, description: string = 'Sangria') {
    return this.recordTransaction({ register_id: registerId, type: 'BLEED', amount, description, operator_id: operatorId, tenant_id: this.tid() });
  }

  async recordAdjustment(registerId: string, amount: number, operatorId: string, description: string) {
    return this.recordTransaction({ register_id: registerId, type: 'ADJUSTMENT', amount: Math.abs(amount), description, operator_id: operatorId, tenant_id: this.tid() });
  }

  async closeRegister(registerId: string, operatorId: string, userCounted: number, description: string = 'Fechamento de caixa'): Promise<any> {
    const tid = this.tid();
    const now = new Date().toISOString();

    const register = await this.getRegisterState(registerId);
    if (!register) throw new Error('Caixa não encontrado');
    if (register.status !== 'OPEN') throw new Error('Caixa não está aberto');

    const systemCalculated = register.current_balance;
    const difference = userCounted - systemCalculated;

    const closeResult = await this.db.prepare(`
      UPDATE cash_registers SET status = 'CLOSED', closed_at = ?, final_count = ?, system_calculated = ?, user_counted = ?, difference = ?
      WHERE id = ? AND tenant_id = ? AND status = 'OPEN'
    `).bind(now, userCounted, systemCalculated, userCounted, difference, registerId, tid).run();

    if ((closeResult.meta?.changes ?? 0) === 0) {
      throw new Error('Caixa já foi fechado ou não está aberto');
    }

    await this.recordTransaction({
      register_id: registerId, type: 'CLOSING', amount: userCounted, description, operator_id: operatorId, tenant_id: tid
    });

    return this.getRegisterState(registerId);
  }

  async openForCounting(registerId: string, _operatorId: string): Promise<void> {
    await this.db.prepare(`UPDATE cash_registers SET status = 'COUNTING' WHERE id = ? AND tenant_id = ? AND status = 'OPEN'`)
      .bind(registerId, this.tid()).run();
  }

  async cancelLastTransaction(registerId: string, operatorId: string): Promise<void> {
    const tid = this.tid();
    const lastTx = await this.db.prepare(`
      SELECT id, type, amount FROM cash_transactions
      WHERE register_id = ? AND tenant_id = ? AND type != 'OPENING' AND type != 'CLOSING'
      ORDER BY date DESC, created_at DESC LIMIT 1
    `).bind(registerId, tid).first<{ id: string; type: TransactionType; amount: number }>();

    if (!lastTx) throw new Error('Nenhuma transação para cancelar');

    const delta = this.calculateDelta(lastTx.type, lastTx.amount) * -1;

    const results = await this.db.batch([
      this.db.prepare(`DELETE FROM cash_transactions WHERE id = ? AND tenant_id = ?`).bind(lastTx.id, tid),
      this.db.prepare(`UPDATE cash_registers SET current_balance = current_balance + ? WHERE id = ? AND tenant_id = ?`).bind(delta, registerId, tid)
    ]);

    if (results.some(r => !r.success)) throw new Error('Falha ao cancelar transação');

    // Auditoria neutra: o delta de reversão já foi aplicado acima; registrar o
    // valor como ADJUSTMENT somaria o montante de novo, anulando o cancelamento.
    await this.recordTransaction({
      register_id: registerId, type: 'ADJUSTMENT', amount: 0,
      description: `Cancelamento de ${lastTx.type} no valor de R$ ${lastTx.amount.toFixed(2)} (tx: ${lastTx.id.slice(0,8)})`,
      operator_id: operatorId, tenant_id: tid
    });
  }

  async getRegisterState(registerId: string): Promise<any | null> {
    const tid = this.tid();
    const row = await this.db.prepare(`
      SELECT cr.*, u.name as operator_name
      FROM cash_registers cr
      JOIN users u ON cr.operator_id = u.id AND u.tenant_id = cr.tenant_id
      WHERE cr.id = ? AND cr.tenant_id = ?
    `).bind(registerId, tid).first<any>();
    return row ?? null;
  }

  async getOpenRegisterByOperator(operatorId: string): Promise<any | null> {
    const tid = this.tid();
    const row = await this.db.prepare(`
      SELECT cr.*, u.name as operator_name
      FROM cash_registers cr
      JOIN users u ON cr.operator_id = u.id AND u.tenant_id = cr.tenant_id
      WHERE cr.operator_id = ? AND cr.tenant_id = ? AND cr.status IN ('OPEN', 'COUNTING')
      ORDER BY cr.opened_at DESC LIMIT 1
    `).bind(operatorId, tid).first<any>();
    return row ?? null;
  }

  async getTransactions(registerId: string, { limit = 50, offset = 0, type }: { limit?: number; offset?: number; type?: string } = {}) {
    let query = `
      SELECT ct.*, u.name as operator_name
      FROM cash_transactions ct
      JOIN users u ON ct.operator_id = u.id AND u.tenant_id = ct.tenant_id
      WHERE ct.register_id = ? AND ct.tenant_id = ?
    `;
    const params: (string | number)[] = [registerId, this.tid()];

    if (type) { query += ` AND ct.type = ?`; params.push(type); }
    query += ` ORDER BY ct.date DESC, ct.created_at DESC LIMIT ? OFFSET ?`;
    params.push(limit, offset);

    return this.db.prepare(query).bind(...params).all();
  }

  async getTransactionSummary(registerId: string): Promise<any[]> {
    const result = await this.db.prepare(`
      SELECT type, COUNT(*) as count, SUM(amount) as total_amount
      FROM cash_transactions
      WHERE register_id = ? AND tenant_id = ?
      GROUP BY type ORDER BY type
    `).bind(registerId, this.tid()).all<any>();
    return result.results;
  }

  /**
   * Resumo completo do caixa no formato esperado pelo frontend legado/POS:
   * { register, transactions, totalSales }. `totalSales` soma todas as vendas
   * do turno (todos os meios), enquanto `transactions` traz apenas movimentos
   * de caixa (dinheiro).
   */
  async getRegisterSummary(registerId: string): Promise<{
    register: any;
    transactions: any[];
    totalSales: number;
  } | null> {
    const tid = this.tid();
    const register = await this.getRegisterState(registerId);
    if (!register) return null;

    const transactions = await this.db.prepare(`
      SELECT ct.*, u.name as operator_name
      FROM cash_transactions ct
      LEFT JOIN users u ON ct.operator_id = u.id AND u.tenant_id = ct.tenant_id
      WHERE ct.register_id = ? AND ct.tenant_id = ?
      ORDER BY ct.date ASC, ct.created_at ASC
    `).bind(registerId, tid).all<any>();

    const salesTotal = await this.db.prepare(`
      SELECT COALESCE(SUM(total), 0) as total
      FROM sales
      WHERE register_id = ? AND tenant_id = ? AND is_cancelled = 0
    `).bind(registerId, tid).first<{ total: number }>();

    return {
      register: {
        ...register,
        openingBalance: Number(register.opening_balance ?? 0),
        currentBalance: Number(register.current_balance ?? 0),
      },
      transactions: transactions.results ?? [],
      totalSales: Number(salesTotal?.total ?? 0),
    };
  }

  async validateRegisterIntegrity(registerId: string): Promise<{ valid: boolean; expected: number; actual: number; difference: number }> {
    const tid = this.tid();
    const register = await this.getRegisterState(registerId);
    if (!register) throw new Error('Caixa não encontrado');

    const sumResult = await this.db.prepare(`
      SELECT SUM(CASE type WHEN 'SALE' THEN amount WHEN 'SUPPLY' THEN amount WHEN 'BLEED' THEN -amount ELSE 0 END) as net_movement
      FROM cash_transactions WHERE register_id = ? AND tenant_id = ? AND type NOT IN ('OPENING', 'CLOSING')
    `).bind(registerId, tid).first<{ net_movement: number }>();

    const expected = register.opening_balance + (sumResult?.net_movement ?? 0);
    const actual = register.current_balance;
    const difference = actual - expected;

    return { valid: Math.abs(difference) < 0.01, expected, actual, difference };
  }
}