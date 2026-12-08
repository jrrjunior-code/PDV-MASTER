import express, { Request, Response } from 'express';
import { query, queryOne } from '../config/database.js';
import { authenticate, requireAdmin } from '../middleware/index.js';
import { body, param, query as queryParam } from 'express-validator';
import { handleValidationErrors } from '../middleware/index.js';

const router = express.Router();

// Documento (CPF/CNPJ) chega com máscara do operador; o CHECK do schema
// aceita qualquer formato desde que sobrem 11 ou 14 dígitos. Normalizar para
// dígitos aqui mantém o dado pesquisável e uniforme (relatório item 5).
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

// Get all customers
router.get('/', [
    authenticate,
    queryParam('search').optional().isString(),
    queryParam('active').optional().isBoolean()
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { search, active } = req.query;
        let queryText = 'SELECT * FROM customers WHERE 1=1';
        const params: any[] = [];
        let paramIndex = 1;

        if (active !== undefined) {
            queryText += ` AND is_active = $${paramIndex}`;
            params.push(active === 'true');
            paramIndex++;
        }

        if (typeof search === 'string') {
            const digits = search.replace(/\D/g, '');
            if (digits.length >= 3 && /^[\d.\/\s-]+$/.test(search)) {
                queryText += ` AND regexp_replace(document, '[^0-9]', '', 'g') LIKE $${paramIndex}`;
                params.push(`%${digits}%`);
            } else {
                queryText += ` AND (name ILIKE $${paramIndex}${req.user?.role === 'ADMIN' ? ` OR email ILIKE $${paramIndex}` : ''})`;
                params.push(`%${search}%`);
            }
        }

        queryText += ' ORDER BY name ASC';
        if (search) queryText += ' LIMIT 20';
        const customers = await query(queryText, params);

        if (req.user?.role !== 'ADMIN') {
            return res.json(customers.map(({ id, name }) => ({ id, name })));
        }
        res.json(customers.map(c => ({
            ...c,
            creditLimit: parseFloat(c.credit_limit),
            currentDebt: parseFloat(c.current_debt)
        })));
    } catch (error) {
        console.error('Get customers error:', error);
        res.status(500).json({ error: 'Erro ao buscar clientes' });
    }
});

// Get single customer
router.get('/:id', [
    authenticate,
    requireAdmin,
    param('id').isUUID()
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const customer = await queryOne('SELECT * FROM customers WHERE id = $1', [id]);

        if (!customer) {
            return res.status(404).json({ error: 'Cliente não encontrado' });
        }

        res.json({
            ...customer,
            creditLimit: parseFloat(customer.credit_limit),
            currentDebt: parseFloat(customer.current_debt)
        });
    } catch (error) {
        console.error('Get customer error:', error);
        res.status(500).json({ error: 'Erro ao buscar cliente' });
    }
});

// Create customer
router.post('/', [
    authenticate,
    requireAdmin,
    body('name').isString().notEmpty(),
    body('document').optional().isString(),
    body('email').optional().isEmail()
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const c = req.body;
        const normalized = normalizeDocument(c.document);
        if ('error' in normalized) {
            return res.status(400).json({ error: normalized.error });
        }
        const result = await queryOne(`
            INSERT INTO customers (
                name, document, email, phone, address, credit_limit, created_by
            ) VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING *
        `, [
            c.name, normalized.document, c.email, c.phone, c.address, c.creditLimit || 0, req.user!.id
        ]);

        res.status(201).json(result);
    } catch (error) {
        console.error('Create customer error:', error);
        res.status(500).json({ error: 'Erro ao criar cliente' });
    }
});

// Update customer
router.put('/:id', [
    authenticate,
    requireAdmin,
    param('id').isUUID(),
    body('name').optional().isString().notEmpty()
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const c = req.body;

        const normalized = c.document === undefined
            ? { document: undefined }
            : normalizeDocument(c.document);
        if ('error' in normalized) {
            return res.status(400).json({ error: normalized.error });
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
            c.name, normalized.document, c.email, c.phone, c.address, c.creditLimit, c.isActive, req.user!.id, id
        ]);

        if (!result) {
            return res.status(404).json({ error: 'Cliente não encontrado' });
        }

        res.json(result);
    } catch (error) {
        console.error('Update customer error:', error);
        res.status(500).json({ error: 'Erro ao atualizar cliente' });
    }
});

export { router as customerRoutes };
