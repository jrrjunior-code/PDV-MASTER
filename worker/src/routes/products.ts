/**
 * Rotas de produtos (porta de backend/src/routes/products.ts para Hono).
 *
 * Mudanças: express-validator → zod (padrão do projeto, ver auth.ts).
 * Tudo o mais — SQL, respostas, status codes — permanece idêntico.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { query, queryOne, transaction } from '../config/database';
import { authenticate, requireAdmin } from '../middleware';
import type { AppEnv } from '../types';

const router = new Hono<AppEnv>();

// Helpers de formatação (idênticos ao backend)
const formatNcm = (value?: string) => value?.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1.$2.$3') || null;
const formatCest = (value?: string) => value?.replace(/^(\d{2})(\d{3})(\d{2})$/, '$1.$2.$3') || null;

// Schemas zod (substituem express-validator)
const importedProductSchema = z.object({
  code: z.string().trim().min(1).max(20),
  name: z.string().trim().min(1).max(100),
  price: z.number().nonnegative().max(99999999.99).optional(),
  cost: z.number().nonnegative().max(99999999.99).optional(),
  stock: z.number().nonnegative().max(9999999.999).optional(),
  minStock: z.number().nonnegative().max(9999999.999).optional(),
  unit: z.string().trim().min(1).max(10).optional(),
  ncm: z.string().max(10).optional(),
  cest: z.string().max(10).optional(),
  origin: z.string().max(2).optional(),
  taxGroup: z.string().max(10).optional(),
});

const importSchema = z.object({
  products: z.array(importedProductSchema).min(1).max(1000),
});

const invoiceInputSchema = z.object({
  accessKey: z.string().regex(/^\d{44}$/),
  supplier: z.object({
    name: z.string().trim().min(1).max(200),
    document: z.string().transform(value => value.replace(/\D/g, '')).pipe(z.string().regex(/^\d{14}$/)),
    email: z.string().max(255).optional(),
    phone: z.string().max(30).optional(),
    address: z.string().max(2000).optional(),
  }),
  products: z.array(importedProductSchema.extend({
    quantity: z.number().positive().max(9999999.999),
  }).strip()).min(1).max(1000),
});

const productQuerySchema = z.object({
  search: z.string().optional(),
  active: z.union([z.string(), z.boolean()]).optional().transform(v => {
    if (v === 'true') return true;
    if (v === 'false') return false;
    return v;
  }),
});

const productParamsSchema = z.object({
  id: z.string().uuid(),
});

const createProductSchema = z.object({
  code: z.string().min(1),
  name: z.string().min(1),
  price: z.number().nonnegative(),
  cost: z.number().nonnegative().optional(),
  stock: z.number().nonnegative().optional(),
  minStock: z.number().nonnegative().optional(),
  unit: z.enum(['UN', 'KG', 'L', 'M']).optional(),
  ncm: z.string().optional(),
  cest: z.string().optional(),
  origin: z.string().optional(),
  taxGroup: z.string().optional(),
  barcode: z.string().optional(),
  description: z.string().optional(),
  imageUrl: z.string().optional(),
});

const updateProductSchema = z.object({
  name: z.string().min(1).optional(),
  price: z.number().nonnegative().optional(),
  cost: z.number().optional(),
  stock: z.number().optional(),
  minStock: z.number().optional(),
  ncm: z.string().optional(),
  cest: z.string().optional(),
  origin: z.string().optional(),
  taxGroup: z.string().optional(),
  unit: z.string().optional(),
  barcode: z.string().optional(),
  description: z.string().optional(),
  imageUrl: z.string().optional(),
  isActive: z.boolean().optional(),
});

const stockUpdateSchema = z.object({
  quantity: z.number(),
  type: z.enum(['SALE', 'ADJUSTMENT', 'SUPPLY', 'BLEED', 'OPENING', 'CLOSING']),
  documentRef: z.string().optional(),
  notes: z.string().optional(),
});

// Importação CSV de produtos
router.post('/import', authenticate, requireAdmin, async (c) => {
  try {
    const parsed = importSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `Dados de importação inválidos (${issue.path.join('.')}): ${issue.message}` }, 400);
    }
    const products = parsed.data.products.sort((a, b) => Buffer.compare(Buffer.from(a.code), Buffer.from(b.code)));
    if (new Set(products.map(product => product.code)).size !== products.length) {
      return c.json({ error: 'O arquivo contém códigos de produto duplicados.' }, 400);
    }

    try {
      await transaction(async (client) => {
        for (const p of products) {
          const result = await client.query(`
            INSERT INTO products (code, name, price, cost, min_stock, unit, ncm, cest, origin, tax_group)
            VALUES ($1, $2, COALESCE($3, 0), COALESCE($4, 0), COALESCE($5, 0), (jsonb_populate_record(NULL::products, jsonb_build_object('unit', COALESCE($6::text, 'UN')))).unit,
                $7, $8, COALESCE($9::origin_code, '0'), COALESCE($10::tax_group, 'A'))
            ON CONFLICT (code) DO UPDATE SET
                name = EXCLUDED.name, price = COALESCE($3, products.price), cost = COALESCE($4, products.cost),
                min_stock = COALESCE($5, products.min_stock), unit = CASE WHEN $6::text IS NULL THEN products.unit ELSE EXCLUDED.unit END,
                ncm = COALESCE($7, products.ncm), cest = COALESCE($8, products.cest),
                origin = COALESCE($9, products.origin), tax_group = COALESCE($10, products.tax_group),
                updated_at = NOW()
            RETURNING id, stock
          `, [p.code, p.name, p.price, p.cost, p.minStock, p.unit, formatNcm(p.ncm), formatCest(p.cest), p.origin, p.taxGroup]);
          const product = result.rows[0];
          if (p.stock !== undefined && Number(product.stock) !== p.stock) {
            await client.query(`
              INSERT INTO kardex (product_id, type, quantity, balance_after, description, operator_id)
              VALUES ($1, 'ADJUSTMENT', $2::numeric - $3::numeric, $2, 'Ajuste por importação CSV', $4)
            `, [product.id, p.stock, product.stock, c.get('user')!.id]);
          }
        }
      });
      return c.json({ imported: products.length });
    } catch (error) {
      console.error('Importação CSV rejeitada:', error);
      return c.json({ error: 'O lote não foi gravado. Confira os dados e tente novamente.' }, 400);
    }
  } catch (error) {
    console.error('Import error:', error);
    return c.json({ error: 'Erro ao importar produtos' }, 500);
  }
});

// Entrada por NF-e
router.post('/invoice-entry', authenticate, requireAdmin, async (c) => {
  try {
    const parsed = invoiceInputSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `NF-e inválida (${issue.path.join('.')}): ${issue.message}` }, 400);
    }

    const { accessKey, supplier, products } = parsed.data;
    try {
      const imported = await transaction(async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`invoice:${accessKey}`]);
        const prior = await client.query(
          "SELECT 1 FROM kardex WHERE reference_doc = $1 AND type = 'SUPPLY' LIMIT 1", [accessKey],
        );
        if (prior.rowCount) return false;

        const vendor = await client.query(`
          INSERT INTO suppliers (name, document, email, phone, address, created_by)
          VALUES ($1, $2, $3, $4, $5, $6)
          ON CONFLICT (document) DO UPDATE SET name = EXCLUDED.name, updated_at = NOW()
          WHERE suppliers.is_active
          RETURNING id
        `, [supplier.name, supplier.document, supplier.email || null, supplier.phone || null, supplier.address || null, c.get('user')!.id]);
        if (!vendor.rowCount) throw new Error('O fornecedor precisa estar ativo para importar a nota.');

        for (const p of products.sort((a, b) => Buffer.compare(Buffer.from(a.code), Buffer.from(b.code)))) {
          const result = await client.query(`
            INSERT INTO products (code, name, price, cost, unit, ncm)
            VALUES ($1, $2, COALESCE($3, ROUND(COALESCE($4, 0) * 1.5, 2)), COALESCE($4, 0),
                (jsonb_populate_record(NULL::products, jsonb_build_object('unit', COALESCE($5::text, 'UN')))).unit, $6)
            ON CONFLICT (code) DO UPDATE SET
                cost = COALESCE($4, products.cost), ncm = COALESCE($6, products.ncm), updated_at = NOW()
            WHERE products.is_active
            RETURNING id, stock
          `, [p.code, p.name, p.price, p.cost, p.unit?.toUpperCase(), formatNcm(p.ncm)]);
          const product = result.rows[0];
          if (!product) throw new Error(`Produto inativo: ${p.code}.`);
          await client.query(`
            INSERT INTO kardex (product_id, type, quantity, balance_after, reference_doc, description, operator_id)
            VALUES ($1, 'SUPPLY', $2, $3::numeric + $2::numeric, $4, 'Entrada por NF-e', $5)
          `, [product.id, p.quantity, product.stock, accessKey, c.get('user')!.id]);
        }
        return true;
      });
      if (!imported) return c.json({ error: 'Esta NF-e já foi importada.' }, 409);
      return c.json({ imported: products.length }, 201);
    } catch (error) {
      console.error('Falha ao registrar entrada de NF-e:', error);
      return c.json({ error: 'A entrada não foi gravada. Confira o fornecedor e os itens da nota.' }, 400);
    }
  } catch (error) {
    console.error('Invoice entry error:', error);
    return c.json({ error: 'Erro ao processar NF-e' }, 500);
  }
});

// Get all products
router.get('/', authenticate, async (c) => {
  try {
    const queryParsed = productQuerySchema.safeParse({
      search: c.req.query('search'),
      active: c.req.query('active'),
    });
    const { search, active } = queryParsed.success ? queryParsed.data : { search: undefined, active: undefined };

    let queryText = 'SELECT * FROM products WHERE 1=1';
    const params: any[] = [];
    let paramIndex = 1;

    if (active !== undefined) {
      queryText += ` AND is_active = $${paramIndex}`;
      params.push(active);
      paramIndex++;
    }

    if (search) {
      queryText += ` AND (name ILIKE $${paramIndex} OR code ILIKE $${paramIndex} OR barcode ILIKE $${paramIndex})`;
      params.push(`%${search}%`);
      paramIndex++;
    }

    queryText += ' ORDER BY name ASC';
    const products = await query(queryText, params);

    const user = c.get('user')!;
    if (user.role !== 'ADMIN') {
      return c.json(products.map(({ id, code, name, price, barcode, unit, image_url }) => ({
        id, code, name, price: parseFloat(price), barcode, unit, image_url,
      })));
    }
    return c.json(products.map(p => ({
      ...p,
      price: parseFloat(p.price),
      cost: parseFloat(p.cost),
      stock: parseFloat(p.stock),
      minStock: parseFloat(p.min_stock),
    })));
  } catch (error) {
    console.error('Get products error:', error);
    return c.json({ error: 'Erro ao buscar produtos' }, 500);
  }
});

// Get single product
router.get('/:id', authenticate, async (c) => {
  try {
    const paramsParsed = productParamsSchema.safeParse({ id: c.req.param('id') });
    if (!paramsParsed.success) {
      return c.json({ error: 'Dados inválidos', details: paramsParsed.error.issues }, 400);
    }
    const { id } = paramsParsed.data;
    const product = await queryOne('SELECT * FROM products WHERE id = $1', [id]);

    if (!product) {
      return c.json({ error: 'Produto não encontrado' }, 404);
    }

    const user = c.get('user')!;
    if (user.role !== 'ADMIN') {
      const { id, code, name, price, barcode, unit, image_url } = product;
      return c.json({ id, code, name, price: parseFloat(price), barcode, unit, image_url });
    }
    return c.json({
      ...product,
      price: parseFloat(product.price),
      cost: parseFloat(product.cost),
      stock: parseFloat(product.stock),
      minStock: parseFloat(product.min_stock),
    });
  } catch (error) {
    console.error('Get product error:', error);
    return c.json({ error: 'Erro ao buscar produto' }, 500);
  }
});

// Create product
router.post('/', authenticate, requireAdmin, async (c) => {
  try {
    const parsed = createProductSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: 'Dados inválidos', details: parsed.error.issues }, 400);
    }
    const p = parsed.data;
    const result = await queryOne(`
      INSERT INTO products (
        code, name, price, cost, stock, min_stock,
        ncm, cest, origin, tax_group, unit, barcode,
        description, image_url, created_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
      RETURNING *
    `, [
      p.code, p.name, p.price, p.cost || 0, p.stock || 0, p.minStock || 0,
      p.ncm, p.cest, p.origin || '0', p.taxGroup, p.unit || 'UN', p.barcode,
      p.description, p.imageUrl, c.get('user')!.id
    ]);

    return c.json(result, 201);
  } catch (error: any) {
    if (error.code === '23505') {
      return c.json({ error: 'Código de produto já existe' }, 400);
    }
    console.error('Create product error:', error);
    return c.json({ error: 'Erro ao criar produto' }, 500);
  }
});

// Update product
router.put('/:id', authenticate, requireAdmin, async (c) => {
  try {
    const paramsParsed = productParamsSchema.safeParse({ id: c.req.param('id') });
    if (!paramsParsed.success) {
      return c.json({ error: 'Dados inválidos', details: paramsParsed.error.issues }, 400);
    }
    const { id } = paramsParsed.data;

    const parsed = updateProductSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: 'Dados inválidos', details: parsed.error.issues }, 400);
    }
    const p = parsed.data;

    const result = await queryOne(`
      UPDATE products SET
        name = COALESCE($1, name),
        price = COALESCE($2, price),
        cost = COALESCE($3, cost),
        stock = COALESCE($4, stock),
        min_stock = COALESCE($5, min_stock),
        ncm = COALESCE($6, ncm),
        cest = COALESCE($7, cest),
        origin = COALESCE($8, origin),
        tax_group = COALESCE($9, tax_group),
        unit = COALESCE($10, unit),
        barcode = COALESCE($11, barcode),
        description = COALESCE($12, description),
        image_url = COALESCE($13, image_url),
        is_active = COALESCE($14, is_active),
        updated_at = NOW(),
        updated_by = $15
      WHERE id = $16
      RETURNING *
    `, [
      p.name, p.price, p.cost, p.stock, p.minStock,
      p.ncm, p.cest, p.origin, p.taxGroup, p.unit, p.barcode,
      p.description, p.imageUrl, p.isActive, c.get('user')!.id, id
    ]);

    if (!result) {
      return c.json({ error: 'Produto não encontrado' }, 404);
    }

    return c.json(result);
  } catch (error) {
    console.error('Update product error:', error);
    return c.json({ error: 'Erro ao atualizar produto' }, 500);
  }
});

// Delete product (soft delete)
router.delete('/:id', authenticate, requireAdmin, async (c) => {
  try {
    const paramsParsed = productParamsSchema.safeParse({ id: c.req.param('id') });
    if (!paramsParsed.success) {
      return c.json({ error: 'Dados inválidos', details: paramsParsed.error.issues }, 400);
    }
    const { id } = paramsParsed.data;
    const result = await queryOne('UPDATE products SET is_active = false, updated_at = NOW() WHERE id = $1 RETURNING id', [id]);

    if (!result) {
      return c.json({ error: 'Produto não encontrado' }, 404);
    }

    return c.json({ message: 'Produto desativado com sucesso' });
  } catch (error) {
    console.error('Delete product error:', error);
    return c.json({ error: 'Erro ao desativar produto' }, 500);
  }
});

// Update product stock
router.post('/:id/stock', authenticate, requireAdmin, async (c) => {
  try {
    const paramsParsed = productParamsSchema.safeParse({ id: c.req.param('id') });
    if (!paramsParsed.success) {
      return c.json({ error: 'Dados inválidos', details: paramsParsed.error.issues }, 400);
    }
    const { id } = paramsParsed.data;

    const parsed = stockUpdateSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: 'Dados inválidos', details: parsed.error.issues }, 400);
    }
    const { quantity, type, documentRef, notes } = parsed.data;
    const operatorId = c.get('user')!.id;

    // Leitura + kardex na mesma transação com lock da linha
    const newStock = await transaction(async (client) => {
      const product = await client.query(
        'SELECT id, stock FROM products WHERE id = $1 FOR UPDATE',
        [id]
      );
      if (product.rows.length === 0) {
        const err = Object.assign(new Error('Produto não encontrado'), { statusCode: 404 });
        throw err;
      }

      const stock = parseFloat(product.rows[0].stock);
      const target = stock + quantity;
      if (target < 0) {
        const err = Object.assign(new Error('Estoque insuficiente'), { statusCode: 400 });
        throw err;
      }

      await client.query(`
        INSERT INTO kardex (
          product_id, type, quantity, balance_after,
          reference_doc, description, operator_id
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      `, [id, type, quantity, target, documentRef || null, notes || `Ajuste de estoque: ${type}`, operatorId]);

      return target;
    });

    return c.json({ message: 'Estoque atualizado com sucesso', newStock });
  } catch (error: any) {
    console.error('Update stock error:', error);
    const statusCode = error.statusCode || 500;
    return c.json({
      error: statusCode !== 500 ? error.message : 'Erro ao atualizar estoque'
    }, statusCode);
  }
});

export { router as productRoutes };