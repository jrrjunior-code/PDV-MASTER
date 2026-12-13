/**
 * Rotas de clientes (porta de backend/src/routes/customers.ts para Hono).
 *
 * Mudanças: express-validator → zod (padrão do projeto, ver auth.ts).
 * Tudo o mais — SQL, respostas, status codes — permanece idêntico.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { query, queryOne } from '../config/database';
import { authenticate, requireAdmin } from '../middleware';
import type { AppEnv } from '../types';

const router = new Hono<AppEnv>();

// Normaliza documento (CPF/CNPJ) — idêntico ao backend
const normalizeDocument = (raw: unknown): { document: string | null } | { error: string } => {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { document: null };
  }
  const digits = String(raw).replace(/\D/g, '');
  if (digits.length !== 11 && digits.length !== 14) {
    return { error: 'Documento inválido: informe 11 dígitos (CPF) ou 14 dígitos (CNPJ)' };
  }
  return { document: digits };
};

// Schemas zod (substituem express-validator)
const customerQuerySchema = z.object({
  search: z.string().optional(),
  active: z.union([z.string(), z.boolean()]).optional().transform(v => {
    if (v === 'true') return true;
    if (v === 'false') return false;
    return v;
  }),
});

const customerParamsSchema = z.object({
  id: z.string().uuid(),
});

const createCustomerSchema = z.object({
  name: z.string().min(1),
  document: z.string().optional(),
  email: z.string().email().optional(),
  phone: z.string().optional(),
  address: z.string().optional(),
  creditLimit: z.number().nonnegative().optional(),
});

const updateCustomerSchema = z.object({
  name: z.string().min(1).optional(),
  document: z.string().optional(),
  email: z.string().email().optional(),
  phone: z.string().optional(),
  address: z.string().optional(),
  creditLimit: z.number().nonnegative().optional(),
  isActive: z.boolean().optional(),
});

// Get all customers
router.get('/', authenticate, async (c) => {
  try {
    const queryParsed = customerQuerySchema.safeParse({
      search: c.req.query('search'),
      active: c.req.query('active'),
    });
    const { search, active } = queryParsed.success ? queryParsed.data : { search: undefined, active: undefined };

    let queryText = 'SELECT * FROM customers WHERE 1=1';
    const params: any[] = [];
    let paramIndex = 1;

    if (active !== undefined) {
      queryText += ` AND is_active = $${paramIndex}`;
      params.push(active);
      paramIndex++;
    }

    if (typeof search === 'string') {
      const digits = search.replace(/\D/g, '');
      if (digits.length >= 3 && /^[\d.\/\s-]+$/.test(search)) {
        queryText += ` AND regexp_replace(document, '[^0-9]', '', 'g') LIKE $${paramIndex}`;
        params.push(`%${digits}%`);
      } else {
        const user = c.get('user')!;
        queryText += ` AND (name ILIKE $${paramIndex}${user.role === 'ADMIN' ? ` OR email ILIKE $${paramIndex}` : ''})`;
        params.push(`%${search}%`);
      }
    }

    queryText += ' ORDER BY name ASC';
    if (search) queryText += ' LIMIT 20';
    const customers = await query(queryText, params);

    const user = c.get('user')!;
    if (user.role !== 'ADMIN') {
      return c.json(customers.map(({ id, name }) => ({ id, name })));
    }
    return c.json(customers.map(c => ({
      ...c,
      creditLimit: parseFloat(c.credit_limit),
      currentDebt: parseFloat(c.current_debt),
    })));
  } catch (error) {
    console.error('Get customers error:', error);
    return c.json({ error: 'Erro ao buscar clientes' }, 500);
  }
});

// Get single customer
router.get('/:id', authenticate, requireAdmin, async (c) => {
  try {
    const paramsParsed = customerParamsSchema.safeParse({ id: c.req.param('id') });
    if (!paramsParsed.success) {
      return c.json({ error: 'Dados inválidos', details: paramsParsed.error.issues }, 400);
    }
    const { id } = paramsParsed.data;
    const customer = await queryOne('SELECT * FROM customers WHERE id = $1', [id]);

    if (!customer) {
      return c.json({ error: 'Cliente não encontrado' }, 404);
    }

    return c.json({
      ...customer,
      creditLimit: parseFloat(customer.credit_limit),
      currentDebt: parseFloat(customer.current_debt),
    });
  } catch (error) {
    console.error('Get customer error:', error);
    return c.json({ error: 'Erro ao buscar cliente' }, 500);
  }
});

// Create customer
router.post('/', authenticate, requireAdmin, async (c) => {
  try {
    const parsed = createCustomerSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: 'Dados inválidos', details: parsed.error.issues }, 400);
    }
    const cBody = parsed.data;
    const normalized = normalizeDocument(cBody.document);
    if ('error' in normalized) {
      return c.json({ error: normalized.error }, 400);
    }
    const result = await queryOne(`
      INSERT INTO customers (
        name, document, email, phone, address, credit_limit, created_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *
    `, [
      cBody.name, normalized.document, cBody.email, cBody.phone, cBody.address, cBody.creditLimit || 0, c.get('user')!.id
    ]);

    return c.json(result, 201);
  } catch (error) {
    console.error('Create customer error:', error);
    return c.json({ error: 'Erro ao criar cliente' }, 500);
  }
});

// Update customer
router.put('/:id', authenticate, requireAdmin, async (c) => {
  try {
    const paramsParsed = customerParamsSchema.safeParse({ id: c.req.param('id') });
    if (!paramsParsed.success) {
      return c.json({ error: 'Dados inválidos', details: paramsParsed.error.issues }, 400);
    }
    const { id } = paramsParsed.data;

    const parsed = updateCustomerSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: 'Dados inválidos', details: parsed.error.issues }, 400);
    }
    const cBody = parsed.data;

    const normalized = cBody.document === undefined
      ? { document: undefined }
      : normalizeDocument(cBody.document);
    if ('error' in normalized) {
      return c.json({ error: normalized.error }, 400);
    }

    const result = await queryOne(`
      UPDATE customers SET
        name = COALESCE($1, name),
        document = COALESCE($2, document),
        email = COALESCE($3, email),
        phone = COALESCE($4, phone),
        address = COALESCE($5, address),
        credit_limit = COALESCE($6, credit_limit),
        is_active = COALESCE($7, is_active),
        updated_at = NOW(),
        updated_by = $8
      WHERE id = $9
      RETURNING *
    `, [
      cBody.name, normalized.document, cBody.email, cBody.phone, cBody.address, cBody.creditLimit, cBody.isActive, c.get('user')!.id, id
    ]);

    if (!result) {
      return c.json({ error: 'Cliente não encontrado' }, 404);
    }

    return c.json(result);
  } catch (error) {
    console.error('Update customer error:', error);
    return c.json({ error: 'Erro ao atualizar cliente' }, 500);
  }
});

export { router as customerRoutes };