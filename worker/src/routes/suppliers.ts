/**
 * Rotas de fornecedores (porta de backend/src/routes/suppliers.ts para Hono).
 *
 * O backend original já usa zod — os schemas foram reaproveitados fielmente;
 * só adaptamos a leitura de body/params/query e os middlewares (router.use
 * Express → router.use('*', ...) Hono).
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { query, queryOne } from '../config/database';
import { authenticate, requireAdmin } from '../middleware';
import type { AppEnv } from '../types';

const router = new Hono<AppEnv>();

const documentNumber = z.string().transform(value => value.replace(/\D/g, ''))
  .pipe(z.string().regex(/^(\d{11}|\d{14})$/));
const fields = z.object({
  name: z.string().trim().min(1).max(200),
  document: documentNumber,
  email: z.string().max(255).optional(),
  phone: z.string().max(30).optional(),
  address: z.string().max(2000).optional(),
});

router.use('*', authenticate, requireAdmin);

router.get('/', async (c) => {
  const document = documentNumber.optional().safeParse(c.req.query('document'));
  if (!document.success) return c.json({ error: 'Informe CPF ou CNPJ válido.' }, 400);
  try {
    const suppliers = await query(
      'SELECT id, name, document, email, phone, address FROM suppliers WHERE is_active AND ($1::text IS NULL OR document = $1) ORDER BY name',
      [document.data ?? null],
    );
    return c.json(suppliers);
  } catch (error) {
    console.error('Falha ao consultar fornecedores:', error);
    return c.json({ error: 'Erro ao consultar fornecedores.' }, 500);
  }
});

router.post('/', async (c) => {
  const parsed = fields.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'Confira o nome e o documento do fornecedor.' }, 400);
  const { name, document, email, phone, address } = parsed.data;
  try {
    const supplier = await queryOne(`
            INSERT INTO suppliers (name, document, email, phone, address, created_by)
            VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT (document) DO UPDATE SET name = EXCLUDED.name,
                email = COALESCE(EXCLUDED.email, suppliers.email), phone = COALESCE(EXCLUDED.phone, suppliers.phone),
                address = COALESCE(EXCLUDED.address, suppliers.address), updated_at = NOW()
            WHERE suppliers.is_active
            RETURNING id, name, document, email, phone, address
        `, [name, document, email || null, phone || null, address || null, c.get('user')!.id]);
    if (!supplier) return c.json({ error: 'O fornecedor está inativo.' }, 409);
    return c.json(supplier, 201);
  } catch (error) {
    console.error('Falha ao salvar fornecedor:', error);
    return c.json({ error: 'Erro ao salvar fornecedor.' }, 500);
  }
});

export { router as supplierRoutes };
