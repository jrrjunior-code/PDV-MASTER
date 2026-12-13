import express, { Request, Response } from 'express';
import { query, queryOne, transaction } from '../config/database.js';
import { authenticate, requireAdmin } from '../middleware/index.js';
import { body, param } from 'express-validator';
import { handleValidationErrors } from '../middleware/index.js';

const router = express.Router();

// Get current open register for user
router.get('/current', authenticate, async (req: Request, res: Response) => {
    try {
        const register = await queryOne(`
            SELECT * FROM cash_registers 
            WHERE operator_id = $1 AND status = 'OPEN' 
            ORDER BY opened_at DESC LIMIT 1
        `, [req.user!.id]);

        if (!register) {
            return res.status(404).json({ error: 'Nenhum caixa aberto encontrado' });
        }

        res.json({
            ...register,
            openingBalance: parseFloat(register.opening_balance),
            currentBalance: parseFloat(register.current_balance)
        });
    } catch (error) {
        console.error('Get current register error:', error);
        res.status(500).json({ error: 'Erro ao buscar caixa atual' });
    }
});

// Get closed registers
router.get('/closed', authenticate, async (req: Request, res: Response) => {
    try {
        const registers = await query(`
            SELECT * FROM cash_registers 
            WHERE status = 'CLOSED' AND ($1::boolean OR operator_id = $2)
            ORDER BY closed_at DESC LIMIT 50
        `, [req.user?.role === 'ADMIN', req.user!.id]);

        res.json(registers.map(r => ({
            ...r,
            openingBalance: parseFloat(r.opening_balance),
            currentBalance: parseFloat(r.current_balance),
            finalCount: parseFloat(r.final_count),
            difference: parseFloat(r.difference)
        })));
    } catch (error) {
        console.error('Get closed registers error:', error);
        res.status(500).json({ error: 'Erro ao buscar caixas fechados' });
    }
});

// Open register
router.post('/open', [
    authenticate,
    body('openingBalance').isFloat({ min: 0 })
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { openingBalance } = req.body;
        const operatorId = req.user!.id;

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
            return res.status(400).json({ error: 'Já existe um caixa aberto para este operador' });
        }

        res.status(201).json({
            register: {
                ...register,
                openingBalance: parseFloat(register.opening_balance),
                currentBalance: parseFloat(register.current_balance)
            }
        });
    } catch (error) {
        console.error('Open register error:', error);
        res.status(500).json({ error: 'Erro ao abrir caixa' });
    }
});

// Close register
router.post('/close', [
    authenticate,
    body('userCountedAmount').isFloat({ min: 0 })
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { userCountedAmount } = req.body;
        const operatorId = req.user!.id;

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
            return res.status(404).json({ error: 'Nenhum caixa aberto encontrado para fechar' });
        }

        res.json({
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
        res.status(500).json({ error: 'Erro ao fechar caixa' });
    }
});

// Admin: list every open register (used by the forced closing screen)
router.get('/open', authenticate, requireAdmin, async (_req: Request, res: Response) => {
    try {
        const registers = await query(`
            SELECT cr.*, u.name AS operator_name
            FROM cash_registers cr
            JOIN users u ON u.id = cr.operator_id
            WHERE cr.status = 'OPEN'
            ORDER BY cr.opened_at ASC
        `);

        res.json(registers.map(r => ({
            ...r,
            openingBalance: parseFloat(r.opening_balance),
            currentBalance: parseFloat(r.current_balance)
        })));
    } catch (error) {
        console.error('List open registers error:', error);
        res.status(500).json({ error: 'Erro ao buscar caixas abertos' });
    }
});

// Admin: force close any open register using the system balance as the count
router.post('/:id/force-close', [
    authenticate,
    requireAdmin,
    param('id').isUUID()
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { id } = req.params;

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
            return res.status(404).json({ error: 'Nenhum caixa aberto encontrado para fechar' });
        }

        res.json({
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
        res.status(500).json({ error: 'Erro ao fechar caixa' });
    }
});

// Add cash transaction (supply/bleed)
router.post('/transaction', [
    authenticate,
    body('type').isIn(['SUPPLY', 'BLEED']),
    body('amount').isFloat({ min: 0.01 }),
    body('description').isString().notEmpty()
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { type, amount, description } = req.body;
        const operatorId = req.user!.id;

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
            return res.status(404).json({ error: 'Nenhum caixa aberto encontrado' });
        }

        res.json({ message: 'Transação registrada com sucesso' });
    } catch (error) {
        console.error('Cash transaction error:', error);
        res.status(500).json({ error: 'Erro ao registrar transação de caixa' });
    }
});

// Get register summary
router.get('/:id/summary', [
    authenticate,
    param('id').isUUID()
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { id } = req.params;

        const register = await queryOne("SELECT * FROM cash_registers WHERE id = $1 AND ($2::boolean OR operator_id = $3)", [id, req.user?.role === 'ADMIN', req.user!.id]);
        if (!register) {
            return res.status(404).json({ error: 'Caixa não encontrado' });
        }

        const transactions = await query(`
            SELECT * FROM cash_transactions WHERE register_id = $1 ORDER BY date ASC
        `, [id]);

        const salesTotal = await queryOne(`
            SELECT COALESCE(SUM(total), 0) as total FROM sales WHERE register_id = $1 AND is_cancelled = false
        `, [id]);

        res.json({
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
        res.status(500).json({ error: 'Erro ao buscar resumo do caixa' });
    }
});

// Get all cash transactions
router.get('/transactions', authenticate, requireAdmin, async (req: Request, res: Response) => {
    try {
        const transactions = await query(`
            SELECT ct.*, cr.operator_id as register_operator
            FROM cash_transactions ct
            JOIN cash_registers cr ON ct.register_id = cr.id
            ORDER BY ct.date DESC
        `);

        res.json(transactions.map(t => ({
            ...t,
            amount: parseFloat(t.amount)
        })));
    } catch (error) {
        console.error('Get transactions error:', error);
        res.status(500).json({ error: 'Erro ao buscar transações de caixa' });
    }
});

export { router as registerRoutes };
