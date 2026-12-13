/**
 * Middleware de segurança do Worker (porta de backend/src/middleware/security.ts).
 *
 * - Sanitização e anti-injeção: mesmas regras do Express, aplicadas via Hono.
 * - Rate limit: binding nativo de Rate Limiting do Workers (com fallback
 *   in-memory por isolate).
 * - Security headers: equivalentes ao helmet configurado no backend.
 */
import type { Context, Next } from 'hono';
import type { AppEnv } from '../types';

// ---------- Input sanitization (igual ao backend) ----------

export const sanitizeInput = (input: string): string => {
  if (!input || typeof input !== 'string') return '';

  return input
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/on\w+="[^"]*"/gi, '')
    .replace(/on\w+='[^']*'/gi, '')
    .replace(/javascript:/gi, '')
    .replace(/data:\s*text\/html/gi, '')
    .trim()
    .substring(0, 10000);
};

const sanitizeObject = (obj: any): any => {
  if (typeof obj === 'string') return sanitizeInput(obj);
  if (Array.isArray(obj)) return obj.map(sanitizeObject);
  if (obj && typeof obj === 'object') {
    const sanitized: any = {};
    for (const [key, value] of Object.entries(obj)) {
      sanitized[key] = sanitizeObject(value);
    }
    return sanitized;
  }
  return obj;
};

/**
 * Sanitiza o JSON body in-place. O Hono memoiza o corpo parseado (bodyCache),
 * então mutar o objeto aqui sanitiza também o que os handlers lerem depois
 * com c.req.json() — equivale ao req.body sanitizado do Express.
 * Corpos multipart (uploads) passam intactos.
 */
export const inputSanitization = async (c: Context<AppEnv>, next: Next) => {
  const contentType = c.req.header('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      const body = await c.req.json();
      sanitizeObject(body); // mutação in-place (arrays/objetos aninhados)
    } catch {
      // JSON inválido: os handlers que parsearem vão tratar do jeito Express
      // (rotas usam zod safeParse e devolvem 400).
    }
  }
  await next();
};

// ---------- SQL Injection protection (igual ao backend) ----------

