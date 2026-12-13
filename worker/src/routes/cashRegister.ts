/**
 * Rotas de caixa (porta de backend/src/routes/cashRegister.ts para Hono).
 *
 * Mudanças: express-validator (body/param isFloat/isIn/isUUID) → zod (padrão
 * do projeto). Tudo o mais — SQL, respostas, status codes — permanece idêntico.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { query, queryOne, transaction } from '../config/database';
import { authenticate, requireAdmin } from '../middleware';
import type { AppEnv } from '../types';

const router = new Hono<AppEnv>();

// Schemas zod (substituem express-validator)
const openRegisterSchema = z.object({
  openingBalance: z.number().min(0),
});

const closeRegisterSchema = z.object({
  userCountedAmount: z.number().min(0),
});

const cashTransactionSchema = z.object({
  type: z.enum(['SUPPLY', 'BLEED']),
  amount: z.number().min(0.01),
  description: z.string().min(1),
});

const registerParamsSchema = z.object({
  id: z.string().uuid(),
});

// Get current open register for user
router.get('/current', authenticate, async (c) => {
  try {
    const user = c.get('user')!;
    const register = await queryOne(`
            SELECT * FROM cash_registers 
            WHERE operator_id = $1 AND status = 'OPEN' 
            ORDER BY opened_at DESC LIMIT 1
        `, [user.id]);

    if (!register) {
      return c.json({ error: 'Nenhum caixa aberto encontrado' }, 404);
    }

    return c.json({
      ...register,
      openingBalance: parseFloat(register.opening_balance),
      currentBalance: parseFloat(register.current_balance)
    });
  } catch (error) {
    console.error('Get current register error:', error);
    return c.json({ error: 'Erro ao buscar caixa atual' }, 500);
  }
});

// Get closed registers
router.get('/closed', authenticate, async (c) => {
  try {
    const user = c.get('user')!;
    const registers = await query(`
            SELECT * FROM cash_registers 
            WHERE status = 'CLOSED' AND ($1::boolean OR operator_id = $2)
            ORDER BY closed_at DESC LIMIT 50
        `, [user.role === 'ADMIN', user.id]);

    return c.json(registers.map(r => ({
      ...r,
      openingBalance: parseFloat(r.opening_balance),
      currentBalance: parseFloat(r.current_balance),
      finalCount: parseFloat(r.final_count),
      difference: parseFloat(r.difference)
    })));
  } catch (error) {
    console.error('Get closed registers error:', error);
    return c.json({ error: 'Erro ao buscar caixas fechados' }, 500);
  }
});

// Open register
router.post('/open', authenticate, async (c) => {
  try {
    const parsed = openRegisterSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: 'Dados inválidos', details: parsed.error.issues }, 400);
    }
    const { openingBalance } = parsed.data;
    const user = c.get('user')!;
    const operatorId = user.id;

    const register = await transaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`register:${operatorId}`]);
      const result = await client.query(`
                INSERT INTO cash_registers (operator_id, status, opened_at, opening_balance, current_balance)
                SELECT $1, 'OPEN', NOW(), $2, $2
                WHERE NOT EXISTS (
                    SELECT 1 FROM cash_registers WHERE operator_id = $1 AND status = 'OPEN'
                )
                RETURNING *
            `, [operatorId, openingBalance]);
      return result.rows[0];
    });
    if (!register) {
      return c.json({ error: 'Já existe um caixa aberto para este operador' }, 400);
    }

    return c.json({
      register: {
        ...register,
        openingBalance: parseFloat(register.opening_balance),
        currentBalance: parseFloat(register.current_balance)
      }
    }, 201);
  } catch (error) {
    console.error('Open register error:', error);
    return c.json({ error: 'Erro ao abrir caixa' }, 500);
  }
});

// Close register
router.post('/close', authenticate, async (c) => {
  try {
    const parsed = closeRegisterSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: 'Dados inválidos', details: parsed.error.issues }, 400);
    }
    const { userCountedAmount } = parsed.data;
    const user = c.get('user')!;
    const operatorId = user.id;

    const result = await queryOne(`
            UPDATE cash_registers SET
                status = 'CLOSED',
                closed_at = NOW(),
                final_count = $1,
                difference = $1 - current_balance,
                system_calculated = current_balance
            WHERE id = (
                SELECT id FROM cash_registers
                WHERE operator_id = $2 AND status = 'OPEN'
                ORDER BY opened_at DESC LIMIT 1
            ) AND status = 'OPEN'
            RETURNING *
        `, [userCountedAmount, operatorId]);
    if (!result) {
      return c.json({ error: 'Nenhum caixa aberto encontrado para fechar' }, 404);
    }

    return c.json({
      register: {
        ...result,
        openingBalance: parseFloat(result.opening_balance),
        currentBalance: parseFloat(result.current_balance),
        finalCount: parseFloat(result.final_count),
        difference: parseFloat(result.difference)
      }
    });
  } catch (error) {
    console.error('Close register error:', error);
    return c.json({ error: 'Erro ao fechar caixa' }, 500);
  }
});

// Admin: list every open register (used by the forced closing screen)
router.get('/open', authenticate, requireAdmin, async (c) => {
  try {
    const registers = await query(`
            SELECT cr.*, u.name AS operator_name
            FROM cash_registers cr
            JOIN users u ON u.id = cr.operator_id
            WHERE cr.status = 'OPEN'
            ORDER BY cr.opened_at ASC
        `);

    return c.json(registers.map(r => ({
      ...r,
      openingBalance: parseFloat(r.opening_balance),
      currentBalance: parseFloat(r.current_balance)
    })));
  } catch (error) {
    console.error('List open registers error:', error);
    return c.json({ error: 'Erro ao buscar caixas abertos' }, 500);
  }
});

// Admin: force close any open register using the system balance as the count
router.post('/:id/force-close', authenticate, requireAdmin, async (c) => {
  try {
    const paramsParsed = registerParamsSchema.safeParse({ id: c.req.param('id') });
    if (!paramsParsed.success) {
      return c.json({ error: 'Dados inválidos', details: paramsParsed.error.issues }, 400);
    }
    const { id } = paramsParsed.data;

    const result = await queryOne(`
            UPDATE cash_registers SET
                status = 'CLOSED',
                closed_at = NOW(),
                final_count = current_balance,
                difference = 0,
                system_calculated = current_balance
            WHERE id = $1 AND status = 'OPEN'
            RETURNING *
        `, [id]);
    if (!result) {
      return c.json({ error: 'Nenhum caixa aberto encontrado para fechar' }, 404);
    }

    return c.json({
      register: {
        ...result,
        openingBalance: parseFloat(result.opening_balance),
        currentBalance: parseFloat(result.current_balance),
        finalCount: parseFloat(result.final_count),
        difference: parseFloat(result.difference)
      }
    });
  } catch (error) {
    console.error('Force close register error:', error);
    return c.json({ error: 'Erro ao fechar caixa' }, 500);
  }
});

// Add cash transaction (supply/bleed)
router.post('/transaction', authenticate, async (c) => {
  try {
    const parsed = cashTransactionSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: 'Dados inválidos', details: parsed.error.issues }, 400);
    }
    const { type, amount, description } = parsed.data;
    const user = c.get('user')!;
    const operatorId = user.id;

    const inserted = await transaction(async client => {
      const result = await client.query(
        "SELECT id FROM cash_registers WHERE operator_id = $1 AND status = 'OPEN' ORDER BY opened_at DESC LIMIT 1 FOR UPDATE",
        [operatorId],
      );
      const register = result.rows[0];
      if (!register) return false;
      await client.query(`
                INSERT INTO cash_transactions (register_id, type, amount, description, operator_id)
                VALUES ($1, $2, $3, $4, $5)
            `, [register.id, type, amount, description, operatorId]);
      return true;
    });
    if (!inserted) {
      return c.json({ error: 'Nenhum caixa aberto encontrado' }, 404);
    }

    return c.json({ message: 'Transação registrada com sucesso' });
  } catch (error) {
    console.error('Cash transaction error:', error);
    return c.json({ error: 'Erro ao registrar transação de caixa' }, 500);
  }
});

// Get register summary
router.get('/:id/summary', authenticate, async (c) => {
  try {
    const paramsParsed = registerParamsSchema.safeParse({ id: c.req.param('id') });
    if (!paramsParsed.success) {
      return c.json({ error: 'Dados inválidos', details: paramsParsed.error.issues }, 400);
    }
    const { id } = paramsParsed.data;
    const user = c.get('user')!;

    const register = await queryOne("SELECT * FROM cash_registers WHERE id = $1 AND ($2::boolean OR operator_id = $3)", [id, user.role === 'ADMIN', user.id]);
    if (!register) {
      return c.json({ error: 'Caixa não encontrado' }, 404);
    }

    const transactions = await query(`
            SELECT * FROM cash_transactions WHERE register_id = $1 ORDER BY date ASC
        `, [id]);

    const salesTotal = await queryOne(`
            SELECT COALESCE(SUM(total), 0) as total FROM sales WHERE register_id = $1 AND is_cancelled = false
        `, [id]);

    return c.json({
      register: {
        ...register,
        openingBalance: parseFloat(register.opening_balance),
        currentBalance: parseFloat(register.current_balance)
      },
      transactions: transactions.map(t => ({
        ...t,
        amount: parseFloat(t.amount)
      })),
      totalSales: parseFloat(salesTotal.total)
    });
  } catch (error) {
    console.error('Register summary error:', error);
    return c.json({ error: 'Erro ao buscar resumo do caixa' }, 500);
  }
});

// Get all cash transactions
router.get('/transactions', authenticate, requireAdmin, async (c) => {
  try {
    const transactions = await query(`
            SELECT ct.*, cr.operator_id as register_operator
            FROM cash_transactions ct
            JOIN cash_registers cr ON ct.register_id = cr.id
            ORDER BY ct.date DESC
        `);

    return c.json(transactions.map(t => ({
      ...t,
      amount: parseFloat(t.amount)
    })));
  } catch (error) {
    console.error('Get transactions error:', error);
    return c.json({ error: 'Erro ao buscar transações de caixa' }, 500);
  }
});

export { router as registerRoutes };
