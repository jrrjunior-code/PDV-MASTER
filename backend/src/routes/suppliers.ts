import { Router } from 'express';
import { z } from 'zod';
import { query, queryOne } from '../config/database.js';
import { authenticate, requireAdmin } from '../middleware/index.js';

const router = Router();
const documentNumber = z.string().transform(value => value.replace(/\D/g, ''))
    .pipe(z.string().regex(/^(\d{11}|\d{14})$/));
const fields = z.object({
    name: z.string().trim().min(1).max(200),
    document: documentNumber,
    email: z.string().max(255).optional(),
    phone: z.string().max(30).optional(),
    address: z.string().max(2000).optional(),
});

router.use(authenticate, requireAdmin);
router.get('/', async (req, res) => {
    const document = documentNumber.optional().safeParse(req.query.document);
    if (!document.success) return res.status(400).json({ error: 'Informe CPF ou CNPJ válido.' });
    try {
        const suppliers = await query(
            'SELECT id, name, document, email, phone, address FROM suppliers WHERE is_active AND ($1::text IS NULL OR document = $1) ORDER BY name',
            [document.data ?? null],
        );
        res.json(suppliers);
    } catch (error) {
        console.error('Falha ao consultar fornecedores:', error);
        res.status(500).json({ error: 'Erro ao consultar fornecedores.' });
    }
});

router.post('/', async (req, res) => {
    const parsed = fields.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Confira o nome e o documento do fornecedor.' });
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
        `, [name, document, email || null, phone || null, address || null, req.user!.id]);
        if (!supplier) return res.status(409).json({ error: 'O fornecedor está inativo.' });
        res.status(201).json(supplier);
    } catch (error) {
        console.error('Falha ao salvar fornecedor:', error);
        res.status(500).json({ error: 'Erro ao salvar fornecedor.' });
    }
});

export { router as supplierRoutes };
