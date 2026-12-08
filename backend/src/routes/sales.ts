import { createHash } from 'node:crypto';
import express, { Request, Response } from 'express';
import { QueryResult } from 'pg';
import { query, queryOne, transaction } from '../config/database.js';
import { authenticate, requireAdmin } from '../middleware/index.js';
import { body, param, query as queryParam } from 'express-validator';
import { handleValidationErrors } from '../middleware/index.js';
import { priceSale, SalePricingError, StockedProduct } from '../services/salePricing.js';

const router = express.Router();

// Register new sale
router.post('/', [
    authenticate,
    body('requestId').optional().isUUID(),
    body('registerId').optional().isUUID(),
    body('items').isArray({ min: 1 }),
    body('items.*.productId').isUUID(),
    body('items.*.quantity').isFloat({ min: 0.001 }),
    body('items.*.price').optional().isFloat({ min: 0 }),
    body('items.*.discount').optional().isFloat({ min: 0 }),
    // Relatório item 20: desconto global do carrinho em R$ ou %.
    body('discount').optional().isObject(),
    body('discount.type').optional().isIn(['AMOUNT', 'PERCENT']),
    body('discount.value').optional().isFloat({ min: 0 }),
    body('customerId').optional().isUUID(),
    body('paymentMethod').isIn(['CASH', 'PIX', 'CARD', 'CREDIT', 'DEBIT']),
    body('payments').optional().isArray(),
    body('payments.*.method').isIn(['CASH', 'PIX', 'CARD', 'CREDIT', 'DEBIT']),
    body('payments.*.amount').isFloat({ min: 0.01 }),
    body('notes').optional().isString().isLength({ max: 500 })
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { items, customerId, paymentMethod, payments, notes, discount, requestId, registerId: expectedRegister } = req.body;
        const requestHash = requestId && createHash('sha256').update(JSON.stringify({ items, customerId, paymentMethod, payments, notes, discount, expectedRegister })).digest('hex');
        const operatorId = req.user!.id;

        const result = await transaction(async (client) => {
            if (requestId) {
                await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${operatorId}:${requestId}`]);
                const prior = await client.query(
                    'SELECT request_hash, response_snapshot FROM sales WHERE operator_id = $1 AND request_id = $2',
                    [operatorId, requestId],
                );
                if (prior.rows.length > 0) {
                    const saved = prior.rows[0];
                    if (saved.request_hash !== requestHash || !saved.response_snapshot) {
                        throw new SalePricingError('Identificador já utilizado em outra venda.', 409);
                    }
                    return saved.response_snapshot;
                }
            }
            // Toda venda pertence a um caixa aberto: register_id é a chave de
            // fechamento/relatórios (relatório item 1). Sem caixa, 400 — o
            // INSERT em cash_transactions também exige register_id NOT NULL.
            const openRegister = await client.query(`
                SELECT id FROM cash_registers
                WHERE operator_id = $1 AND status = 'OPEN'
                ORDER BY opened_at DESC LIMIT 1 FOR UPDATE
            `, [operatorId]);
            if (openRegister.rows.length === 0) {
                throw Object.assign(
                    new Error('Nenhum caixa aberto para registrar a venda'),
                    { statusCode: 400 }
                );
            }
            const registerId: string = openRegister.rows[0].id;

            if (expectedRegister && expectedRegister !== registerId) {
                throw new SalePricingError('O caixa original da venda não está aberto.', 409);
            }
            const productIds = items.map((item: { productId: string }) => item.productId);
            if (new Set(productIds).size !== productIds.length) {
                throw new SalePricingError('Agrupe a quantidade de cada produto em um único item.', 400);
            }
            const products = await client.query<{ id: string; name: string; stock: string; price: string }>(
                'SELECT id, name, stock, price FROM products WHERE id = ANY($1::uuid[]) AND is_active = true ORDER BY id FOR UPDATE',
                [productIds],
            );
            const byId = new Map<string, StockedProduct>(products.rows.map(p => [
                p.id, { id: p.id, name: p.name, stock: Number(p.stock), price: Number(p.price) },
            ]));
            const productRows = productIds.map((id: string) => byId.get(id));

            const { pricedItems, subtotal, totalDiscount, total } =
                priceSale(items, productRows, discount);

            const paymentList: Array<{ method: string; amount: number }> = payments?.length
                ? payments.map((p: { method: string; amount: number }) => ({ method: p.method, amount: Number(p.amount) }))
                : [{ method: paymentMethod, amount: total }];
            const paid = paymentList.reduce((sum, p) => sum + Math.round(p.amount * 100), 0);
            if (paid !== Math.round(total * 100)) {
                throw new SalePricingError('A soma dos pagamentos difere do total da venda.', 400);
            }

            // Create sale
            const saleResult = await client.query(`
                INSERT INTO sales (
                    total, subtotal, discount, payment_method,
                    customer_id, operator_id, register_id, notes
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                RETURNING id
            `, [total, subtotal, totalDiscount, paymentMethod, customerId || null, operatorId, registerId, notes || null]);

            const saleId = saleResult.rows[0].id;

            // Add sale items and update stock
            for (const { item, unitPrice, itemTotal, itemDiscount } of pricedItems) {
                // Insert sale item
                await client.query(`
                    INSERT INTO sale_items (
                        sale_id, product_id, quantity, unit_price, discount, total
                    ) VALUES ($1, $2, $3, $4, $5, $6)
                `, [saleId, item.productId, item.quantity, unitPrice, itemDiscount, itemTotal]);

                // O trigger kardex_stock_update (AFTER INSERT ON kardex) é o único
                // que baixa products.stock no movimento de venda; decrementar aqui
                // também tirava duas unidades por item vendido.
                await client.query(`
                    INSERT INTO kardex (
                        product_id, type, quantity, balance_after,
                        sale_id, description, operator_id
                    ) SELECT
                        $1, 'SALE', $2, stock - $2, $3,
                        CONCAT('Venda: ', s.id::text),
                        $4
                    FROM products p
                    CROSS JOIN (SELECT $3::uuid as id) s
                    WHERE p.id = $1
                `, [item.productId, item.quantity, saleId, operatorId]);
            }

            // Add cash transactions for each payment method
            for (const pay of paymentList) {
                await client.query('INSERT INTO sale_payments (sale_id, method, amount) VALUES ($1, $2, $3)', [saleId, pay.method, pay.amount]);
                if (pay.method === 'CASH') {
                    await client.query(`
                        INSERT INTO cash_transactions (
                            register_id, type, amount, description, operator_id, reference_id
                        ) VALUES ($1, 'SALE', $2, CONCAT('Venda: ', $3::uuid::text), $4, $3::uuid)
                    `, [registerId, pay.amount, saleId, operatorId]);
                }
            }

            // Get complete sale data
            const saleData = await client.query(`
                SELECT s.*, c.name as customer_name, u.name as operator_name
                FROM sales s
                LEFT JOIN customers c ON s.customer_id = c.id
                LEFT JOIN users u ON s.operator_id = u.id
                WHERE s.id = $1
            `, [saleId]) as unknown as QueryResult<any>;

            const saleItems = await client.query(`
                SELECT si.*, p.name as product_name, p.code as product_code
                FROM sale_items si
                JOIN products p ON si.product_id = p.id
                WHERE si.sale_id = $1
                ORDER BY si.created_at
            `, [saleId]) as unknown as QueryResult<any>;

            const snapshot = {
                sale: {
                    ...saleData.rows[0],
                    total: parseFloat(saleData.rows[0].total),
                    subtotal: parseFloat(saleData.rows[0].subtotal),
                    discount: parseFloat(saleData.rows[0].discount)
                },
                items: saleItems.rows.map(item => ({
                    ...item,
                    quantity: parseFloat(item.quantity),
                    unit_price: parseFloat(item.unit_price),
                    discount: parseFloat(item.discount),
                    total: parseFloat(item.total)
                })),
                payments: paymentList
            };
            if (requestId) {
                await client.query(
                    'UPDATE sales SET request_id = $2, request_hash = $3, response_snapshot = $4 WHERE id = $1',
                    [saleId, requestId, requestHash, JSON.stringify(snapshot)],
                );
            }
            return snapshot;
        });

        // Responder somente após o COMMIT: json dentro da transação promete
        // sucesso ao operador antes de o banco gravar (e some se o commit falhar).
        res.status(201).json({
            ...result,
            message: 'Venda registrada com sucesso'
        });

    } catch (error: any) {
        console.error('Sale creation error:', error);
        res.status(error.statusCode || 500).json({
            error: error.statusCode ? error.message : 'Erro ao registrar venda'
        });
    }
});

// Get sales list with filtering and pagination
router.get('/', [
    authenticate,
    requireAdmin,
    queryParam('page').optional().isInt({ min: 1 }).toInt(),
    queryParam('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
    queryParam('startDate').optional().isISO8601(),
    queryParam('endDate').optional().isISO8601(),
    queryParam('customerId').optional().isUUID(),
    queryParam('paymentMethod').optional().isIn(['CASH', 'PIX', 'CARD', 'CREDIT', 'DEBIT'])
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const page = Number(req.query.page) || 1;
        const limit = Number(req.query.limit) || 50;
        const offset = (page - 1) * limit;
        const { startDate, endDate, customerId, paymentMethod } = req.query;

        let queryText = `
            SELECT s.id, s.total, s.subtotal, s.discount, s.payment_method,
                   s.date, s.is_cancelled, s.cancellation_reason,
                   c.name as customer_name, u.name as operator_name,
                   COUNT(si.id) as item_count
            FROM sales s
            LEFT JOIN customers c ON s.customer_id = c.id
            LEFT JOIN users u ON s.operator_id = u.id
            LEFT JOIN sale_items si ON s.id = si.sale_id
            WHERE 1=1
        `;

        const params = [];
        let paramIndex = 1;

        // Date filters
        if (startDate) {
            queryText += ` AND s.date >= $${paramIndex}`;
            params.push(new Date(startDate as string));
            paramIndex++;
        }

        if (endDate) {
            queryText += ` AND s.date <= $${paramIndex}`;
            params.push(new Date(endDate as string));
            paramIndex++;
        }

        // Customer filter
        if (customerId) {
            queryText += ` AND s.customer_id = $${paramIndex}`;
            params.push(customerId);
            paramIndex++;
        }

        // Payment method filter
        if (paymentMethod) {
            queryText += ` AND s.payment_method = $${paramIndex}`;
            params.push(paymentMethod);
            paramIndex++;
        }

        queryText += ` GROUP BY s.id, c.name, u.name ORDER BY s.date DESC LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
        params.push(limit, offset);

        const sales = await query(queryText, params);

        // Get total count
        let countQuery = `
            SELECT COUNT(DISTINCT s.id) as total FROM sales s WHERE 1=1
        `;
        const countParams = [];
        let countParamIndex = 1;

        if (startDate) {
            countQuery += ` AND s.date >= $${countParamIndex}`;
            countParams.push(new Date(startDate as string));
            countParamIndex++;
        }

        if (endDate) {
            countQuery += ` AND s.date <= $${countParamIndex}`;
            countParams.push(new Date(endDate as string));
            countParamIndex++;
        }

        if (customerId) {
            countQuery += ` AND s.customer_id = $${countParamIndex}`;
            countParams.push(customerId);
            countParamIndex++;
        }

        if (paymentMethod) {
            countQuery += ` AND s.payment_method = $${countParamIndex}`;
            countParams.push(paymentMethod);
            countParamIndex++;
        }

        const totalResult = await queryOne(countQuery, countParams);
        const total = parseInt(totalResult?.total ?? '0');
        const totalPages = Math.ceil(total / limit);

        res.json({
            sales: sales.map(sale => ({
                ...sale,
                total: parseFloat(sale.total),
                subtotal: parseFloat(sale.subtotal),
                discount: parseFloat(sale.discount),
                item_count: parseInt(sale.item_count)
            })),
            pagination: {
                page,
                limit,
                total,
                totalPages,
                hasNext: page < totalPages,
                hasPrev: page > 1
            },
            filters: { startDate, endDate, customerId, paymentMethod }
        });

    } catch (error) {
        console.error('Sales list error:', error);
        res.status(500).json({ error: 'Erro ao buscar vendas' });
    }
});

// Get single sale
router.get('/:id', [
    authenticate,
    requireAdmin,
    param('id').isUUID()
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { id } = req.params;

        // Get sale header
        const sale = await queryOne(`
            SELECT s.*, c.name as customer_name, c.email as customer_email,
                   u.name as operator_name, cr.id as register_id
            FROM sales s
            LEFT JOIN customers c ON s.customer_id = c.id
            LEFT JOIN users u ON s.operator_id = u.id
            LEFT JOIN cash_registers cr ON s.register_id = cr.id
            WHERE s.id = $1
        `, [id]);

        if (!sale) {
            return res.status(404).json({ error: 'Venda não encontrada' });
        }

        // Get sale items
        const items = await query(`
            SELECT si.*, p.name as product_name, p.code as product_code, p.unit
            FROM sale_items si
            JOIN products p ON si.product_id = p.id
            WHERE si.sale_id = $1
            ORDER BY si.created_at
        `, [id]);

        // Get related cash transactions
        const transactions = await query(`
            SELECT ct.type, ct.amount, ct.description, ct.date
            FROM cash_transactions ct
            WHERE ct.reference_id = $1
        `, [id]);

        res.json({
            sale: {
                ...sale,
                total: parseFloat(sale.total),
                subtotal: parseFloat(sale.subtotal),
                discount: parseFloat(sale.discount)
            },
            items: items.map(item => ({
                ...item,
                quantity: parseFloat(item.quantity),
                unit_price: parseFloat(item.unit_price),
                discount: parseFloat(item.discount),
                total: parseFloat(item.total)
            })),
            transactions: transactions.map(t => ({
                ...t,
                amount: parseFloat(t.amount)
            }))
        });

    } catch (error) {
        console.error('Sale get error:', error);
        res.status(500).json({ error: 'Erro ao buscar venda' });
    }
});

// Cancel sale
router.post('/:id/cancel', [
    authenticate,
    requireAdmin,
    param('id').isUUID(),
    body('reason').isString().isLength({ min: 5, max: 200 }).trim()
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const { reason } = req.body;
        const operatorId = req.user!.id;

        await transaction(async (client) => {
            // Check if sale exists and is not already cancelled
            const sale = await client.query(`
                SELECT id, is_cancelled, register_id, fiscal_status FROM sales WHERE id = $1 FOR UPDATE
            `, [id]);

            if (sale.rows.length === 0) {
                throw new SalePricingError('Venda não encontrada.', 404);
            }

            if (sale.rows[0].is_cancelled) {
                throw new SalePricingError('Venda já está cancelada.', 409);
            }

            if (['AUTHORIZED', 'OFFLINE'].includes(sale.rows[0].fiscal_status)) {
                throw new SalePricingError('Cancele o documento fiscal antes de estornar esta venda.', 409);
            }
            const register = await client.query(
                "SELECT id FROM cash_registers WHERE id = $1 AND status = 'OPEN' FOR UPDATE",
                [sale.rows[0].register_id],
            );
            if (!register.rowCount) {
                throw new SalePricingError('O caixa da venda já foi fechado.', 409);
            }

            // Cancel the sale
            await client.query(`
                UPDATE sales SET is_cancelled = true, cancellation_reason = $2
                WHERE id = $1
            `, [id, reason]);

            // Reverse stock movements: o kardex é a fonte única (o trigger
            // kardex_stock_update aplica balance_after em products); um
            // UPDATE products paralelo debitava/somava duas vezes.
            const items = await client.query(`
                SELECT product_id, quantity FROM sale_items WHERE sale_id = $1 ORDER BY product_id
            `, [id]);

            for (const item of items.rows) {
                await client.query('SELECT id FROM products WHERE id = $1 FOR UPDATE', [item.product_id]);
                await client.query(`
                    INSERT INTO kardex (
                        product_id, type, quantity, balance_after,
                        description, operator_id
                    ) SELECT
                        $1, 'ADJUSTMENT', $2, stock + $2,
                        $3, $4
                    FROM products WHERE id = $1
                `, [item.product_id, parseFloat(item.quantity), `Cancelamento venda: ${id}`, operatorId]);
            }

            // Reverse cash transactions (o trigger DELETE devolve o saldo do caixa)
            await client.query(`
                DELETE FROM cash_transactions WHERE reference_id = $1
            `, [id]);
        });

        // Responder somente após o COMMIT (ver POST /).
        res.json({ message: 'Venda cancelada com sucesso' });

    } catch (error) {
        console.error('Sale cancel error:', error);
        res.status(error instanceof SalePricingError ? error.statusCode : 500).json({ error: (error as Error).message || 'Erro ao cancelar venda' });
    }
});

// Get sales analytics/summary
router.get('/analytics/summary', authenticate, requireAdmin, async (req: Request, res: Response) => {
    try {
        const { startDate, endDate } = req.query;

        // Build date filter
        let dateFilter = '';
        const dateParams = [];
        let paramIndex = 1;

        if (startDate) {
            dateFilter += ` AND date >= $${paramIndex}`;
            dateParams.push(new Date(startDate as string));
            paramIndex++;
        }

        if (endDate) {
            dateFilter += ` AND date <= $${paramIndex}`;
            dateParams.push(new Date(endDate as string));
            paramIndex++;
        }

        // Get summary statistics
        const summaryQuery = `
            SELECT
                COUNT(*) as total_sales,
                SUM(total) as total_revenue,
                AVG(total) as average_sale,
                MIN(total) as min_sale,
                MAX(total) as max_sale,
                COUNT(CASE WHEN payment_method = 'CASH' THEN 1 END) as cash_sales,
                COUNT(CASE WHEN payment_method = 'PIX' THEN 1 END) as pix_sales,
                COUNT(CASE WHEN payment_method = 'CARD' THEN 1 END) as card_sales
            FROM sales
            WHERE is_cancelled = false ${dateFilter}
        `;

        const summary = await queryOne(summaryQuery, dateParams);

        // Get top selling products
        const topProducts = await query(`
            SELECT p.name, p.code, SUM(si.quantity) as total_quantity,
                   SUM(si.total) as total_revenue
            FROM sale_items si
            JOIN sales s ON si.sale_id = s.id
            JOIN products p ON si.product_id = p.id
            WHERE s.is_cancelled = false ${dateFilter}
            GROUP BY p.id, p.name, p.code
            ORDER BY total_quantity DESC
            LIMIT 10
        `, dateParams);

        res.json({
            summary: {
                totalSales: parseInt(summary.total_sales) || 0,
                totalRevenue: parseFloat(summary.total_revenue) || 0,
                averageSale: parseFloat(summary.average_sale) || 0,
                minSale: parseFloat(summary.min_sale) || 0,
                maxSale: parseFloat(summary.max_sale) || 0,
                paymentMethods: {
                    cash: parseInt(summary.cash_sales) || 0,
                    pix: parseInt(summary.pix_sales) || 0,
                    card: parseInt(summary.card_sales) || 0
                }
            },
            topProducts: topProducts.map(p => ({
                ...p,
                total_quantity: parseFloat(p.total_quantity),
                total_revenue: parseFloat(p.total_revenue)
            })),
            filters: { startDate, endDate }
        });

    } catch (error) {
        console.error('Sales analytics error:', error);
        res.status(500).json({ error: 'Erro ao buscar análises de vendas' });
    }
});

// Get today's sales summary
router.get('/daily/summary', authenticate, requireAdmin, async (req: Request, res: Response) => {
    try {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const tomorrow = new Date(today);
        tomorrow.setDate(tomorrow.getDate() + 1);

        const summary = await queryOne(`
            SELECT
                COUNT(*) as total_sales,
                SUM(total) as total_revenue,
                SUM(CASE WHEN payment_method = 'CASH' THEN total ELSE 0 END) as cash_revenue,
                SUM(CASE WHEN payment_method = 'PIX' THEN total ELSE 0 END) as pix_revenue,
                SUM(CASE WHEN payment_method = 'CARD' THEN total ELSE 0 END) as card_revenue
            FROM sales
            WHERE is_cancelled = false
            AND date >= $1 AND date < $2
        `, [today, tomorrow]);

        const recentSales = await query(`
            SELECT id, total, payment_method, date,
                   (SELECT COUNT(*) FROM sale_items WHERE sale_id = s.id) as item_count
            FROM sales s
            WHERE is_cancelled = false
            AND date >= $1 AND date < $2
            ORDER BY date DESC
            LIMIT 20
        `, [today, tomorrow]);

        res.json({
            summary: {
                totalSales: parseInt(summary.total_sales) || 0,
                totalRevenue: parseFloat(summary.total_revenue) || 0,
                cashRevenue: parseFloat(summary.cash_revenue) || 0,
                pixRevenue: parseFloat(summary.pix_revenue) || 0,
                cardRevenue: parseFloat(summary.card_revenue) || 0
            },
            recentSales: recentSales.map(sale => ({
                ...sale,
                total: parseFloat(sale.total),
                item_count: parseInt(sale.item_count)
            })),
            date: today.toISOString().split('T')[0]
        });

    } catch (error) {
        console.error('Daily summary error:', error);
        res.status(500).json({ error: 'Erro ao buscar resumo do dia' });
    }
});

export { router as saleRoutes };
