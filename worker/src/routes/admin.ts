/**
 * Rotas de administração (porta de backend/src/routes/admin.ts para Hono).
 *
 * Mudanças:
 * - runMigrations/seed são scripts locais (fs + arquivos SQL do backend, via
 *   tsx) e NÃO existem no runtime Workers: /migrate e /seed viram no-op
 *   informativos preservando o MESMO shape de resposta dos scripts
 *   ({ applied, alreadyApplied } / { success, message }).
 * - O backend NÃO valida bodies nesta rota (destructuring cru em /users) —
 *   mantido idêntico, sem zod.
 * - Exporta default: o server.ts importa `import adminRoutes from './routes/admin'`.
 */
import { Hono } from 'hono';
import { query, queryOne } from '../config/database';
import { authenticate, requireAdmin } from '../middleware';
import { env } from '../config/env';
import bcrypt from 'bcryptjs';
import type { AppEnv } from '../types';

const router = new Hono<AppEnv>();

// Endpoint to manually trigger migrations
// runMigrations usa fs + SQL do backend — não roda no Worker; aplicar via
// `npm run db:migrate` (tsx local) contra o Supabase.
router.post('/migrate', authenticate, requireAdmin, async (c) => {
  try {
    console.log('Admin requested migration');
    return c.json({
      applied: [] as string[],
      alreadyApplied: [] as string[],
      message: 'Migrations não executam no Worker. Rode localmente: npm run db:migrate (tsx) contra o Supabase.',
    });
  } catch (error: any) {
    console.error('Migration failed via API:', error);
    return c.json({ error: 'Migration failed' }, 500);
  }
});

// Endpoint to manually trigger seed
// Mesmo motivo do /migrate: seed roda localmente (`npm run db:seed`).
router.post('/seed', authenticate, requireAdmin, async (c) => {
  try {
    console.log('Admin requested seed');
    return c.json({
      success: false,
      message: 'Seed não executa no Worker. Rode localmente: npm run db:seed (tsx) contra o Supabase.',
    });
  } catch (error: any) {
    console.error('Seed failed via API:', error);
    return c.json({ error: 'Seed failed' }, 500);
  }
});

// User Management
router.get('/users', authenticate, requireAdmin, async (c) => {
  try {
    const users = await query('SELECT id, name, email, role, is_active, created_at FROM users WHERE is_active = true');
    return c.json(users);
  } catch {
    return c.json({ error: 'Erro ao buscar usuários' }, 500);
  }
});

router.post('/users', authenticate, requireAdmin, async (c) => {
  try {
    // Sem validação no backend: destructuring cru (mantido idêntico)
    const body: any = await c.req.json().catch(() => ({}));
    const { name, email, password, role } = body;
    const hashedPassword = await bcrypt.hash(password, env.BCRYPT_ROUNDS);

    const user = await queryOne(`
            INSERT INTO users (name, email, password_hash, role)
            VALUES ($1, $2, $3, $4)
            RETURNING id, name, email, role, created_at
        `, [name, email, hashedPassword, role || 'CASHIER']);

    return c.json(user, 201);
  } catch {
    return c.json({ error: 'Erro ao criar usuário' }, 500);
  }
});

router.put('/users/:id', authenticate, requireAdmin, async (c) => {
  try {
    const id = c.req.param('id');
    // Sem validação no backend: destructuring cru — campos ausentes viram
    // undefined e o driver os trata como null, como no Express (mesmo pg).
    const body: any = await c.req.json().catch(() => ({}));
    const { name, email, role, is_active } = body;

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

    return c.json(user);
  } catch {
    return c.json({ error: 'Erro ao atualizar usuário' }, 500);
  }
});

router.delete('/users/:id', authenticate, requireAdmin, async (c) => {
  try {
    const id = c.req.param('id');
    await query('UPDATE users SET is_active = false, token_version = token_version + 1, updated_at = NOW() WHERE id = $1', [id]);
    return c.json({ message: 'Usuário desativado com sucesso' });
  } catch {
    return c.json({ error: 'Erro ao desativar usuário' }, 500);
  }
});

export default router;
