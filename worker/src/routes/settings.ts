/**
 * Rotas de configurações (porta de backend/src/routes/settings.ts para Hono).
 *
 * Mudanças: express-validator (body/isObject/exists) → zod (padrão do projeto).
 * O painel usa a marca padrão quando o arquivo da logo não existe no R2.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { query, queryOne } from '../config/database';
import { authenticate, requireAdmin } from '../middleware';
import type { AppEnv } from '../types';

const router = new Hono<AppEnv>();

// Schemas zod (substituem express-validator)
// body('settings').isObject() ≈ z.record(z.string(), z.unknown())
const batchSettingsSchema = z.object({
  settings: z.record(z.string(), z.unknown()),
});

// body('value').exists() ≈ chave presente (undefined = ausente no JSON)
const settingValueSchema = z.object({
  value: z.unknown().refine((v) => v !== undefined, { message: 'value é obrigatório' }),
});

// Preserve a configuração no banco para que uma restauração do arquivo seja automática.
async function resolveLogo(path: unknown, bucket: R2Bucket) {
  if (typeof path !== 'string') return path;
  const match = /^\/(?:api\/)?uploads\/([^/?#]+)(?:[?#].*)?$/.exec(path);
  if (!match) return path;
  try {
    const key = decodeURIComponent(match[1]);
    if (key.includes('/') || key.includes('..')) return null;
    return await bucket.head(key) ? path : null;
  } catch {
    console.warn('Não foi possível conferir a logomarca no R2');
    return null;
  }
}

// Get all settings
router.get('/', authenticate, async (c) => {
  try {
    const user = c.get('user')!;
    const settings = await query('SELECT key, value FROM settings');
    const result: any = {};
    settings.forEach(s => {
      if (user.role === 'ADMIN' || ['company', 'appearance', 'payment'].includes(s.key)) {
        result[s.key] = s.value;
      }
    });
    if (result.app_logo_path) {
      result.app_logo_path = await resolveLogo(result.app_logo_path, c.env.UPLOADS);
    }
    return c.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const stack = error instanceof Error ? error.stack : undefined;
    console.error('Get settings error:', { message, stack });
    return c.json({ error: 'Erro ao buscar configurações', debug: { message, stack } }, 500);
  }
});

// Get specific setting
router.get('/:key', authenticate, async (c) => {
  try {
    const user = c.get('user')!;
    const { key } = c.req.param();
    if (user.role !== 'ADMIN' && !['company', 'appearance', 'payment'].includes(key)) {
      return c.json({ error: 'Configuração restrita à administração' }, 403);
    }
    const setting = await queryOne('SELECT value FROM settings WHERE key = $1', [key]);

    if (!setting) {
      return c.json({ error: 'Configuração não encontrada' }, 404);
    }

    return c.json(setting.value);
  } catch (error) {
    console.error('Get setting error:', error);
    return c.json({ error: 'Erro ao buscar configuração' }, 500);
  }
});

// Update or create settings (batch)
router.post('/batch', authenticate, requireAdmin, async (c) => {
  try {
    const parsed = batchSettingsSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: 'Dados inválidos', details: parsed.error.issues }, 400);
    }
    const { settings } = parsed.data;
    const user = c.get('user')!;
    const keys = Object.keys(settings);

    for (const key of keys) {
      await query(`
                INSERT INTO settings (key, value, updated_at, updated_by)
                VALUES ($1, $2, NOW(), $3)
                ON CONFLICT (key) DO UPDATE SET
                    value = EXCLUDED.value,
                    updated_at = NOW(),
                    updated_by = EXCLUDED.updated_by
            `, [key, JSON.stringify(settings[key]), user.id]);
    }

    return c.json({ message: 'Configurações atualizadas com sucesso' });
  } catch (error) {
    console.error('Batch update settings error:', error);
    return c.json({ error: 'Erro ao atualizar configurações' }, 500);
  }
});

// Update specific setting
router.put('/:key', authenticate, requireAdmin, async (c) => {
  try {
    const parsed = settingValueSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: 'Dados inválidos', details: parsed.error.issues }, 400);
    }
    const { value } = parsed.data;
    const { key } = c.req.param();
    const user = c.get('user')!;

    const result = await queryOne(`
            INSERT INTO settings (key, value, updated_at, updated_by)
            VALUES ($1, $2, NOW(), $3)
            ON CONFLICT (key) DO UPDATE SET
                value = EXCLUDED.value,
                updated_at = NOW(),
                updated_by = EXCLUDED.updated_by
            RETURNING *
        `, [key, JSON.stringify(value), user.id]);

    return c.json(result);
  } catch (error) {
    console.error('Update setting error:', error);
    return c.json({ error: 'Erro ao atualizar configuração' }, 500);
  }
});

export { router as settingRoutes };
