/**
 * CashRegisterService — Substitui triggers PostgreSQL de saldo de caixa
 * 
 * No PG: trigger AFTER INSERT/DELETE ON cash_transactions → UPDATE cash_registers.current_balance
 * No D1: Transação atômica via db.batch() garantindo consistência
 */

import { D1Database } from '@cloudflare/workers-types';

export type TransactionType = 'SALE' | 'ADJUSTMENT' | 'SUPPLY' | 'BLEED' | 'OPENING' | 'CLOSING';

export interface CashTransactionInput {
  register_id: string;
  type: TransactionType;
  amount: number;
  description: string;
  reference_id?: string; // Sale ID or adjustment ref
  operator_id: string;
}

export interface CashRegisterState {
  id: string;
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
  constructor(private db: D1Database) {}

  /**
   * Abre um novo caixa
   */
  async openRegister(
    operatorId: string,
    openingBalance: number,
    description: string = 'Abertura de caixa'
  ): Promise<{ register_id: string; transaction_id: string }> {
    const registerId = crypto.randomUUID();
    const transactionId = crypto.randomUUID();
    const now = new Date().toISOString();

    const results = await this.db.batch([
      // 1. Cria registro do caixa
      this.db.prepare(`
        INSERT INTO cash_registers (id, status, opened_at, operator_id, opening_balance, current_balance, created_at)
        VALUES (?, 'OPEN', ?, ?, ?, ?, ?)
      `).bind(registerId, now, operatorId, openingBalance, openingBalance, now),

      // 2. Registra transação de abertura
      this.db.prepare(`
        INSERT INTO cash_transactions (id, register_id, type, amount, description, operator_id, date, created_at)
        VALUES (?, ?, 'OPENING', ?, ?, ?, ?, ?)
      `).bind(transactionId, registerId, openingBalance, description, operatorId, now, now)
    ]);

    if (results.some(r => !r.success)) {
      throw new Error('Falha ao abrir caixa');
    }

    return { register_id: registerId, transaction_id: transactionId };
  }

