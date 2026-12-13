/**
 * Rotas financeiras (porta de backend/src/routes/finance.ts para Hono).
 *
 * Mudanças: express-validator → zod (padrão do projeto, ver auth.ts).
 * O DELETE do backend checava result.rowCount; o helper query() do Worker
 * retorna só rows, então usamos transaction() (mesma API do sales.ts) para
 * manter o SQL idêntico e ler rowCount do client.
 * Tudo o mais — SQL, respostas, status codes — permanece idêntico.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { query, queryOne, transaction } from '../config/database';
import { authenticate, requireAdmin } from '../middleware';
import type { AppEnv } from '../types';

const router = new Hono<AppEnv>();

// Data em ISO 8601 — express-validator isISO8601 aceita '2024-01-01' (só data),
// então usamos Date.parse em vez de z.string().datetime() (que exige hora).
const isoDate = z
  .string()
  .refine((v) => !Number.isNaN(Date.parse(v)), { message: 'Data inválida (use ISO 8601)' });

// Schemas zod (substituem express-validator)
const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  type: z.enum(['INCOME', 'EXPENSE']).optional(),
  startDate: isoDate.optional(),
  endDate: isoDate.optional(),
  category: z.string().optional(),
});

const createFinanceSchema = z.object({
  type: z.enum(['INCOME', 'EXPENSE']),
  description: z.string().trim().min(1).max(200),
  amount: z.number().min(0),
  category: z.string().trim().min(1).max(50),
  date: isoDate.optional(),
  dueDate: isoDate.optional(),
  status: z.enum(['PAID', 'PENDING', 'OVERDUE']).optional(),
  notes: z.string().max(500).optional(),
});

const updateFinanceSchema = z.object({
  type: z.enum(['INCOME', 'EXPENSE']).optional(),
  description: z.string().trim().min(1).max(200).optional(),
  amount: z.number().min(0).optional(),
  category: z.string().trim().min(1).max(50).optional(),
  date: isoDate.optional(),
  dueDate: isoDate.optional(),
  status: z.enum(['PAID', 'PENDING', 'OVERDUE']).optional(),
  notes: z.string().max(500).optional(),
});

const idParamsSchema = z.object({
  id: z.string().uuid(),
});

// Get financial records with filtering
router.get('/', authenticate, requireAdmin, async (c) => {
  try {
    const parsed = listQuerySchema.safeParse({
      page: c.req.query('page'),
      limit: c.req.query('limit'),
      type: c.req.query('type'),
      startDate: c.req.query('startDate'),
      endDate: c.req.query('endDate'),
      category: c.req.query('category'),
    });
    if (!parsed.success) {
      return c.json({ error: 'Dados inválidos', details: parsed.error.issues }, 400);
    }
    const page = parsed.data.page ?? 1;
    const limit = parsed.data.limit ?? 50;
    const offset = (page - 1) * limit;
    const { type, startDate, endDate, category } = parsed.data;

    let queryText = `
            SELECT id, type, description, amount, category, date, status,
                   due_date, notes, created_at, updated_at
            FROM financial_records
            WHERE 1=1
        `;

    const params: any[] = [];
    let paramIndex = 1;

    if (type) {
      queryText += ` AND type = $${paramIndex}`;
      params.push(type);
      paramIndex++;
    }

    if (startDate) {
      queryText += ` AND date >= $${paramIndex}`;
      params.push(new Date(startDate as string));
      paramIndex++;
    }

    if (endDate) {
      queryText += ` AND date <= $${paramIndex}`;
      params.push(new Date(endDate as string));
      paramIndex++;
    }

    if (category) {
      queryText += ` AND category ILIKE $${paramIndex}`;
      params.push(`%${category}%`);
      paramIndex++;
    }

    queryText += ` ORDER BY date DESC LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
    params.push(limit, offset);

    const records = await query(queryText, params);

    // Get total count
    let countQuery = `
            SELECT COUNT(*) AS total,
                   COALESCE(SUM(amount) FILTER (WHERE type = 'INCOME'), 0) AS income,
                   COALESCE(SUM(amount) FILTER (WHERE type = 'EXPENSE'), 0) AS expense
            FROM financial_records WHERE 1=1
        `;
    const countParams: any[] = [];
    let countParamIndex = 1;

    if (type) {
      countQuery += ` AND type = $${countParamIndex}`;
      countParams.push(type);
      countParamIndex++;
    }

    if (startDate) {
      countQuery += ` AND date >= $${countParamIndex}`;
      countParams.push(new Date(startDate as string));
      countParamIndex++;
    }

    if (endDate) {
      countQuery += ` AND date <= $${countParamIndex}`;
      countParams.push(new Date(endDate as string));
      countParamIndex++;
    }

    if (category) {
      countQuery += ` AND category ILIKE $${countParamIndex}`;
      countParams.push(`%${category}%`);
      countParamIndex++;
    }

    const totalResult = await queryOne(countQuery, countParams);
    const total = parseInt(totalResult?.total ?? '0');
    const totalPages = Math.ceil(total / limit);

    return c.json({
      records: records.map((r) => ({
        ...r,
        amount: parseFloat(r.amount),
      })),
      totals: { income: Number(totalResult?.income ?? 0), expense: Number(totalResult?.expense ?? 0) },
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNext: page < totalPages,
        hasPrev: page > 1,
      },
      filters: { type, startDate, endDate, category },
    });
  } catch (error) {
    console.error('Finance list error:', error);
    return c.json({ error: 'Erro ao buscar registros financeiros' }, 500);
  }
});

// Create financial record
router.post('/', authenticate, requireAdmin, async (c) => {
  try {
    const parsed = createFinanceSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: 'Dados inválidos', details: parsed.error.issues }, 400);
    }
    const {
      type, description, amount, category,
      status = 'PENDING', notes,
    } = parsed.data;
    const date = parsed.data.date !== undefined ? new Date(parsed.data.date) : new Date();
    const dueDate = parsed.data.dueDate !== undefined ? new Date(parsed.data.dueDate) : null;

    const userId = c.get('user')!.id;

    const result = await query(`
            INSERT INTO financial_records (
                type, description, amount, category, date, due_date, status, notes, created_by, updated_by
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
            RETURNING *
        `, [type, description, amount, category, date, dueDate, status, notes || null, userId]);

    return c.json({
      record: {
        ...result[0],
        amount: parseFloat(result[0].amount),
      },
      message: 'Registro financeiro criado com sucesso',
    }, 201);
  } catch (error) {
    console.error('Finance create error:', error);
    return c.json({ error: 'Erro ao criar registro financeiro' }, 500);
  }
});

// Update financial record
router.put('/:id', authenticate, requireAdmin, async (c) => {
  try {
    const paramsParsed = idParamsSchema.safeParse({ id: c.req.param('id') });
    if (!paramsParsed.success) {
      return c.json({ error: 'Dados inválidos', details: paramsParsed.error.issues }, 400);
    }
    const { id } = paramsParsed.data;

    const parsed = updateFinanceSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: 'Dados inválidos', details: parsed.error.issues }, 400);
    }
    const cBody = parsed.data;
    const userId = c.get('user')!.id;

    // Check if record exists
    const existing = await queryOne('SELECT id FROM financial_records WHERE id = $1', [id]);
    if (!existing) {
      return c.json({ error: 'Registro financeiro não encontrado' }, 404);
    }

    // Build update query dynamically
    const updates: string[] = [];
    const params: any[] = [];
    let paramIndex = 1;

    const fields: Record<string, unknown> = {
      type: cBody.type,
      description: cBody.description,
      amount: cBody.amount,
      category: cBody.category,
      date: cBody.date ? new Date(cBody.date) : undefined,
      due_date: cBody.dueDate ? new Date(cBody.dueDate) : undefined,
      status: cBody.status,
      notes: cBody.notes,
    };

    Object.entries(fields).forEach(([field, value]) => {
      if (value !== undefined) {
        updates.push(`${field} = $${paramIndex}`);
        params.push(value);
        paramIndex++;
      }
    });

    if (updates.length === 0) {
      return c.json({ error: 'Nenhum campo para atualizar' }, 400);
    }

    updates.push(`updated_at = NOW()`);
    updates.push(`updated_by = $${paramIndex}`);
    params.push(userId);
    paramIndex++;

    params.push(id);

    await query(`
            UPDATE financial_records SET ${updates.join(', ')} WHERE id = $${paramIndex}
        `, params);

    // Get updated record
    const updated = await queryOne(`
            SELECT * FROM financial_records WHERE id = $1
        `, [id]);

    return c.json({
      record: {
        ...updated,
        amount: parseFloat(updated.amount),
      },
      message: 'Registro financeiro atualizado com sucesso',
    });
  } catch (error) {
    console.error('Finance update error:', error);
    return c.json({ error: 'Erro ao atualizar registro financeiro' }, 500);
  }
});

// Delete financial record
router.delete('/:id', authenticate, requireAdmin, async (c) => {
  try {
    const paramsParsed = idParamsSchema.safeParse({ id: c.req.param('id') });
    if (!paramsParsed.success) {
      return c.json({ error: 'Dados inválidos', details: paramsParsed.error.issues }, 400);
    }
    const { id } = paramsParsed.data;

    // transaction() expõe o client do pg → rowCount disponível como no backend
    const result = await transaction(async (client) =>
      client.query('DELETE FROM financial_records WHERE id = $1', [id]),
    );

    if (result.rowCount === 0) {
      return c.json({ error: 'Registro financeiro não encontrado' }, 404);
    }

    return c.json({ message: 'Registro financeiro excluído com sucesso' });
  } catch (error) {
    console.error('Finance delete error:', error);
    return c.json({ error: 'Erro ao excluir registro financeiro' }, 500);
  }
});

// Get financial summary/analytics
router.get('/summary/dashboard', authenticate, requireAdmin, async (c) => {
  try {
    const currentMonth = new Date();
    currentMonth.setDate(1);
    currentMonth.setHours(0, 0, 0, 0);

    const nextMonth = new Date(currentMonth);
    nextMonth.setMonth(nextMonth.getMonth() + 1);

    // Get monthly financial summary
    const monthlySummary = await queryOne(`
            SELECT
                COALESCE(SUM(CASE WHEN type = 'INCOME' THEN amount ELSE 0 END), 0) as total_income,
                COALESCE(SUM(CASE WHEN type = 'EXPENSE' THEN amount ELSE 0 END), 0) as total_expense,
                COUNT(CASE WHEN type = 'INCOME' THEN 1 END) as income_count,
                COUNT(CASE WHEN type = 'EXPENSE' THEN 1 END) as expense_count
            FROM financial_records
            WHERE date >= $1 AND date < $2
        `, [currentMonth, nextMonth]);

    // Get pending payments
    const pendingPayments = await query(`
            SELECT id, description, amount, due_date, (due_date - CURRENT_DATE)::integer as days_remaining
            FROM financial_records
            WHERE status = 'PENDING' AND due_date IS NOT NULL
            AND due_date >= CURRENT_DATE
            ORDER BY due_date ASC
            LIMIT 5
        `);

    // Get overdue payments
    const overduePayments = await query(`
            SELECT id, description, amount, due_date, (CURRENT_DATE - due_date)::integer as days_overdue
            FROM financial_records
            WHERE status = 'PENDING' AND due_date IS NOT NULL
            AND due_date < CURRENT_DATE
            ORDER BY due_date ASC
        `);

    return c.json({
      monthlySummary: {
        totalIncome: parseFloat(monthlySummary.total_income),
        totalExpense: parseFloat(monthlySummary.total_expense),
        netProfit: parseFloat(monthlySummary.total_income) - parseFloat(monthlySummary.total_expense),
        incomeCount: parseInt(monthlySummary.income_count),
        expenseCount: parseInt(monthlySummary.expense_count),
      },
      pendingPayments: pendingPayments.map((p) => ({
        ...p,
        amount: parseFloat(p.amount),
      })),
      overduePayments: overduePayments.map((p) => ({
        ...p,
        amount: parseFloat(p.amount),
      })),
      period: {
        startDate: currentMonth.toISOString().split('T')[0],
        endDate: nextMonth.toISOString().split('T')[0],
      },
    });
  } catch (error) {
    console.error('Finance dashboard error:', error);
    return c.json({ error: 'Erro ao buscar resumo financeiro' }, 500);
  }
});

export { router as financeRoutes };
