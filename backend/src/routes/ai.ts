import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { query } from '../config/database.js';
import { authenticate, requireAdmin } from '../middleware/index.js';

const router = Router();
const model = 'openai/gpt-oss-20b';
const limit = rateLimit({
    windowMs: 60_000,
    max: 10,
    message: { error: 'Limite de consultas atingido. Tente novamente em instantes.' },
});
const analysisInput = z.strictObject({});
const completionSchema = z.object({
    model: z.string().trim().min(1).optional(),
    choices: z.array(z.object({
        finish_reason: z.literal('stop'),
        message: z.object({ content: z.string().trim().min(1) }),
    })).nonempty(),
});

router.post('/business-analysis', authenticate, requireAdmin, limit, async (req, res) => {
    if (!analysisInput.safeParse(req.body).success) {
        return res.status(400).json({ error: 'A análise usa os dados registrados no servidor.' });
    }

    const key = process.env.GROQ_API_KEY?.trim();
    if (!key) {
        return res.status(503).json({ error: 'A análise com IA está indisponível. Verifique a configuração do servidor.' });
    }

    let data;
    try {
        const [sales, lowStock] = await Promise.all([
            query(`
                WITH period AS (
                    SELECT (NOW() AT TIME ZONE 'America/Sao_Paulo')::date AS today
                ), daily_sales AS (
                    SELECT (s.date AT TIME ZONE 'America/Sao_Paulo')::date AS day,
                           COUNT(*)::int AS sales, SUM(s.total) AS revenue
                    FROM sales s CROSS JOIN period
                    WHERE s.is_cancelled = false
                      AND s.date >= ((today - 28)::timestamp AT TIME ZONE 'America/Sao_Paulo')
                      AND s.date < (today::timestamp AT TIME ZONE 'America/Sao_Paulo')
                    GROUP BY 1
                )
                SELECT to_char(today - days.ago, 'YYYY-MM-DD') AS date,
                       COALESCE(sales, 0) AS sales, COALESCE(revenue, 0) AS revenue
                FROM period CROSS JOIN generate_series(28, 1, -1) AS days(ago)
                LEFT JOIN daily_sales ON daily_sales.day = today - days.ago
                ORDER BY days.ago DESC
            `),
            query(`
                SELECT stock, min_stock AS "minStock"
                FROM products
                WHERE is_active = true AND stock <= COALESCE(min_stock, 0)
                ORDER BY stock - COALESCE(min_stock, 0), id
                LIMIT 20
            `),
        ]);
        data = { sales, lowStock };
    } catch (error) {
        console.error('Falha ao preparar análise de vendas', error);
        return res.status(500).json({ error: 'Não foi possível preparar os dados para a análise.' });
    }

    try {
        const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
            signal: AbortSignal.timeout(30_000),
            body: JSON.stringify({
                model,
                reasoning_effort: 'low',
                max_completion_tokens: 2048,
                messages: [
                    {
                        role: 'system',
                        content: 'Escreva em português três pontos concisos sobre tendência de vendas, risco de ruptura e ação gerencial. '
                            + 'Compare as duas metades do período de 28 dias completos e use BRL. '
                            + 'As vendas canceladas foram excluídas. A lista de estoque contém até 20 itens no mínimo ou abaixo. '
                            + 'Use apenas os dados fornecidos.',
                    },
                    { role: 'user', content: JSON.stringify(data) },
                ],
            }),
        });

        if (response.status === 429) {
            return res.status(429).json({ error: 'Limite da Groq atingido. Tente novamente mais tarde.' });
        }
        if (!response.ok) {
            throw new Error(`Groq HTTP ${response.status}`);
        }

        const payload = completionSchema.parse(await response.json());
        return res.json({ text: payload.choices[0].message.content, provider: 'Groq', model: payload.model ?? model });
    } catch (error) {
        console.warn('Falha ao gerar análise com a Groq', error instanceof Error ? error.name : 'Erro desconhecido');
        return res.status(502).json({ error: 'Não foi possível gerar a análise com a Groq. Tente novamente.' });
    }
});

export { router as aiRoutes };
