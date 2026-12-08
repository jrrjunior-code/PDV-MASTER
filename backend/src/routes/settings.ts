import express, { Request, Response } from 'express';
import { query, queryOne } from '../config/database.js';
import { authenticate, requireAdmin } from '../middleware/index.js';
import { body } from 'express-validator';
import { handleValidationErrors } from '../middleware/index.js';

const router = express.Router();

// Get all settings
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const settings = await query('SELECT key, value FROM settings');
        const result: any = {};
        settings.forEach(s => {
            if (req.user?.role === 'ADMIN' || ['company', 'appearance', 'payment'].includes(s.key)) {
                result[s.key] = s.value;
            }
        });
        res.json(result);
    } catch (error) {
        console.error('Get settings error:', error);
        res.status(500).json({ error: 'Erro ao buscar configurações' });
    }
});

// Get specific setting
router.get('/:key', authenticate, async (req: Request, res: Response) => {
    try {
        const { key } = req.params;
        if (req.user?.role !== 'ADMIN' && !['company', 'appearance', 'payment'].includes(key)) {
            return res.status(403).json({ error: 'Configuração restrita à administração' });
        }
        const setting = await queryOne('SELECT value FROM settings WHERE key = $1', [key]);

        if (!setting) {
            return res.status(404).json({ error: 'Configuração não encontrada' });
        }

        res.json(setting.value);
    } catch (error) {
        console.error('Get setting error:', error);
        res.status(500).json({ error: 'Erro ao buscar configuração' });
    }
});

// Update or create settings (batch)
router.post('/batch', [
    authenticate,
    requireAdmin,
    body('settings').isObject()
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { settings } = req.body;
        const keys = Object.keys(settings);

        for (const key of keys) {
            await query(`
                INSERT INTO settings (key, value, updated_at, updated_by)
                VALUES ($1, $2, NOW(), $3)
                ON CONFLICT (key) DO UPDATE SET
                    value = EXCLUDED.value,
                    updated_at = NOW(),
                    updated_by = EXCLUDED.updated_by
            `, [key, JSON.stringify(settings[key]), req.user!.id]);
        }

        res.json({ message: 'Configurações atualizadas com sucesso' });
    } catch (error) {
        console.error('Batch update settings error:', error);
        res.status(500).json({ error: 'Erro ao atualizar configurações' });
    }
});

// Update specific setting
router.put('/:key', [
    authenticate,
    requireAdmin,
    body('value').exists()
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { key } = req.params;
        const { value } = req.body;

        const result = await queryOne(`
            INSERT INTO settings (key, value, updated_at, updated_by)
            VALUES ($1, $2, NOW(), $3)
            ON CONFLICT (key) DO UPDATE SET
                value = EXCLUDED.value,
                updated_at = NOW(),
                updated_by = EXCLUDED.updated_by
            RETURNING *
        `, [key, JSON.stringify(value), req.user!.id]);

        res.json(result);
    } catch (error) {
        console.error('Update setting error:', error);
        res.status(500).json({ error: 'Erro ao atualizar configuração' });
    }
});

export { router as settingRoutes };