  /**
   * Registra transação de caixa (venda, suprimento, sangria, ajuste)
   * Substitui: trigger cash_transactions_balance_update (PG)
   */
  async recordTransaction(input: CashTransactionInput): Promise<{ transaction_id: string; new_balance: number }> {
    const transactionId = crypto.randomUUID();
    const now = new Date().toISOString();

    // Calcula delta no balance baseado no tipo
    const delta = this.calculateDelta(input.type, input.amount);

    const results = await this.db.batch([
      // 1. Insere transação
      this.db.prepare(`
        INSERT INTO cash_transactions (id, register_id, type, amount, description, reference_id, operator_id, date, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        transactionId,
        input.register_id,
        input.type,
        input.amount,
        input.description,
        input.reference_id ?? null,
        input.operator_id,
        now,
        now
      ),

      // 2. Atualiza saldo do caixa
      this.db.prepare(`
        UPDATE cash_registers 
        SET current_balance = current_balance + ?
        WHERE id = ?
      `).bind(delta, input.register_id)
    ]);

    if (results.some(r => !r.success)) {
      throw new Error('Falha ao registrar transação de caixa');
    }

    // Busca novo saldo
    const register = await this.db.prepare(
      `SELECT current_balance FROM cash_registers WHERE id = ?`
    ).bind(input.register_id).first<{ current_balance: number }>();

    return {
      transaction_id: transactionId,
      new_balance: register?.current_balance ?? 0
    };
  }

  /**
   * Registra venda (SALE) — delega para recordTransaction
   */
  async recordSale(
    registerId: string,
    amount: number,
    saleId: string,
    operatorId: string,
    description: string = 'Venda'
  ) {
    return this.recordTransaction({
      register_id: registerId,
      type: 'SALE',
      amount,
      description,
      reference_id: saleId,
      operator_id: operatorId
    });
  }

  /**
   * Registra suprimento (SUPPLY) — entrada de dinheiro
   */
  async recordSupply(
    registerId: string,
    amount: number,
    operatorId: string,
    description: string = 'Suprimento'
  ) {
    return this.recordTransaction({
      register_id: registerId,
      type: 'SUPPLY',
      amount,
      description,
      operator_id: operatorId
    });
  }

  /**
   * Registra sangria (BLEED) — saída de dinheiro
   */
  async recordBleed(
    registerId: string,
    amount: number,
    operatorId: string,
    description: string = 'Sangria'
  ) {
    return this.recordTransaction({
      register_id: registerId,
      type: 'BLEED',
      amount,
      description,
      operator_id: operatorId
    });
  }

  /**
   * Registra ajuste (ADJUSTMENT) — correção manual
   */
  async recordAdjustment(
    registerId: string,
    amount: number, // positivo = entrada, negativo = saída
    operatorId: string,
    description: string
  ) {
    return this.recordTransaction({
      register_id: registerId,
      type: 'ADJUSTMENT',
      amount: Math.abs(amount),
      description,
      operator_id: operatorId
    });
  }

  /**
   * Fecha o caixa — contagem final
   */
  async closeRegister(
    registerId: string,
    operatorId: string,
    userCounted: number,
    description: string = 'Fechamento de caixa'
  ): Promise<CashRegisterState> {
    const now = new Date().toISOString();

    // Busca estado atual
    const register = await this.getRegisterState(registerId);
    if (!register) throw new Error('Caixa não encontrado');
    if (register.status !== 'OPEN') throw new Error('Caixa não está aberto');

    const systemCalculated = register.current_balance;
    const difference = userCounted - systemCalculated;

    // Registra transação de fechamento
    await this.recordTransaction({
      register_id: registerId,
      type: 'CLOSING',
      amount: userCounted, // Valor contado pelo operador
      description,
      operator_id: operatorId
    });

    // Atualiza caixa para CLOSED
    await this.db.prepare(`
      UPDATE cash_registers
      SET status = 'CLOSED',
          closed_at = ?,
          final_count = ?,
          system_calculated = ?,
          user_counted = ?,
          difference = ?
      WHERE id = ?
    `).bind(now, userCounted, systemCalculated, userCounted, difference, registerId).run();

    return this.getRegisterState(registerId) as Promise<CashRegisterState>;
  }

  /**
   * Reabre caixa para contagem (COUNTING status)
   */
  async openForCounting(registerId: string, operatorId: string): Promise<void> {
    await this.db.prepare(`
      UPDATE cash_registers SET status = 'COUNTING' WHERE id = ? AND status = 'OPEN'
    `).bind(registerId).run();
  }

  /**
   * Cancela última transação (DELETE em cash_transactions + reversão balance)
   * Substitui: trigger AFTER DELETE ON cash_transactions (PG)
   */
  async cancelLastTransaction(registerId: string, operatorId: string): Promise<void> {
    // Busca última transação não-cancelada
    const lastTx = await this.db.prepare(`
      SELECT id, type, amount FROM cash_transactions
      WHERE register_id = ? AND type != 'OPENING' AND type != 'CLOSING'
      ORDER BY date DESC, created_at DESC LIMIT 1
    `).bind(registerId).first<{ id: string; type: TransactionType; amount: number }>();

    if (!lastTx) throw new Error('Nenhuma transação para cancelar');

    const delta = this.calculateDelta(lastTx.type, lastTx.amount) * -1; // Reverte

    const results = await this.db.batch([
      // 1. Deleta transação
      this.db.prepare(`DELETE FROM cash_transactions WHERE id = ?`).bind(lastTx.id),
      // 2. Reverte saldo
      this.db.prepare(`
        UPDATE cash_registers SET current_balance = current_balance + ? WHERE id = ?
      `).bind(delta, registerId)
    ]);

    if (results.some(r => !r.success)) {
      throw new Error('Falha ao cancelar transação');
    }

    // Registra ajuste de cancelamento para auditoria
    await this.recordTransaction({
      register_id: registerId,
      type: 'ADJUSTMENT',
      amount: lastTx.amount,
      description: `Cancelamento de ${lastTx.type} (tx: ${lastTx.id.slice(0,8)})`,
      operator_id: operatorId
    });
  }

  /**
   * Consulta estado atual do caixa
   */
  async getRegisterState(registerId: string): Promise<CashRegisterState | null> {
    const row = await this.db.prepare(`
      SELECT cr.*, u.name as operator_name
      FROM cash_registers cr
      JOIN users u ON cr.operator_id = u.id
      WHERE cr.id = ?
    `).bind(registerId).first<CashRegisterState>();

    return row ?? null;
  }

  /**
   * Consulta caixa aberto do operador
   */
  async getOpenRegisterByOperator(operatorId: string): Promise<CashRegisterState | null> {
    const row = await this.db.prepare(`
      SELECT cr.*, u.name as operator_name
      FROM cash_registers cr
      JOIN users u ON cr.operator_id = u.id
      WHERE cr.operator_id = ? AND cr.status IN ('OPEN', 'COUNTING')
      ORDER BY cr.opened_at DESC LIMIT 1
    `).bind(operatorId).first<CashRegisterState>();

    return row ?? null;
  }

  /**
   * Lista transações do caixa com paginação
   */
  async getTransactions(
    registerId: string,
    { limit = 50, offset = 0, type }: { limit?: number; offset?: number; type?: TransactionType } = {}
  ) {
    let query = `
      SELECT ct.*, u.name as operator_name
      FROM cash_transactions ct
      JOIN users u ON ct.operator_id = u.id
      WHERE ct.register_id = ?
    `;
    const params: (string | number)[] = [registerId];

    if (type) {
      query += ` AND ct.type = ?`;
      params.push(type);
    }

    query += ` ORDER BY ct.date DESC, ct.created_at DESC LIMIT ? OFFSET ?`;
    params.push(limit, offset);

    return this.db.prepare(query).bind(...params).all();
  }

  /**
   * Resumo de transações por tipo (para fechamento)
   */
  async getTransactionSummary(registerId: string): Promise<TransactionSummary[]> {
    return this.db.prepare(`
      SELECT type, COUNT(*) as count, SUM(amount) as total_amount
      FROM cash_transactions
      WHERE register_id = ?
      GROUP BY type
      ORDER BY type
    `).bind(registerId).all<TransactionSummary>();
  }

  /**
   * Calcula delta no saldo baseado no tipo de transação
   * Replica lógica do trigger PG: apply_cash_transaction_balance()
   */
  private calculateDelta(type: TransactionType, amount: number): number {
    switch (type) {
      case 'SALE':
      case 'SUPPLY':
        return amount; // Entrada
      case 'BLEED':
        return -amount; // Saída
      case 'OPENING':
        return amount; // Saldo inicial
      case 'CLOSING':
        return 0; // Não altera saldo (apenas registra contagem)
      case 'ADJUSTMENT':
        return amount; // Positivo por convenção; sinal negativo via recordAdjustment
      default:
        return 0;
    }
  }

  /**
   * Valida integridade do caixa (soma transações = current_balance - opening_balance)
   */
  async validateRegisterIntegrity(registerId: string): Promise<{ valid: boolean; expected: number; actual: number; difference: number }> {
    const register = await this.getRegisterState(registerId);
    if (!register) throw new Error('Caixa não encontrado');

    const sumResult = await this.db.prepare(`
      SELECT 
        SUM(CASE type WHEN 'SALE' THEN amount WHEN 'SUPPLY' THEN amount WHEN 'BLEED' THEN -amount ELSE 0 END) as net_movement
      FROM cash_transactions
      WHERE register_id = ? AND type NOT IN ('OPENING', 'CLOSING')
    `).bind(registerId).first<{ net_movement: number }>();

    const expected = register.opening_balance + (sumResult?.net_movement ?? 0);
    const actual = register.current_balance;
    const difference = actual - expected;

    return {
      valid: Math.abs(difference) < 0.01,
      expected,
      actual,
      difference
    };
  }
}