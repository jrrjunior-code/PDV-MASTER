import { z } from 'zod';
import express, { Request, Response } from 'express';
import { query, queryOne, transaction } from '../config/database.js';
import { authenticate, requireAdmin } from '../middleware/index.js';
import { body, param, query as queryParam } from 'express-validator';
import { handleValidationErrors } from '../middleware/index.js';

const router = express.Router();

const importedProduct = z.strictObject({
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

const formatNcm = (value?: string) => value?.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1.$2.$3') || null;
const formatCest = (value?: string) => value?.replace(/^(\d{2})(\d{3})(\d{2})$/, '$1.$2.$3') || null;

router.post('/import', authenticate, requireAdmin, async (req, res) => {
    const input = z.strictObject({ products: z.array(importedProduct).min(1).max(1000) }).safeParse(req.body);
    if (!input.success) {
        const issue = input.error.issues[0];
        return res.status(400).json({ error: `Dados de importação inválidos (${issue.path.join('.')}): ${issue.message}` });
    }
    const products = input.data.products.sort((a, b) => Buffer.compare(Buffer.from(a.code), Buffer.from(b.code)));
    if (new Set(products.map(product => product.code)).size !== products.length) {
        return res.status(400).json({ error: 'O arquivo contém códigos de produto duplicados.' });
    }

    try {
        await transaction(async client => {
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
                    `, [product.id, p.stock, product.stock, req.user!.id]);
                }
            }
        });
        res.json({ imported: products.length });
    } catch (error) {
        console.error('Importação CSV rejeitada:', error);
        res.status(400).json({ error: 'O lote não foi gravado. Confira os dados e tente novamente.' });
    }
});

const invoiceInput = z.object({
    accessKey: z.string().regex(/^\d{44}$/),
    supplier: z.object({
        name: z.string().trim().min(1).max(200),
        document: z.string().transform(value => value.replace(/\D/g, '')).pipe(z.string().regex(/^\d{14}$/)),
        email: z.string().max(255).optional(),
        phone: z.string().max(30).optional(),
        address: z.string().max(2000).optional(),
    }),
    products: z.array(importedProduct.extend({
        quantity: z.number().positive().max(9999999.999),
    }).strip()).min(1).max(1000),
});

router.post('/invoice-entry', authenticate, requireAdmin, async (req, res) => {
    const input = invoiceInput.safeParse(req.body);
    if (!input.success) {
        const issue = input.error.issues[0];
        return res.status(400).json({ error: `NF-e inválida (${issue.path.join('.')}): ${issue.message}` });
    }

    const { accessKey, supplier, products } = input.data;
    try {
        const imported = await transaction(async client => {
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
            `, [supplier.name, supplier.document, supplier.email || null, supplier.phone || null, supplier.address || null, req.user!.id]);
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
                `, [product.id, p.quantity, product.stock, accessKey, req.user!.id]);
            }
            return true;
        });
        if (!imported) return res.status(409).json({ error: 'Esta NF-e já foi importada.' });
        res.status(201).json({ imported: products.length });
    } catch (error) {
        console.error('Falha ao registrar entrada de NF-e:', error);
        res.status(400).json({ error: 'A entrada não foi gravada. Confira o fornecedor e os itens da nota.' });
    }
});

// Get all products
router.get('/', [
    authenticate,
    queryParam('search').optional().isString(),
    queryParam('active').optional().isBoolean()
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { search, active } = req.query;
        let queryText = 'SELECT * FROM products WHERE 1=1';
        const params: any[] = [];
        let paramIndex = 1;

        if (active !== undefined) {
            queryText += ` AND is_active = $${paramIndex}`;
            params.push(active === 'true');
            paramIndex++;
        }

        if (search) {
            queryText += ` AND (name ILIKE $${paramIndex} OR code ILIKE $${paramIndex} OR barcode ILIKE $${paramIndex})`;
            params.push(`%${search}%`);
            paramIndex++;
        }

        queryText += ' ORDER BY name ASC';
        const products = await query(queryText, params);
        
        if (req.user?.role !== 'ADMIN') {
            return res.json(products.map(({ id, code, name, price, barcode, unit, image_url }) => ({
                id, code, name, price: parseFloat(price), barcode, unit, image_url,
            })));
        }
        res.json(products.map(p => ({
            ...p,
            price: parseFloat(p.price),
            cost: parseFloat(p.cost),
            stock: parseFloat(p.stock),
            minStock: parseFloat(p.min_stock)
        })));
    } catch (error) {
        console.error('Get products error:', error);
        res.status(500).json({ error: 'Erro ao buscar produtos' });
    }
});

// Get single product
router.get('/:id', [
    authenticate,
    param('id').isUUID()
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const product = await queryOne('SELECT * FROM products WHERE id = $1', [id]);
        
        if (!product) {
            return res.status(404).json({ error: 'Produto não encontrado' });
        }

        if (req.user?.role !== 'ADMIN') {
            const { id, code, name, price, barcode, unit, image_url } = product;
            return res.json({ id, code, name, price: parseFloat(price), barcode, unit, image_url });
        }
        res.json({
            ...product,
            price: parseFloat(product.price),
            cost: parseFloat(product.cost),
            stock: parseFloat(product.stock),
            minStock: parseFloat(product.min_stock)
        });
    } catch (error) {
        console.error('Get product error:', error);
        res.status(500).json({ error: 'Erro ao buscar produto' });
    }
});

// Create product
router.post('/', [
    authenticate,
    requireAdmin,
    body('code').isString().notEmpty(),
    body('name').isString().notEmpty(),
    body('price').isFloat({ min: 0 }),
    body('cost').optional().isFloat({ min: 0 }),
    body('stock').optional().isFloat({ min: 0 }),
    body('minStock').optional().isFloat({ min: 0 }),
    body('unit').optional().isIn(['UN', 'KG', 'L', 'M'])
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const p = req.body;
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
            p.description, p.imageUrl, req.user!.id
        ]);

        res.status(201).json(result);
    } catch (error: any) {
        if (error.code === '23505') {
            return res.status(400).json({ error: 'Código de produto já existe' });
        }
        console.error('Create product error:', error);
        res.status(500).json({ error: 'Erro ao criar produto' });
    }
});

// Update product
router.put('/:id', [
    authenticate,
    requireAdmin,
    param('id').isUUID(),
    body('name').optional().isString().notEmpty(),
    body('price').optional().isFloat({ min: 0 })
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const p = req.body;
        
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
            p.description, p.imageUrl, p.isActive, req.user!.id, id
        ]);

        if (!result) {
            return res.status(404).json({ error: 'Produto não encontrado' });
        }

        res.json(result);
    } catch (error) {
        console.error('Update product error:', error);
        res.status(500).json({ error: 'Erro ao atualizar produto' });
    }
});

// Delete product (soft delete)
router.delete('/:id', [
    authenticate,
    requireAdmin,
    param('id').isUUID()
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const result = await queryOne('UPDATE products SET is_active = false, updated_at = NOW() WHERE id = $1 RETURNING id', [id]);
        
        if (!result) {
            return res.status(404).json({ error: 'Produto não encontrado' });
        }

        res.json({ message: 'Produto desativado com sucesso' });
    } catch (error) {
        console.error('Delete product error:', error);
        res.status(500).json({ error: 'Erro ao desativar produto' });
    }
});

// Update product stock
router.post('/:id/stock', [
    authenticate,
    requireAdmin,
    param('id').isUUID(),
    body('quantity').isFloat(),
    body('type').isIn(['SALE', 'ADJUSTMENT', 'SUPPLY', 'BLEED', 'OPENING', 'CLOSING']),
    body('documentRef').optional().isString(),
    body('notes').optional().isString()
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const { quantity, type, documentRef, notes } = req.body;
        const operatorId = req.user!.id;

        // Leitura + kardex na mesma transação com lock da linha: o kardex é a
        // fonte única de estoque (o trigger aplica balance_after em
        // products.stock). Um UPDATE products paralelo somava o movimento duas
        // vezes quando o tipo era SUPPLY (relatório itens 3 e 6).
        const newStock = await transaction(async (client) => {
            const product = await client.query(
                'SELECT id, stock FROM products WHERE id = $1 FOR UPDATE',
                [id]
            );
            if (product.rows.length === 0) {
                throw Object.assign(new Error('Produto não encontrado'), { statusCode: 404 });
            }

            const stock = parseFloat(product.rows[0].stock);
            const target = stock + parseFloat(quantity);
            if (target < 0) {
                throw Object.assign(new Error('Estoque insuficiente'), { statusCode: 400 });
            }

            await client.query(`
                INSERT INTO kardex (
                    product_id, type, quantity, balance_after,
                    reference_doc, description, operator_id
                ) VALUES ($1, $2, $3, $4, $5, $6, $7)
            `, [id, type, quantity, target, documentRef || null, notes || `Ajuste de estoque: ${type}`, operatorId]);

            return target;
        });

        res.json({ message: 'Estoque atualizado com sucesso', newStock });
    } catch (error: any) {
        console.error('Update stock error:', error);
        res.status(error.statusCode || 500).json({
            error: error.statusCode ? error.message : 'Erro ao atualizar estoque'
        });
    }
});

export { router as productRoutes };
