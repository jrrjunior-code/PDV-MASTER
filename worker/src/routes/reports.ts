/**
 * Rotas de relatórios (porta de backend/src/routes/reports.ts para Hono).
 *
 * O backend não usa express-validator aqui — só authenticate/requireAdmin.
 * Query params opcionais (startDate/endDate/productId) passam por um zod
 * permissivo (z.string().optional()); o teste de verdade por trás do filtro
 * (`if (startDate)`) mantém o comportamento idêntico do backend.
 * Tudo o mais — SQL, respostas, status codes — permanece idêntico.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { query, queryOne } from '../config/database';
import { authenticate, requireAdmin } from '../middleware';
import type { AppEnv } from '../types';

const router = new Hono<AppEnv>();

// Schemas zod (o backend não validava nada aqui — schema permissivo)
const salesQuerySchema = z.object({
  startDate: z.string().optional(),
  endDate: z.string().optional(),
});

const kardexQuerySchema = z.object({
  productId: z.string().optional(),
});

router.get('/', authenticate, requireAdmin, async (c) => {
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
            `),
    ]);

    return c.json({
      reports: [
        'sales-report',
        'inventory-report',
        'finance-report',
        'customer-report',
      ],
      summary: {
        totalSales: Number(salesSummary?.total_sales ?? 0),
        totalSalesValue: Number(salesSummary?.total_value ?? 0),
        totalProducts: Number(productsSummary?.total_products ?? 0),
        totalStock: Number(productsSummary?.total_stock ?? 0),
        stockValue: Number(productsSummary?.stock_value ?? 0),
      },
    });
  } catch (error) {
    console.error('Reports summary error:', error);
    return c.json({ error: 'Erro ao carregar relatórios' }, 500);
  }
});

router.get('/sales', authenticate, requireAdmin, async (c) => {
  try {
    const parsed = salesQuerySchema.safeParse({
      startDate: c.req.query('startDate'),
      endDate: c.req.query('endDate'),
    });
    const { startDate, endDate } = parsed.success
      ? parsed.data
      : { startDate: undefined, endDate: undefined };

    let queryText = `
            SELECT s.id, s.total, s.subtotal, s.discount, s.payment_method, s.date,
                   c.name AS customer_name, u.name AS operator_name,
                   (SELECT COUNT(*) FROM sale_items WHERE sale_id = s.id) AS item_count
            FROM sales s
            LEFT JOIN customers c ON c.id = s.customer_id
            LEFT JOIN users u ON u.id = s.operator_id
            WHERE s.is_cancelled = false
        `;

    const params: any[] = [];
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
    return c.json({
      report: 'sales',
      data: sales.map((sale) => ({
        ...sale,
        total: Number(sale.total),
        subtotal: Number(sale.subtotal),
        discount: Number(sale.discount),
        item_count: Number(sale.item_count ?? 0),
      })),
    });
  } catch (error) {
    console.error('Sales report error:', error);
    return c.json({ error: 'Erro ao gerar relatório de vendas' }, 500);
  }
});

router.get('/kardex', authenticate, requireAdmin, async (c) => {
  try {
    const parsed = kardexQuerySchema.safeParse({
      productId: c.req.query('productId'),
    });
    const productId = parsed.success ? parsed.data.productId : undefined;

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

    const params: any[] = [];
    let paramIndex = 1;

    if (productId) {
      queryText += ` AND k.product_id = $${paramIndex}`;
      params.push(productId);
      paramIndex++;
    }

    queryText += ` ORDER BY k.date DESC LIMIT 200`;

    const entries = await query(queryText, params);
    return c.json(entries.map((entry) => ({
      ...entry,
      quantity: Number(entry.quantity),
      balance_after: Number(entry.balance_after),
      type: entry.type === 'SALE' ? 'VENDA' : entry.type,
    })));
  } catch (error) {
    console.error('Kardex report error:', error);
    return c.json({ error: 'Erro ao carregar movimentações de estoque' }, 500);
  }
});

export { router as reportRoutes };
