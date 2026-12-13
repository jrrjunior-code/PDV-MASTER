/**
 * Middleware de autenticação/autorização/auditoria do Worker
 * (porta de backend/src/middleware/index.ts para Hono).
 *
 * Equivalências Express → Hono:
 * - req.user → c.get('user') (Variables)
 * - res.on('finish') fire-and-forget → c.executionCtx.waitUntil()
 * - errorHandler do Express → função usada com app.onError
 * - handleValidationErrors não existe aqui: rotas usam zod safeParse (padrão
 *   já adotado em suppliers.ts) e devolvem 400 com { error, details }.
 */
import type { Context, Next } from 'hono';
import jwt from 'jsonwebtoken';
import { query, queryOne } from '../config/database';
import { getEnv } from '../config/env';
import type { AppEnv, AuthUser } from '../types';

// ---------- JWT authentication ----------

const UUID_RE = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

export const authenticate = async (c: Context<AppEnv>, next: Next) => {
  const authHeader = c.req.header('authorization');
  if (!authHeader) return c.json({ error: 'Token de autenticação não fornecido' }, 401);

  let decoded: { id: string; version?: number };
  try {
    decoded = jwt.verify(
      authHeader.startsWith('Bearer ') ? authHeader.slice(7) : authHeader,
      getEnv().JWT_SECRET,
      { algorithms: ['HS256'] },
    ) as typeof decoded;
    if (!decoded?.id || !UUID_RE.test(decoded.id)) {
      return c.json({ error: 'Sessão inválida' }, 401);
    }
  } catch {
    return c.json({ error: 'Token inválido ou expirado' }, 401);
  }

  try {
    const user = await queryOne(
      'SELECT id, name, email, role, is_active, must_change_password, token_version FROM users WHERE id = $1',
      [decoded.id],
    );
    if (!user || !user.is_active || user.token_version !== (decoded.version ?? 0)) {
      return c.json({ error: 'Sessão expirada ou revogada' }, 401);
    }

    // Express: req.baseUrl termina em '/auth' && req.path em ['/change-password','/logout'].
    // No Hono c.req.path é o caminho completo → checamos o sufixo equivalente.
    const isPasswordAction = /\/auth\/(change-password|logout)\/?$/.test(c.req.path);
    if (user.must_change_password && !isPasswordAction) {
      return c.json(
        { error: 'Troque a senha inicial antes de continuar.', code: 'PASSWORD_CHANGE_REQUIRED' },
        403,
      );
    }

    c.set('user', {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role as AuthUser['role'],
    });
    await next();
  } catch (error) {
    console.error('Authenticate error:', error);
    return c.json({ error: 'Erro interno do servidor' }, 500);
  }
};

// ---------- Require admin role ----------

export const requireAdmin = async (c: Context<AppEnv>, next: Next) => {
  const user = c.get('user');
  if (!user) return c.json({ error: 'Autenticação necessária' }, 401);

  if (user.role !== 'ADMIN') {
    return c.json({ error: 'Acesso negado. Função de administrador necessária.' }, 403);
  }

  await next();
};

// ---------- Audit logging ----------

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Auditoria fire-and-forget: loga o request e persiste mutações autenticadas
 * em audit_logs via waitUntil (nunca quebra a resposta).
 */
export const auditMiddleware = async (c: Context<AppEnv>, next: Next) => {
  const startTime = Date.now();
  await next();

  const duration = Date.now() - startTime;
  const user = c.get('user');
  const method = c.req.method;
  const path = c.req.path;
  const clientIP =
    c.req.header('cf-connecting-ip') ||
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
    '';
  const userAgent = c.req.header('user-agent') || '';

  console.log(
    `[${new Date().toISOString()}] ${method} ${path} - User: ${user ? `${user.name} (${user.role})` : 'Anonymous'} - IP: ${clientIP} - ${c.res.status} - ${duration}ms`,
  );

  if (!user || !MUTATION_METHODS.has(method)) return;

  const action = `${method} ${path}`.slice(0, 50); // VARCHAR(50)

  const insert = query(
    `INSERT INTO audit_logs (user_id, user_role, action, details, ip_address, user_agent, severity)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, 'INFO')`,
    [
      user.id,
      user.role,
      action,
      JSON.stringify({ path, method, status: c.res.status, durationMs: duration }),
      clientIP.replace(/^::ffff:/, '') || null,
      userAgent || null,
    ],
  )
    .catch((error: unknown) =>
      console.error('Falha ao persistir audit_log:', error instanceof Error ? error.message : error),
    );

  c.executionCtx.waitUntil(insert);
};

// ---------- Request logging (simple) ----------

export const requestLogger = async (c: Context<AppEnv>, next: Next) => {
  const start = Date.now();
  await next();
  const duration = Date.now() - start;
  console.log(`${c.req.method} ${c.req.path} ${c.res.status} - ${duration}ms`);
};

// ---------- Global error handler (usado com app.onError) ----------

export const errorHandler = (err: Error, c: Context<AppEnv>) => {
  console.error('Error:', err);
  const anyErr = err as any;

  // Database connection errors
  if (anyErr?.code === 'ECONNREFUSED' || anyErr?.code === 'ENOTFOUND' || anyErr?.code === '28P01') {
    return c.json(
      { error: 'Erro de conexão com o banco de dados', message: 'Serviço temporariamente indisponível' },
      503,
    );
  }

  // JWT errors
  if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
    return c.json({ error: 'Token inválido' }, 401);
  }

  // Default error
  return c.json(
    {
      error: 'Erro interno do servidor',
      message:
        c.env.NODE_ENV === 'development'
          ? err.message
          : 'Ocorreu um erro inesperado',
    },
    500,
  );
};

// ---------- 404 ----------

export const notFoundHandler = (c: Context<AppEnv>) =>
  c.json(
    { error: 'Rota não encontrada', message: `A rota ${c.req.method} ${c.req.path} não existe` },
    404,
  );