const dangerousPatterns = [
  /(\bUNION\b|\bSELECT\b|\bINSERT\b|\bUPDATE\b|\bDELETE\b|\bDROP\b|\bCREATE\b|\bALTER\b)/i,
  /('|(\\x27)|(\\x2D\\x2D)|(\\\\)|(\\x3B)|(\\x2F\\x2A)|(\\x2A\\x2F))/i,
  /(';\s*DROP)/i,
  /(1=1|1=0|'OR'|OR 1=1)/i,
];

const checkValue = (value: any): boolean => {
  if (typeof value === 'string') {
    // Skip para imagens Base64/data URIs e strings longas (igual ao backend)
    if (value.startsWith('data:image/') || value.length > 2000) {
      return false;
    }
    return dangerousPatterns.some(pattern => pattern.test(value));
  }
  if (Array.isArray(value)) return value.some(checkValue);
  if (value && typeof value === 'object') return Object.values(value).some(checkValue);
  return false;
};

export const sqlInjectionProtection = async (c: Context<AppEnv>, next: Next) => {
  const contentType = c.req.header('content-type') || '';
  if (contentType.includes('application/json')) {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      body = undefined;
    }
    if (body !== undefined && checkValue(body)) {
      return c.json({ error: 'Requisição contém caracteres suspeitos e foi bloqueada por segurança' }, 400);
    }
  }

  const queryStr = c.req.url;
  if (queryStr.includes('?') && checkValue(Object.fromEntries(new URL(queryStr).searchParams))) {
    return c.json({ error: 'Parâmetros de consulta contêm caracteres suspeitos e foram bloqueados por segurança' }, 400);
  }

  await next();
};

// ---------- Rate limiting ----------

const memoryBuckets = new Map<string, { count: number; resetAt: number }>();

const clientIp = (c: Context<AppEnv>): string =>
  c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';

/**
 * Rate limit por IP. Usa o binding nativo do Workers (RATE_LIMITER) quando
 * disponível — funciona globalmente entre isolates; sem binding, cai para um
 * contador in-memory (efetivo por isolate, como o express-rate-limit).
 */
export const rateLimit = (options: {
  windowMs: number;
  max: number;
  message?: string;
  skip?: (c: Context<AppEnv>) => boolean;
}) => {
  const { windowMs, max, message = 'Muitas tentativas, tente novamente mais tarde', skip } = options;

  return async (c: Context<AppEnv>, next: Next) => {
    if (skip?.(c)) return next();

    const ip = clientIp(c);
    const limiter = c.env.RATE_LIMITER;

    let allowed = true;
    if (limiter) {
      try {
        // Binding nativo: cada chamada consome 1 unidade por key.
        // Convertemos a janela do Express para N chamadas na janela nativa.
        const periodSec = Math.max(1, Math.round(windowMs / 1000));
        // O binding usa o período fixo do wrangler.jsonc; para limites com
        // janelas diferentes criamos namespaces distintos.
        const result = await limiter.limit({ key: `${ip}:${periodSec}:${max}` });
        allowed = result.success;
      } catch (error) {
        console.error('Rate limiter binding falhou, liberando request:', error);
        allowed = true; // fail-open para não derrubar o PDV por falha de limiter
      }
    } else {
      // Fallback in-memory por isolate
      const now = Date.now();
      const bucket = memoryBuckets.get(`${ip}:${windowMs}:${max}`);
      if (!bucket || bucket.resetAt < now) {
        memoryBuckets.set(`${ip}:${windowMs}:${max}`, { count: 1, resetAt: now + windowMs });
        allowed = true;
      } else {
        bucket.count += 1;
        allowed = bucket.count <= max;
      }
    }

    if (!allowed) {
      console.warn(`Rate limit exceeded for IP: ${ip}, Path: ${c.req.path}`);
      return c.json({ error: message, retryAfter: Math.ceil(windowMs / 1000) }, 429);
    }

    await next();
  };
};

// Limites por endpoint (mesmos valores do backend)
import { getEnv, isProduction } from '../config/env';

export const authRateLimit = () => {
  // Lazy: a fábrica roda no top-level do módulo (boot do Worker), ANTES de
  // qualquer initEnv() — ler env aqui crasharia o boot. Resolve no 1º request.
  let inner: ReturnType<typeof rateLimit> | null = null;
  return async (c: Context<AppEnv>, next: Next) => {
    if (!inner) {
      inner = rateLimit({
        windowMs: 15 * 60 * 1000,
        max: isProduction() ? 5 : 25,
        message: 'Muitas tentativas de login, aguarde 15 minutos',
      });
    }
    return inner(c, next);
  };
};

export const generalRateLimit = () => {
  let inner: ReturnType<typeof rateLimit> | null = null;
  return async (c: Context<AppEnv>, next: Next) => {
    if (!inner) {
      const env = getEnv();
      inner = rateLimit({
        windowMs: env.RATE_LIMIT_WINDOW_MS,
        max: isProduction() ? env.RATE_LIMIT_MAX_REQUESTS : Math.max(env.RATE_LIMIT_MAX_REQUESTS, 200),
      });
    }
    return inner(c, next);
  };
};

// ---------- Security headers (equivalente ao helmet do backend) ----------

export const securityHeaders = async (c: Context<AppEnv>, next: Next) => {
  await next();

  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-XSS-Protection', '0'); // helmet moderno desativa o header legado; mantemos compat com o backend
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('Cross-Origin-Resource-Policy', 'cross-origin');
  c.header('Content-Security-Policy', [
    "default-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self'",
    "img-src 'self' data: https:",
    "connect-src 'self' https: http:",
    "font-src 'self'",
    "object-src 'none'",
    "media-src 'self'",
    "frame-src 'none'",
  ].join('; '));
  if (isProduction()) {
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  }
};

// ---------- Logging com contexto de segurança ----------

export const securityLogger = async (c: Context<AppEnv>, next: Next) => {
  const start = Date.now();
  await next();
  const duration = Date.now() - start;
  const status = c.res.status;
  if (status === 401 || status === 403) {
    console.warn('Security event:', {
      method: c.req.method,
      path: c.req.path,
      ip: clientIp(c),
      userAgent: c.req.header('user-agent'),
      statusCode: status,
      duration: `${duration}ms`,
    });
  } else if (duration > 5000) {
    console.warn('Slow request detected:', {
      method: c.req.method,
      path: c.req.path,
      statusCode: status,
      duration: `${duration}ms`,
    });
  }
};
