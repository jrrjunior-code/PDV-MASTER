/**
 * Rotas de autenticação (porta de backend/src/routes/auth.ts para Hono).
 *
 * Mudanças: express-validator → zod (padrão do projeto, ver suppliers.ts).
 * Tudo o mais — SQL, respostas, status codes — permanece idêntico.
 */
import { Hono } from 'hono';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { queryOne } from '../config/database';
import { env } from '../config/env';
import { authenticate } from '../middleware';
import type { AppEnv } from '../types';

const router = new Hono<AppEnv>();

const loginSchema = z.object({
  // express-validator normalizeEmail ≈ trim + lowercase (regras Gmail omitidas
  // de propósito: e-mails de login de PDV não são endereços descartáveis).
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(4),
});

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(4),
    newPassword: z.string().min(8),
    confirmPassword: z.string(),
  })
  .refine((v) => v.confirmPassword === v.newPassword, {
    message: 'Senhas não conferem',
    path: ['confirmPassword'],
  });

// Login
router.post('/login', async (c) => {
  try {
    const parsed = loginSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: 'Dados inválidos', details: parsed.error.issues }, 400);
    }
    const { email, password } = parsed.data;

    const user = await queryOne(
      'SELECT id, name, email, password_hash, role, is_active, must_change_password, token_version FROM users WHERE email = $1',
      [email],
    );

    if (!user || !user.is_active) {
      return c.json({ error: 'Usuário ou senha inválidos' }, 401);
    }

    const isValidPassword = await bcrypt.compare(password, user.password_hash);
    if (!isValidPassword) {
      return c.json({ error: 'Usuário ou senha inválidos' }, 401);
    }

    const token = jwt.sign(
      {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        version: user.token_version,
      },
      env.JWT_SECRET,
      { expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'] },
    );

    return c.json({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        mustChangePassword: user.must_change_password === true,
      },
      token,
    });
  } catch (error) {
    console.error('Login error:', error);
    return c.json({ error: 'Erro interno ao fazer login' }, 500);
  }
});

// Perfil do usuário autenticado
router.get('/profile', authenticate, async (c) => {
  try {
    const user = c.get('user')!;
    const profile = await queryOne(
      'SELECT id, name, email, role, created_at FROM users WHERE id = $1',
      [user.id],
    );

    if (!profile) {
      return c.json({ error: 'Usuário não encontrado' }, 404);
    }

    return c.json({ user: profile });
  } catch (error) {
    console.error('Profile error:', error);
    return c.json({ error: 'Erro ao buscar perfil' }, 500);
  }
});

// Troca de senha
router.post('/change-password', authenticate, async (c) => {
  try {
    const parsed = changePasswordSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: 'Dados inválidos', details: parsed.error.issues }, 400);
    }
    const { currentPassword, newPassword } = parsed.data;
    const user = c.get('user')!;

    const current = await queryOne('SELECT password_hash FROM users WHERE id = $1', [user.id]);
    if (!current) {
      return c.json({ error: 'Usuário não encontrado' }, 404);
    }

    const isValidCurrentPassword = await bcrypt.compare(currentPassword, current.password_hash);
    if (!isValidCurrentPassword) {
      return c.json({ error: 'Senha atual incorreta' }, 400);
    }

    const hashedPassword = await bcrypt.hash(newPassword, env.BCRYPT_ROUNDS);

    await queryOne(
      'UPDATE users SET password_hash = $1, must_change_password = false, token_version = token_version + 1, updated_at = NOW() WHERE id = $2',
      [hashedPassword, user.id],
    );

    return c.json({ message: 'Senha alterada com sucesso' });
  } catch (error) {
    console.error('Change password error:', error);
    return c.json({ error: 'Erro ao alterar senha' }, 500);
  }
});

// Logout (revoga o token incrementando token_version)
router.post('/logout', authenticate, async (c) => {
  try {
    const user = c.get('user')!;
    await queryOne('UPDATE users SET token_version = token_version + 1 WHERE id = $1', [user.id]);
    return c.json({ message: 'Logout realizado com sucesso' });
  } catch (error) {
    console.error('Logout error:', error);
    return c.json({ error: 'Erro ao fazer logout' }, 500);
  }
});

// Validação de token
router.get('/validate', authenticate, (c) => {
  return c.json({ valid: true, user: c.get('user') });
});

export { router as authRoutes };
