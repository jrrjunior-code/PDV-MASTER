import express, { Request, Response } from 'express';
import { query, queryOne } from '../config/database.js';
import { authenticate, requireAdmin } from '../middleware/index.js';

const router = express.Router();

router.get('/', authenticate, requireAdmin, async (req: Request, res: Response) => {
    try {
        const [salesSummary, productsSummary] = await Promise.all([
            queryOne(`
                SELECT COUNT(*)::int AS total_sales,
                       COALESCE(SUM(total), 0)::numeric AS total_value
                FROM sales
                WHERE is_cancelled = false
            `),
            queryOne(`
                SELECT COUNT(*)::int AS total_products,
                       COALESCE(SUM(stock), 0)::numeric AS total_stock,
                       COALESCE(SUM(price * stock), 0)::numeric AS stock_value
                FROM products
                WHERE is_active = true
            `)
        ]);

        res.json({
            reports: [
                'sales-report',
                'inventory-report',
                'finance-report',
                'customer-report'
            ],
            summary: {
                totalSales: Number(salesSummary?.total_sales ?? 0),
                totalSalesValue: Number(salesSummary?.total_value ?? 0),
                totalProducts: Number(productsSummary?.total_products ?? 0),
                totalStock: Number(productsSummary?.total_stock ?? 0),
                stockValue: Number(productsSummary?.stock_value ?? 0)
            }
        });
    } catch (error) {
        console.error('Reports summary error:', error);
        res.status(500).json({ error: 'Erro ao carregar relatórios' });
    }
});

router.get('/sales', authenticate, requireAdmin, async (req: Request, res: Response) => {
    try {
        const { startDate, endDate } = req.query;

        let queryText = `
            SELECT s.id, s.total, s.subtotal, s.discount, s.payment_method, s.date,
                   c.name AS customer_name, u.name AS operator_name,
                   (SELECT COUNT(*) FROM sale_items WHERE sale_id = s.id) AS item_count
            FROM sales s
            LEFT JOIN customers c ON c.id = s.customer_id
            LEFT JOIN users u ON u.id = s.operator_id
            WHERE s.is_cancelled = false
        `;

        const params = [] as any[];
        let paramIndex = 1;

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

        queryText += ` ORDER BY s.date DESC`;

        const sales = await query(queryText, params);
        res.json({
            report: 'sales',
            data: sales.map((sale) => ({
                ...sale,
                total: Number(sale.total),
                subtotal: Number(sale.subtotal),
                discount: Number(sale.discount),
                item_count: Number(sale.item_count ?? 0)
            }))
        });
    } catch (error) {
        console.error('Sales report error:', error);
        res.status(500).json({ error: 'Erro ao gerar relatório de vendas' });
    }
});

router.get('/kardex', authenticate, requireAdmin, async (req: Request, res: Response) => {
    try {
        const productId = req.query.productId as string | undefined;

        let queryText = `
            SELECT k.id, k.product_id,
                   COALESCE(p.code, 'DELETADO') AS product_code,
                   COALESCE(p.name, 'Produto Desconhecido') AS product_name,
                   k.type, k.quantity, k.balance_after, k.description, k.date,
                   u.name AS operator_name
            FROM kardex k
            LEFT JOIN products p ON p.id = k.product_id
            LEFT JOIN users u ON u.id = k.operator_id
            WHERE 1 = 1
        `;

        const params = [] as any[];
        let paramIndex = 1;

        if (productId) {
            queryText += ` AND k.product_id = $${paramIndex}`;
            params.push(productId);
            paramIndex++;
        }

        queryText += ` ORDER BY k.date DESC LIMIT 200`;

        const entries = await query(queryText, params);
        res.json(entries.map((entry) => ({
            ...entry,
            quantity: Number(entry.quantity),
            balance_after: Number(entry.balance_after),
            type: entry.type === 'SALE' ? 'VENDA' : entry.type
        })));
    } catch (error) {
        console.error('Kardex report error:', error);
        res.status(500).json({ error: 'Erro ao carregar movimentações de estoque' });
    }
});

export const reportRoutes = router;
