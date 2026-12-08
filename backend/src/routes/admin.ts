import { Router } from 'express';
import { runMigrations } from '../scripts/migrate.js';
import { seed } from '../scripts/seed.js';
import { authenticate, requireAdmin } from '../middleware/index.js';
import { query, queryOne } from '../config/database.js';
import { env } from '../config/env.js';
import bcrypt from 'bcryptjs';

const router = Router();

// Endpoint to manually trigger migrations
router.post('/migrate', authenticate, requireAdmin, async (req, res) => {
    try {
        console.log('Admin requested migration');
        const result = await runMigrations();
        res.json(result);
    } catch (error: any) {
        console.error('Migration failed via API:', error);
        res.status(500).json({
            error: 'Migration failed'
        });
    }
});

// Endpoint to manually trigger seed
router.post('/seed', authenticate, requireAdmin, async (req, res) => {
    try {
        console.log('Admin requested seed');
        const result = await seed();
        res.json(result);
    } catch (error: any) {
        console.error('Seed failed via API:', error);
        res.status(500).json({
            error: 'Seed failed'
        });
    }
});

// User Management
router.get('/users', authenticate, requireAdmin, async (req, res) => {
    try {
        const users = await query('SELECT id, name, email, role, is_active, created_at FROM users WHERE is_active = true');
        res.json(users);
    } catch {
        res.status(500).json({ error: 'Erro ao buscar usuários' });
    }
});

router.post('/users', authenticate, requireAdmin, async (req, res) => {
    try {
        const { name, email, password, role } = req.body;
        const hashedPassword = await bcrypt.hash(password, env.BCRYPT_ROUNDS);

        const user = await queryOne(`
            INSERT INTO users (name, email, password_hash, role)
            VALUES ($1, $2, $3, $4)
            RETURNING id, name, email, role, created_at
        `, [name, email, hashedPassword, role || 'CASHIER']);

        res.status(201).json(user);
    } catch {
        res.status(500).json({ error: 'Erro ao criar usuário' });
    }
});

router.put('/users/:id', authenticate, requireAdmin, async (req, res) => {
    try {
        const { id } = req.params;
        const { name, email, role, is_active } = req.body;

        const user = await queryOne(`
            UPDATE users SET
                name = COALESCE($1, name),
                email = COALESCE($2, email),
                role = COALESCE($3, role),
                is_active = COALESCE($4, is_active),
                token_version = token_version + CASE WHEN COALESCE($3, role) IS DISTINCT FROM role OR COALESCE($4, is_active) IS DISTINCT FROM is_active THEN 1 ELSE 0 END,
                updated_at = NOW()
            WHERE id = $5
            RETURNING id, name, email, role, is_active, created_at
        `, [name, email, role, is_active, id]);

        res.json(user);
    } catch {
        res.status(500).json({ error: 'Erro ao atualizar usuário' });
    }
});

router.delete('/users/:id', authenticate, requireAdmin, async (req, res) => {
    try {
        const { id } = req.params;
        await query('UPDATE users SET is_active = false, token_version = token_version + 1, updated_at = NOW() WHERE id = $1', [id]);
        res.json({ message: 'Usuário desativado com sucesso' });
    } catch {
        res.status(500).json({ error: 'Erro ao desativar usuário' });
    }
});

export default router;
