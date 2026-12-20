/**
 * PDV Master — Cloudflare Worker Entry Point
 * 
 * Arquitetura:
 * - Hono para roteamento
 * - D1 (SQLite) via env.DB
 * - Auth middleware (JWT + RBAC)
 * - Services: Inventory, CashRegister
 * - Queues: Fiscal, Sync, Reports
 * - R2: Assets, Backups
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { prettyJSON } from 'hono/pretty-json';
import { HTTPException } from 'hono/http-exception';
import { verify } from 'hono/jwt';
import { authMiddleware, requirePermission, requireAnyPermission, requireRole, generateTokens, refreshAccessToken, invalidateUserTokens } from './middleware/auth';
import type { AuthContext, AuthUser, JWTPayload } from './middleware/auth';
import { tenantMiddleware, getTenantId } from './middleware/tenant';
import type { AppMultiTenantContext } from './middleware/tenant';
import { InventoryService } from './services/inventory';
import { CashRegisterService } from './services/cashRegister';
import { hashPassword, verifyPassword } from './services/auth';
import { FiscalService } from './services/fiscalService';
import { createAcbrService } from './services/acbrService';
import {
  priceSale,
  SalePricingError,
  type RequestedSaleItem,
  type StockedProduct,
  type GlobalDiscount,
} from './services/salePricing';

// ============================================================================
// HELPERS GERAIS
// ============================================================================

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

const digitsOnly = (value: unknown) => String(value ?? '').replace(/\D/g, '');

const sha256Hex = async (text: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
};

const formatNcm = (value?: string | null): string | null => {
  if (!value) return null;
  const digits = String(value).replace(/\D/g, '');
  if (!digits) return null;
  return digits.length === 8 ? `${digits.slice(0, 4)}.${digits.slice(4, 6)}.${digits.slice(6, 8)}` : String(value).trim();
};

const formatCest = (value?: string | null): string | null => {
  if (!value) return null;
  const digits = String(value).replace(/\D/g, '');
  if (!digits) return null;
  return digits.length === 7 ? `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 7)}` : String(value).trim();
};

const PAYMENT_METHODS = ['CASH', 'PIX', 'CARD', 'CREDIT', 'DEBIT'] as const;

// ============================================================================
// PIX BR Code Generator (EMV standard with CRC16)
// ============================================================================

interface PixConfig {
  chave: string;           // Chave PIX (CPF, CNPJ, EMAIL, PHONE, RANDOM)
  merchantName: string;    // Nome do recebedor
  merchantCity: string;    // Cidade do recebedor
  postalCode?: string;     // CEP opcional
  mcc?: string;            // Merchant Category Code
}

const PIX_GUI = 'br.gov.bcb.pix';
const PIX_MCC_DEFAULT = '5411'; // Supermarkets

function crc16Modbus(data: string): string {
  let crc = 0xFFFF;
  for (let i = 0; i < data.length; i++) {
    crc ^= data.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      if (crc & 0x8000) crc = (crc << 1) ^ 0x1021;
      else crc <<= 1;
      crc &= 0xFFFF;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function buildTag(id: string, value: string): string {
  const len = value.length.toString().padStart(2, '0');
  return `${id}${len}${value}`;
}

function generatePixPayload(config: PixConfig, amount?: number, txId?: string): string {
  const payload: string[] = [];

  // 00 - Payload Format Indicator
  payload.push(buildTag('00', '01'));

  // 01 - Point of Initiation Method (12 = dynamic QR with amount)
  payload.push(buildTag('01', amount ? '12' : '11'));

  // 26 - Merchant Account Information (GUI + chave)
  let merchantInfo = buildTag('00', PIX_GUI);
  merchantInfo += buildTag('01', config.chave);
  if (txId) merchantInfo += buildTag('02', txId);
  payload.push(buildTag('26', merchantInfo));

  // 52 - Merchant Category Code
  payload.push(buildTag('52', config.mcc ?? PIX_MCC_DEFAULT));

  // 53 - Transaction Currency (986 = BRL)
  payload.push(buildTag('53', '986'));

  // 54 - Transaction Amount (if provided)
  if (amount) {
    payload.push(buildTag('54', amount.toFixed(2)));
  }

  // 58 - Country Code
  payload.push(buildTag('58', 'BR'));

  // 59 - Merchant Name (max 25 chars)
  const merchantName = config.merchantName.slice(0, 25);
  payload.push(buildTag('59', merchantName));

  // 60 - Merchant City (max 15 chars)
  const merchantCity = config.merchantCity.slice(0, 15);
  payload.push(buildTag('60', merchantCity));

  // 61 - Postal Code (optional)
  if (config.postalCode) {
    payload.push(buildTag('61', config.postalCode.slice(0, 10)));
  }

  // 62 - Additional Data Field Template (optional)
  // Could add reference label here

  const payloadWithoutCrc = payload.join('');
  const crc = crc16Modbus(payloadWithoutCrc + '6304');

  return payloadWithoutCrc + '6304' + crc;
}

function generatePixQrCode(config: PixConfig, amount?: number, txId?: string): string {
  return generatePixPayload(config, amount, txId);
}

// Rate limit de falhas de login por IP (KV com TTL; fail-open se KV falhar)
const LOGIN_RATE_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_RATE_MAX_ATTEMPTS = 20;

const getClientIp = (c: any): string =>
  (c.req.header('cf-connecting-ip') ||
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown').replace(/^::ffff:/, '');

type LoginFailureState = { count: number; resetAt: number };

async function readLoginFailures(env: Env, ip: string): Promise<LoginFailureState | null> {
  try {
    const raw = await env.RATE_LIMIT_KV.get(`login:fail:${ip}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LoginFailureState;
    if (!parsed || typeof parsed.count !== 'number' || typeof parsed.resetAt !== 'number') return null;
    if (parsed.resetAt <= Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function recordLoginFailure(env: Env, ip: string): Promise<void> {
  try {
    const current = await readLoginFailures(env, ip);
    const next: LoginFailureState = current
      ? { count: current.count + 1, resetAt: current.resetAt }
      : { count: 1, resetAt: Date.now() + LOGIN_RATE_WINDOW_MS };
    const ttl = Math.max(1, Math.ceil((next.resetAt - Date.now()) / 1000));
    await env.RATE_LIMIT_KV.put(`login:fail:${ip}`, JSON.stringify(next), { expirationTtl: ttl });
  } catch {
    // fail-open: indisponibilidade do KV não bloqueia login
  }
}

async function clearLoginFailures(env: Env, ip: string): Promise<void> {
  try {
    await env.RATE_LIMIT_KV.delete(`login:fail:${ip}`);
  } catch {
    // ignore
  }
}

// ============================================================================
// TIPOS DE AMBIENTE
// ============================================================================

interface Env {
  // D1
  DB: D1Database;           // Tenant data database (with tenant_id)
  MASTER_DB: D1Database;    // Master database (tenants, global_users, etc.)

  // R2
  ASSETS_BUCKET: R2Bucket;
  BACKUP_BUCKET: R2Bucket;

  // KV
  RATE_LIMIT_KV: KVNamespace;

  // Queues
  FISCAL_QUEUE: Queue;

  // Secrets / Vars
  JWT_SECRET: string;
  JWT_ISSUER: string;
  JWT_AUDIENCE: string;
  APP_ENV: string;
  APP_VERSION: string;
  LOG_LEVEL: string;
  NFC_E_CSC_TOKEN: string;
  NFC_E_CSC_ID: string;
  ACBR_HOST?: string;
  ACBR_PORT?: string;
  R2_PUBLIC_URL: string;
}

// Estende Hono com nossas variáveis de context
type AppContext = AuthContext & AppMultiTenantContext & {
  inventory: InventoryService;
  cashRegister: CashRegisterService;
};

// ============================================================================
// APP FACTORY
// ============================================================================

const app = new Hono<{ Bindings: Env; Variables: AppContext }>();

// Middlewares globais
app.use('*', logger());
app.use('*', prettyJSON());
app.use('*', cors({
  origin: [
    'https://app.pdv-master.com',
    'https://pdv-master.com',
    'https://pdv-master-admin.pages.dev',
    'http://localhost:5173',
    'http://localhost:3000'
  ],
  allowHeaders: ['Content-Type', 'Authorization'],
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  maxAge: 86400,
  credentials: true
}));

// Headers de segurança (equivalente aos headers do helmet usados no legado)
app.use('*', async (c, next) => {
  await next();
  const headers = c.res.headers;
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('X-XSS-Protection', '0');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
});

// Injeta services no context já com o tenant_id resolvido.
// IMPORTANTE: deve ser registrado DEPOIS do tenantMiddleware em cada sub-app autenticado.
const injectTenantServices = async (c: any, next: any) => {
  const tenantId = c.get('tenantId') || c.get('user')?.tenant_id || 'tenant-default-001';
  c.set('inventory', new InventoryService(c.env.DB, tenantId));
  c.set('cashRegister', new CashRegisterService(c.env.DB, tenantId));
  await next();
};

// Health check (sem auth)
app.get('/health', (c) => c.json({
  status: 'ok',
  version: c.env.APP_VERSION,
  env: c.env.APP_ENV,
  timestamp: new Date().toISOString()
}));

// API info (sem auth) — GET / e GET /api
const apiInfo = (c: any) => c.json({
  name: 'PDV Master API',
  version: c.env.APP_VERSION,
  env: c.env.APP_ENV,
  status: 'operational',
  timestamp: new Date().toISOString(),
  endpoints: {
    health: '/health',
    auth: '/api/auth/login',
    users: '/api/users',
    products: '/api/products',
    customers: '/api/customers',
    sales: '/api/sales',
    cash_register: '/api/cash-register',
    financial: '/api/financial',
    suppliers: '/api/suppliers',
    reports: '/api/reports',
    settings: '/api/settings',
    fiscal: '/api/fiscal/status',
    uploads: '/api/uploads',
  },
});
app.get('/', apiInfo);
app.get('/api', apiInfo);
app.get('/api/', apiInfo);

// Arquivos enviados (imagens, PDFs, certificados) armazenados no R2 ASSETS_BUCKET
app.get('/uploads/:filename', async (c) => {
  const filename = c.req.param('filename');
  if (!/^[A-Za-z0-9._-]+$/.test(filename)) {
    return c.json({ error: 'Nome de arquivo inválido' }, 400);
  }
  const object = await c.env.ASSETS_BUCKET.get(`uploads/${filename}`);
  if (!object) return c.json({ error: 'Arquivo não encontrado' }, 404);

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  if (!headers.get('Content-Type')) headers.set('Content-Type', 'application/octet-stream');
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  headers.set('ETag', object.httpEtag);
  return new Response(object.body, { headers });
});

// ============================================================================
// ROTAS PÚBLICAS (Auth opcional)
// ============================================================================

const publicRoutes = new Hono<{ Bindings: Env; Variables: Partial<AppContext> }>();
publicRoutes.get('/products/search', async (c) => {
  const q = c.req.query('q')?.trim();
  if (!q || q.length < 2) return c.json({ results: [] });

  // Rota pública legada (sem auth): escopo estrito no tenant padrão.
  const tenantId = 'tenant-default-001';

  // Busca FTS5
  const results = await c.env.DB.prepare(`
    SELECT p.id, p.code, p.name, p.price, p.stock, p.unit, p.image_url,
           snippet(products_fts, 1, '<mark>', '</mark>', '...', 32) as snippet
    FROM products_fts
    JOIN products p ON products_fts.rowid = p.rowid
    WHERE products_fts MATCH ? AND p.is_active = 1 AND p.tenant_id = ?
    ORDER BY rank
    LIMIT 20
  `).bind(q, tenantId).all();

  return c.json({ results: results.results });
});

app.route('/', publicRoutes);

// ============================================================================
// AUTH PÚBLICA (/api/auth/login, /api/auth/refresh)
// ============================================================================

const authPublic = new Hono<{ Bindings: Env }>();

function normalizeUser(row: any) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    is_active: Boolean(row.is_active),
    must_change_password: Boolean(row.must_change_password),
    token_version: Number(row.token_version ?? 0),
    is_global: Boolean(row.is_global),
    tenant_id: row.tenant_id ?? null,
  };
}

authPublic.post('/login', async (c) => {
  const ip = getClientIp(c);
  const failures = await readLoginFailures(c.env, ip);
  if (failures && failures.count >= LOGIN_RATE_MAX_ATTEMPTS) {
    const retryAfter = Math.max(1, Math.ceil((failures.resetAt - Date.now()) / 1000));
    return c.json(
      { error: 'Muitas tentativas de login. Tente novamente mais tarde.', retryAfter },
      429
    );
  }

  const body = await c.req.json().catch(() => ({}));
  const email = String(body.email ?? '').trim().toLowerCase();
  const password = String(body.password ?? '');

  if (!email || !password) {
    return c.json({ error: 'E-mail e senha são obrigatórios' }, 400);
  }

  // Tenta users primeiro
  let row: any = await c.env.DB.prepare(
    'SELECT id, name, email, password_hash, role, is_active, must_change_password, token_version, 0 as is_global FROM users WHERE lower(email) = ?'
  ).bind(email).first();

  let isGlobal = false;
  if (!row) {
    row = await c.env.DB.prepare(
      'SELECT id, name, email, password_hash, role, is_active, must_change_password, token_version, 1 as is_global FROM global_users WHERE lower(email) = ?'
    ).bind(email).first();
    isGlobal = !!row;
  }

  const ok = row ? await verifyPassword(password, row.password_hash) : false;
  if (!row || !ok) {
    await recordLoginFailure(c.env, ip);
    return c.json({ error: 'Credenciais inválidas' }, 401);
  }
  if (!row.is_active) {
    return c.json({ error: 'Usuário inativo' }, 403);
  }

  await clearLoginFailures(c.env, ip);

  const user: AuthUser = { ...normalizeUser(row), is_global: isGlobal };
  const tokens = await generateTokens(user, c.env);
  return c.json({ ...tokens, user });
});

authPublic.post('/refresh', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const refreshToken = String(body.refresh_token ?? '');
  if (!refreshToken) return c.json({ error: 'refresh_token ausente' }, 400);

  const tokens = await refreshAccessToken(refreshToken, c.env);
  if (!tokens) return c.json({ error: 'Refresh token inválido' }, 401);
  return c.json(tokens);
});

// Legacy compatibility endpoints
authPublic.get('/validate', async (c) => {
  const authHeader = c.req.header('Authorization');
  if (!authHeader?.startsWith('Bearer ')) return c.json({ valid: false }, 401);
  const token = authHeader.slice(7);
  try {
    const payload = await verify(token, c.env.JWT_SECRET, {
      alg: 'HS256', iss: c.env.JWT_ISSUER, aud: c.env.JWT_AUDIENCE
    }) as unknown as JWTPayload;
    let user = await c.env.DB.prepare('SELECT id, is_active, token_version FROM users WHERE id = ?')
      .bind(payload.sub).first();
    if (!user) {
      user = await c.env.DB.prepare('SELECT id, is_active, token_version FROM global_users WHERE id = ?')
        .bind(payload.sub).first();
    }
    if (!user || !user.is_active || user.token_version !== payload.token_version) {
      return c.json({ valid: false }, 401);
    }
    return c.json({ valid: true, user: normalizeUser(user) });
  } catch {
    return c.json({ valid: false }, 401);
  }
});

authPublic.post('/logout', async (c) => {
  const authHeader = c.req.header('Authorization');
  if (!authHeader?.startsWith('Bearer ')) return c.json({ success: true });
  const token = authHeader.slice(7);
  try {
    const payload = await verify(token, c.env.JWT_SECRET, {
      alg: 'HS256', iss: c.env.JWT_ISSUER, aud: c.env.JWT_AUDIENCE
    }) as unknown as JWTPayload;
    await invalidateUserTokens(payload.sub, c.env.DB);
  } catch {
    // Ignore invalid token
  }
  return c.json({ success: true });
});

app.route('/api/auth', authPublic);

// ============================================================================
// ROTAS AUTENTICADAS
// ============================================================================

const api = new Hono<{ Bindings: Env; Variables: AppContext }>();
api.use('*', authMiddleware);

// Multi-tenant middleware (resolve tenant do usuário autenticado)
api.use('*', tenantMiddleware);
api.use('*', injectTenantServices);

// Auditoria de mutações autenticadas (fire-and-forget em audit_logs)
const AUDIT_MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
api.use('*', async (c, next) => {
  const startedAt = Date.now();
  await next();

  const user = c.get('user');
  const method = c.req.method;
  if (!user || !AUDIT_MUTATION_METHODS.has(method)) return;

  const path = c.req.path;
  const durationMs = Date.now() - startedAt;
  const segments = path.replace(/^\/api\/?/, '').split('/').filter(Boolean);
  const resourceType = segments[0] ?? null;
  const resourceId = segments[1] ?? null;
  const ip = getClientIp(c) === 'unknown' ? null : getClientIp(c);
  const userAgent = c.req.header('user-agent') || null;
  const details = JSON.stringify({ path, method, status: c.res.status, durationMs });

  const logPromise = c.env.DB.prepare(`
    INSERT INTO audit_logs (id, user_id, user_role, action, resource_type, resource_id, details, ip_address, user_agent, timestamp, severity, tenant_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INFO', ?)
  `).bind(
    crypto.randomUUID(),
    user.id,
    user.role,
    `${method} ${path}`.slice(0, 120),
    resourceType,
    resourceId,
    details,
    ip,
    userAgent,
    new Date().toISOString(),
    c.get('tenantId') ?? null
  ).run().catch((error: unknown) => {
    console.error('Falha ao persistir audit_log:', error instanceof Error ? error.message : error);
  });

  try {
    c.executionCtx.waitUntil(logPromise);
  } catch {
    await logPromise;
  }
});

// ---- Auth / User ----
api.get('/auth/me', (c) => {
  const user = c.get('user');
  return c.json({ user: normalizeUser(user) });
});

api.post('/auth/logout', async (c) => {
  const user = c.get('user');
  await invalidateUserTokens(user.id, c.env.DB);
  return c.json({ success: true });
});

api.post('/auth/change-password', async (c) => {
  const user = c.get('user');
  const { current_password, new_password } = await c.req.json();

  if (!new_password || String(new_password).length < 6) {
    return c.json({ error: 'Nova senha deve ter pelo menos 6 caracteres' }, 400);
  }

  const row: any = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?')
    .bind(user.id).first();
  const ok = row ? await verifyPassword(String(current_password ?? ''), row.password_hash) : false;
  if (!ok) return c.json({ error: 'Senha atual incorreta' }, 400);

  const newHash = await hashPassword(String(new_password));
  await c.env.DB.prepare(
    `UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?`
  ).bind(newHash, new Date().toISOString(), user.id).run();
  await invalidateUserTokens(user.id, c.env.DB);

  return c.json({ success: true });
});

// ---- Users ----
api.get('/users', async (c) => {
  requirePermission(c, 'users:read');
  const tenantId = c.get('tenantId');
  const { limit = '50', offset = '0', search } = c.req.query();
  let query = 'SELECT id, name, email, role, is_active, must_change_password, token_version, created_at FROM users WHERE tenant_id = ?';
  const params: (string | number)[] = [tenantId];
  if (search) {
    query += ' AND (name LIKE ? OR email LIKE ?)';
    const term = `%${search}%`;
    params.push(term, term);
  }
  query += ' ORDER BY name LIMIT ? OFFSET ?';
  params.push(parseInt(limit), parseInt(offset));
  const rows = await c.env.DB.prepare(query).bind(...params).all();
  const countRow: any = await c.env.DB.prepare('SELECT COUNT(*) as total FROM users WHERE tenant_id = ?').bind(tenantId).first();
  return c.json({
    results: rows.results.map(normalizeUser),
    total: Number(countRow?.total ?? rows.results.length),
  });
});

api.post('/users', async (c) => {
  requirePermission(c, 'users:create');
  const data = await c.req.json();
  const name = String(data.name ?? '').trim();
  const email = String(data.email ?? '').trim().toLowerCase();
  const password = String(data.password ?? '');
  const role = String(data.role ?? 'CASHIER');

  if (!name || !email) return c.json({ error: 'Nome e e-mail são obrigatórios' }, 400);
  if (password.length < 6) return c.json({ error: 'Senha deve ter pelo menos 6 caracteres' }, 400);
  if (!['ADMIN', 'MANAGER', 'CASHIER'].includes(role)) return c.json({ error: 'Role inválido' }, 400);

  const exists: any = await c.env.DB.prepare('SELECT id FROM users WHERE lower(email) = ?').bind(email).first();
  if (exists) return c.json({ error: 'E-mail já cadastrado' }, 409);

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const passwordHash = await hashPassword(password);

  const tenantId = c.get('tenantId');
  const creatorId = c.get('user').is_global ? null : c.get('user').id;
  await c.env.DB.prepare(`
    INSERT INTO users (id, name, email, password_hash, role, is_active, must_change_password, token_version, created_at, updated_at, created_by, tenant_id)
    VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)
  `).bind(id, name, email, passwordHash, role, data.is_active === false ? 0 : 1, now, now, creatorId, tenantId).run();

  return c.json({ id }, 201);
});

api.patch('/users/:id', async (c) => {
  const current = c.get('user');
  const targetId = c.req.param('id');
  const isSelf = current.id === targetId;
  if (!isSelf) requirePermission(c, 'users:update');

  const data = await c.req.json();

  // Auto-edição só pode alterar dados básicos (nome/e-mail). Campos sensíveis
  // (role, is_active, must_change_password, password) exigem users:update.
  const touchesSensitiveFields =
    data.role !== undefined ||
    data.is_active !== undefined ||
    data.must_change_password !== undefined ||
    Boolean(data.password);
  if (isSelf && touchesSensitiveFields) {
    requirePermission(c, 'users:update');
  }

  if (data.role !== undefined && !['ADMIN', 'MANAGER', 'CASHIER'].includes(String(data.role))) {
    return c.json({ error: 'Role inválido' }, 400);
  }

  const fields: string[] = [];
  const values: (string | number)[] = [];

  if (data.name !== undefined) { fields.push('name = ?'); values.push(String(data.name)); }
  if (data.email !== undefined) { fields.push('email = ?'); values.push(String(data.email).trim().toLowerCase()); }
  if (data.role !== undefined) { fields.push('role = ?'); values.push(String(data.role)); }
  if (data.is_active !== undefined) { fields.push('is_active = ?'); values.push(data.is_active ? 1 : 0); }
  if (data.must_change_password !== undefined) { fields.push('must_change_password = ?'); values.push(data.must_change_password ? 1 : 0); }
  if (data.password) {
    if (String(data.password).length < 6) return c.json({ error: 'Senha deve ter pelo menos 6 caracteres' }, 400);
    fields.push('password_hash = ?');
    values.push(await hashPassword(String(data.password)));
    fields.push('token_version = token_version + 1');
  }

  if (fields.length === 0) return c.json({ success: true });

  fields.push('updated_at = ?');
  values.push(new Date().toISOString());
  values.push(targetId);
  values.push(c.get('tenantId'));

  await c.env.DB.prepare(`UPDATE users SET ${fields.join(', ')} WHERE id = ? AND tenant_id = ?`).bind(...values).run();
  return c.json({ success: true });
});

api.delete('/users/:id', async (c) => {
  requirePermission(c, 'users:delete');
  const targetId = c.req.param('id');
  if (targetId === c.get('user').id) return c.json({ error: 'Não é possível excluir o próprio usuário' }, 400);
  await c.env.DB.prepare('UPDATE users SET is_active = 0, updated_at = ? WHERE id = ? AND tenant_id = ?')
    .bind(new Date().toISOString(), targetId, c.get('tenantId')).run();
  return c.json({ success: true });
});

// ---- Admin Legacy (compat) ----
api.post('/admin/migrate', async (c) => {
  requireRole(c, 'ADMIN');
  // Placeholder - migrations are now handled via Wrangler
  return c.json({ success: true, message: 'Migrations gerenciadas via Wrangler CLI', applied: 0 });
});

api.post('/admin/seed', async (c) => {
  requireRole(c, 'ADMIN');
  // Placeholder - seeding done via migration scripts
  return c.json({ success: true, message: 'Seed não necessário - dados via migrations', seeded: 0 });
});

// ---- Products ----
api.get('/products', async (c) => {
  requirePermission(c, 'products:read');
  const tenantId = c.get('tenantId');
  const { limit = '50', offset = '0', active = '1', search } = c.req.query();
  
  let query = 'SELECT * FROM products WHERE tenant_id = ? AND is_active = ?';
  const params: (string | number)[] = [tenantId, parseInt(active)];
  
  if (search) {
    query += ' AND (name LIKE ? OR code LIKE ? OR description LIKE ?)';
    const term = `%${search}%`;
    params.push(term, term, term);
  }
  
  query += ' ORDER BY name LIMIT ? OFFSET ?';
  
  let countQuery = 'SELECT COUNT(*) as total FROM products WHERE tenant_id = ? AND is_active = ?';
  const countParams: (string | number)[] = [tenantId, parseInt(active)];
  if (search) {
    countQuery += ' AND (name LIKE ? OR code LIKE ? OR description LIKE ?)';
    const term = `%${search}%`;
    countParams.push(term, term, term);
  }

  params.push(parseInt(limit), parseInt(offset));
  
  const results = await c.env.DB.prepare(query).bind(...params).all();
  const countRow: any = await c.env.DB.prepare(countQuery).bind(...countParams).first();
  return c.json({ results: results.results, total: Number(countRow?.total ?? 0) });
});

// Export products CSV
api.get('/products/export', async (c) => {
  requirePermission(c, 'products:read');
  const tenantId = c.get('tenantId');
  const { active = '1', search } = c.req.query();
  
  let query = 'SELECT code, name, price, cost, stock, min_stock, ncm, cest, origin, tax_group, unit, barcode, description, is_active, image_url FROM products WHERE tenant_id = ? AND is_active = ?';
  const params: (string | number)[] = [tenantId, parseInt(active)];
  
  if (search) {
    query += ' AND (name LIKE ? OR code LIKE ? OR description LIKE ?)';
    const term = `%${search}%`;
    params.push(term, term, term);
  }
  
  query += ' ORDER BY name';
  
  const rows = await c.env.DB.prepare(query).bind(...params).all();
  
  const headers = ['code', 'name', 'price', 'cost', 'stock', 'min_stock', 'ncm', 'cest', 'origin', 'tax_group', 'unit', 'barcode', 'description', 'is_active', 'image_url'];
  const csv = [
    headers.join(','),
    ...rows.results.map((r: any) => headers.map(h => {
      const val = r[h] ?? '';
      return typeof val === 'string' && val.includes(',') ? `"${val}"` : val;
    }).join(','))
  ].join('\n');
  
  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="produtos.csv"',
    },
  });
});

api.get('/products/search', async (c) => {
  requirePermission(c, 'products:read');
  const tenantId = c.get('tenantId');
  const q = c.req.query('q')?.trim();
  if (!q) return c.json({ results: [] });

  // Leitura exata de código/barras (PDV) tem prioridade
  const exact = await c.env.DB.prepare(`
    SELECT id, code, name, price, stock, unit, barcode, image_url, NULL as snippet
    FROM products
    WHERE tenant_id = ? AND is_active = 1 AND (code = ? OR barcode = ?)
    ORDER BY name
    LIMIT 5
  `).bind(tenantId, q, q).all();
  if (exact.results.length > 0) return c.json({ results: exact.results });

  if (q.length < 2) return c.json({ results: [] });

  try {
    // Busca FTS5
    const results = await c.env.DB.prepare(`
      SELECT p.id, p.code, p.name, p.price, p.stock, p.unit, p.barcode, p.image_url,
             snippet(products_fts, 1, '<mark>', '</mark>', '...', 32) as snippet
      FROM products_fts
      JOIN products p ON products_fts.rowid = p.rowid
      WHERE products_fts MATCH ? AND p.is_active = 1 AND p.tenant_id = ?
      ORDER BY rank
      LIMIT 20
    `).bind(q, tenantId).all();
    return c.json({ results: results.results });
  } catch {
    // Fallback LIKE para consultas que o FTS5 não aceita (ex.: símbolos)
    const term = `%${q}%`;
    const results = await c.env.DB.prepare(`
      SELECT id, code, name, price, stock, unit, barcode, image_url, NULL as snippet
      FROM products
      WHERE tenant_id = ? AND is_active = 1 AND (name LIKE ? OR code LIKE ? OR barcode LIKE ? OR description LIKE ?)
      ORDER BY name
      LIMIT 20
    `).bind(tenantId, term, term, term, term).all();
    return c.json({ results: results.results });
  }
});

api.get('/products/low-stock', async (c) => {
  requirePermission(c, 'products:read');
  const products = await c.get('inventory').getLowStockProducts();
  return c.json({ products });
});

api.get('/products/:id', async (c) => {
  requirePermission(c, 'products:read');
  const product = await c.env.DB.prepare('SELECT * FROM products WHERE id = ? AND tenant_id = ?')
    .bind(c.req.param('id'), c.get('tenantId')).first();
  if (!product) throw new HTTPException(404, { message: 'Produto não encontrado' });
  return c.json(product);
});

const PRODUCT_ALLOWED_FIELDS = new Set([
  'code', 'name', 'price', 'cost', 'min_stock', 'ncm', 'cest', 'origin',
  'tax_group', 'unit', 'barcode', 'description', 'image_url', 'is_active'
]);

function validateProductInput(data: any, isUpdate = false): { ok: true; data: any } | { ok: false; error: string } {
  if (!isUpdate) {
    if (!data.code || String(data.code).trim().length === 0 || String(data.code).trim().length > 20) {
      return { ok: false, error: 'Código inválido (1 a 20 caracteres)' };
    }
    if (!data.name || String(data.name).trim().length === 0 || String(data.name).trim().length > 100) {
      return { ok: false, error: 'Nome inválido (1 a 100 caracteres)' };
    }
    if (data.price === undefined || !Number.isFinite(Number(data.price)) || Number(data.price) < 0) {
      return { ok: false, error: 'Preço inválido' };
    }
  }
  
  const num = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : Number(v));
  const cost = num(data.cost);
  const minStock = num(data.min_stock);
  
  if (cost !== undefined && (!Number.isFinite(cost) || cost < 0)) return { ok: false, error: 'Custo inválido' };
  if (minStock !== undefined && (!Number.isFinite(minStock) || minStock < 0)) return { ok: false, error: 'Estoque mínimo inválido' };
  
  const ncmRaw = data.ncm !== undefined && data.ncm !== null ? String(data.ncm).trim() : '';
  if (ncmRaw && ncmRaw.replace(/\D/g, '').length !== 8) return { ok: false, error: 'NCM inválido (informe 8 dígitos)' };
  
  const cestRaw = data.cest !== undefined && data.cest !== null ? String(data.cest).trim() : '';
  if (cestRaw && cestRaw.replace(/\D/g, '').length !== 7) return { ok: false, error: 'CEST inválido (informe 7 dígitos)' };
  
  return { ok: true, data };
}

api.post('/products', async (c) => {
  requirePermission(c, 'products:create');
  const data = await c.req.json();
  
  const validation = validateProductInput(data, false);
  if (!validation.ok) return c.json({ error: validation.error }, 400);
  
  // Bloquear stock direto - deve usar endpoints de movimentação
  if (data.stock !== undefined) {
    return c.json({ error: 'Não é permitido definir estoque diretamente. Use /products/:id/stock/sale|supply|adjustment' }, 400);
  }
  
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  
  const insertData: Record<string, any> = { id, tenant_id: c.get('tenantId'), created_at: now, updated_at: now, created_by: c.get('user').is_global ? null : c.get('user').id };
  for (const key of PRODUCT_ALLOWED_FIELDS) {
    if (data[key] !== undefined) insertData[key] = data[key];
  }
  // Defaults
  insertData.stock ??= 0;
  insertData.min_stock ??= 0;
  insertData.origin ??= '0';
  insertData.unit ??= 'UN';
  insertData.is_active = insertData.is_active ?? 1;
  
  const cols = Object.keys(insertData);
  await c.env.DB.prepare(
    `INSERT INTO products (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
  ).bind(...cols.map((col) => insertData[col])).run();
  
  return c.json({ id }, 201);
});

// ---- Importação CSV de produtos ----
interface ImportedProductInput {
  code: string;
  name: string;
  price?: number;
  cost?: number;
  stock?: number;
  minStock?: number;
  unit?: string;
  ncm?: string;
  cest?: string;
  origin?: string;
  taxGroup?: string;
  barcode?: string;
  description?: string;
  imageUrl?: string;
}

function validateImportedProducts(raw: unknown): { ok: true; products: ImportedProductInput[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, error: 'Nenhum produto informado' };
  if (raw.length > 1000) return { ok: false, error: 'Limite de 1000 produtos por importação excedido' };
  const products: ImportedProductInput[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item: any = raw[i] ?? {};
    const code = String(item.code ?? '').trim();
    const name = String(item.name ?? '').trim();
    if (!code || code.length > 20) return { ok: false, error: `Produto ${i + 1}: código inválido (1 a 20 caracteres)` };
    if (!name || name.length > 100) return { ok: false, error: `Produto ${i + 1}: nome inválido (1 a 100 caracteres)` };
    const num = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : Number(v));
    const price = num(item.price);
    const cost = num(item.cost);
    const stock = num(item.stock);
    const minStock = num(item.minStock ?? item.min_stock);
    if (price !== undefined && (!Number.isFinite(price) || price < 0)) return { ok: false, error: `Produto ${code}: preço inválido` };
    if (cost !== undefined && (!Number.isFinite(cost) || cost < 0)) return { ok: false, error: `Produto ${code}: custo inválido` };
    if (stock !== undefined && (!Number.isFinite(stock) || stock < 0)) return { ok: false, error: `Produto ${code}: estoque inválido` };
    if (minStock !== undefined && (!Number.isFinite(minStock) || minStock < 0)) return { ok: false, error: `Produto ${code}: estoque mínimo inválido` };
    const ncmRaw = item.ncm !== undefined && item.ncm !== null ? String(item.ncm).trim() : '';
    if (ncmRaw && ncmRaw.replace(/\D/g, '').length !== 8) return { ok: false, error: `Produto ${code}: NCM inválido (informe 8 dígitos)` };
    const cestRaw = item.cest !== undefined && item.cest !== null ? String(item.cest).trim() : '';
    if (cestRaw && cestRaw.replace(/\D/g, '').length !== 7) return { ok: false, error: `Produto ${code}: CEST inválido (informe 7 dígitos)` };
    products.push({
      code,
      name,
      price,
      cost,
      stock,
      minStock,
      unit: item.unit !== undefined && item.unit !== null && String(item.unit).trim() ? String(item.unit).trim().slice(0, 10) : undefined,
      ncm: item.ncm !== undefined && item.ncm !== null ? String(item.ncm) : undefined,
      cest: item.cest !== undefined && item.cest !== null ? String(item.cest) : undefined,
      origin: item.origin !== undefined && item.origin !== null ? String(item.origin) : undefined,
      taxGroup: item.taxGroup ?? item.tax_group ?? undefined,
      barcode: item.barcode !== undefined && item.barcode !== null ? String(item.barcode) : undefined,
      description: item.description !== undefined && item.description !== null ? String(item.description) : undefined,
      imageUrl: item.imageUrl ?? item.image_url ?? undefined,
    });
  }
  return { ok: true, products };
}

api.post('/products/import', async (c) => {
  requirePermission(c, 'products:create');
  const body = await c.req.json().catch(() => ({}));
  const parsed = validateImportedProducts((body as any)?.products);
  if (!parsed.ok) return c.json({ error: `Dados de importação inválidos: ${parsed.error}` }, 400);

  const products = [...parsed.products].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  if (new Set(products.map((p) => p.code)).size !== products.length) {
    return c.json({ error: 'O arquivo contém códigos de produto duplicados.' }, 400);
  }

  const tenantId = c.get('tenantId');
  const userId = c.get('user').id;
  const now = new Date().toISOString();

  // Busca produtos existentes (em blocos) para decidir insert/update e ajuste de estoque
  const existingByCode = new Map<string, any>();
  for (let i = 0; i < products.length; i += 80) {
    const chunk = products.slice(i, i + 80).map((p) => p.code);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = await c.env.DB.prepare(`SELECT * FROM products WHERE tenant_id = ? AND code IN (${placeholders})`)
      .bind(tenantId, ...chunk).all();
    for (const row of rows.results as any[]) existingByCode.set(String(row.code), row);
  }

  const statements: D1PreparedStatement[] = [];
  for (const p of products) {
    const existing = existingByCode.get(p.code);
    const origin = ['0', '1', '2'].includes(String(p.origin ?? '')) ? String(p.origin) : undefined;
    const taxGroup = ['A', 'B', 'C'].includes(String(p.taxGroup ?? '')) ? String(p.taxGroup) : undefined;
    const ncm = formatNcm(p.ncm);
    const cest = formatCest(p.cest);

    if (!existing) {
      const productId = crypto.randomUUID();
      statements.push(c.env.DB.prepare(`
        INSERT INTO products (id, tenant_id, code, name, price, cost, stock, min_stock, unit, ncm, cest, origin, tax_group, barcode, description, image_url, is_active, created_at, updated_at, created_by)
        VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
      `).bind(
        productId, tenantId, p.code, p.name, p.price ?? 0, p.cost ?? 0, p.minStock ?? 0,
        p.unit ?? 'UN', ncm, cest, origin ?? '0', taxGroup ?? 'A',
        p.barcode ?? null, p.description ?? null, p.imageUrl ?? null,
        now, now, userId
      ));
      if (p.stock !== undefined && p.stock !== 0) {
        statements.push(c.env.DB.prepare(`
          INSERT INTO kardex (id, tenant_id, product_id, type, quantity, balance_after, description, operator_id, date, created_at)
          VALUES (?, ?, ?, 'ADJUSTMENT', ?, ?, 'Ajuste por importação CSV', ?, ?, ?)
        `).bind(crypto.randomUUID(), tenantId, productId, p.stock, p.stock, userId, now, now));
      }
    } else {
      statements.push(c.env.DB.prepare(`
        UPDATE products SET
          name = ?, price = ?, cost = ?, min_stock = ?, unit = ?, ncm = ?, cest = ?,
          origin = ?, tax_group = ?, barcode = ?, description = ?, image_url = ?, updated_at = ?
        WHERE id = ? AND tenant_id = ?
      `).bind(
        p.name,
        p.price !== undefined ? p.price : existing.price,
        p.cost !== undefined ? p.cost : existing.cost,
        p.minStock !== undefined ? p.minStock : existing.min_stock,
        p.unit !== undefined ? p.unit : existing.unit,
        ncm ?? existing.ncm,
        cest ?? existing.cest,
        origin ?? existing.origin,
        taxGroup ?? existing.tax_group,
        p.barcode !== undefined ? p.barcode : existing.barcode,
        p.description !== undefined ? p.description : existing.description,
        p.imageUrl !== undefined ? p.imageUrl : existing.image_url,
        now,
        existing.id,
        tenantId
      ));
      if (p.stock !== undefined && Number(existing.stock) !== p.stock) {
        const delta = round2(p.stock - Number(existing.stock));
        statements.push(c.env.DB.prepare(`
          INSERT INTO kardex (id, tenant_id, product_id, type, quantity, balance_after, description, operator_id, date, created_at)
          VALUES (?, ?, ?, 'ADJUSTMENT', ?, ?, 'Ajuste por importação CSV', ?, ?, ?)
        `).bind(crypto.randomUUID(), tenantId, existing.id, delta, p.stock, userId, now, now));
      }
    }
  }

  try {
    await c.env.DB.batch(statements);
    return c.json({ imported: products.length });
  } catch (error) {
    console.error('Importação CSV rejeitada:', error);
    return c.json({ error: 'O lote não foi gravado. Confira os dados e tente novamente.' }, 400);
  }
});

// ---- Entrada de produtos por NF-e ----
api.post('/products/invoice-entry', async (c) => {
  requirePermission(c, 'products:create');
  const body: any = await c.req.json().catch(() => ({}));

  const accessKey = digitsOnly(body?.accessKey);
  if (!/^\d{44}$/.test(accessKey)) {
    return c.json({ error: 'NF-e inválida (accessKey): informe a chave de acesso com 44 dígitos' }, 400);
  }
  const supplier = body?.supplier ?? {};
  const supplierName = String(supplier.name ?? '').trim();
  const supplierDoc = digitsOnly(supplier.document);
  if (!supplierName || supplierName.length > 200) {
    return c.json({ error: 'NF-e inválida (supplier.name): nome do fornecedor é obrigatório' }, 400);
  }
  if (!/^\d{14}$/.test(supplierDoc)) {
    return c.json({ error: 'NF-e inválida (supplier.document): informe o CNPJ do fornecedor (14 dígitos)' }, 400);
  }

  const parsedProducts = validateImportedProducts(body?.products);
  if (!parsedProducts.ok) return c.json({ error: `NF-e inválida (products): ${parsedProducts.error}` }, 400);
  const invoiceProducts: Array<ImportedProductInput & { quantity: number }> = [];
  for (let i = 0; i < parsedProducts.products.length; i++) {
    const base = parsedProducts.products[i];
    if (!base) continue;
    const quantity = Number(body?.products?.[i]?.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      return c.json({ error: `NF-e inválida (products.${i}.quantity): quantidade deve ser maior que zero` }, 400);
    }
    invoiceProducts.push({ ...base, quantity });
  }

  const tenantId = c.get('tenantId');
  const userId = c.get('user').id;
  const now = new Date().toISOString();

  // Idempotência: uma NF-e (accessKey) só pode gerar entradas SUPPLY uma vez
  const prior: any = await c.env.DB.prepare(
    "SELECT id FROM kardex WHERE tenant_id = ? AND reference_doc = ? AND type = 'SUPPLY' LIMIT 1"
  ).bind(tenantId, accessKey).first();
  if (prior) return c.json({ error: 'Esta NF-e já foi importada.' }, 409);

  // Fornecedor (upsert por documento)
  const existingSupplier: any = await c.env.DB.prepare(
    'SELECT id, is_active FROM suppliers WHERE tenant_id = ? AND document = ?'
  ).bind(tenantId, supplierDoc).first();
  if (existingSupplier && !existingSupplier.is_active) {
    return c.json({ error: 'O fornecedor precisa estar ativo para importar a nota.' }, 409);
  }

  // Produtos existentes por código
  const sorted = [...invoiceProducts].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  const existingByCode = new Map<string, any>();
  for (let i = 0; i < sorted.length; i += 80) {
    const chunk = sorted.slice(i, i + 80).map((p) => p.code);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = await c.env.DB.prepare(`SELECT * FROM products WHERE tenant_id = ? AND code IN (${placeholders})`)
      .bind(tenantId, ...chunk).all();
    for (const row of rows.results as any[]) existingByCode.set(String(row.code), row);
  }
  for (const p of sorted) {
    const existing = existingByCode.get(p.code);
    if (existing && !existing.is_active) {
      return c.json({ error: `Produto inativo: ${p.code}.` }, 400);
    }
  }

  const statements: D1PreparedStatement[] = [];

  if (existingSupplier) {
    statements.push(c.env.DB.prepare('UPDATE suppliers SET name = ?, updated_at = ? WHERE id = ? AND tenant_id = ?')
      .bind(supplierName, now, existingSupplier.id, tenantId));
  } else {
    statements.push(c.env.DB.prepare(`
      INSERT INTO suppliers (id, tenant_id, name, document, email, phone, address, is_active, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    `).bind(
      crypto.randomUUID(), tenantId, supplierName, supplierDoc,
      supplier.email || null, supplier.phone || null, supplier.address || null,
      userId, now, now
    ));
  }

  for (const p of sorted) {
    const existing = existingByCode.get(p.code);
    const ncm = formatNcm(p.ncm);
    if (!existing) {
      statements.push(c.env.DB.prepare(`
        INSERT INTO products (id, tenant_id, code, name, price, cost, stock, min_stock, unit, ncm, origin, tax_group, is_active, created_at, updated_at, created_by)
        VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?, '0', 'A', 1, ?, ?, ?)
      `).bind(
        crypto.randomUUID(), tenantId, p.code, p.name,
        p.price !== undefined ? p.price : round2((p.cost ?? 0) * 1.5),
        p.cost ?? 0,
        p.unit && p.unit.trim() ? p.unit.trim().toUpperCase().slice(0, 10) : 'UN',
        ncm, now, now, userId
      ));
    } else {
      statements.push(c.env.DB.prepare(
        'UPDATE products SET cost = ?, ncm = ?, updated_at = ? WHERE id = ? AND tenant_id = ?'
      ).bind(p.cost !== undefined ? p.cost : existing.cost, ncm ?? existing.ncm, now, existing.id, tenantId));
    }
    // O trigger trigger_kardex_stock_update aplica balance_after em products.stock
    statements.push(c.env.DB.prepare(`
      INSERT INTO kardex (id, tenant_id, product_id, type, quantity, balance_after, reference_doc, description, operator_id, date, created_at)
      SELECT ?, tenant_id, id, 'SUPPLY', ?, stock + ?, ?, 'Entrada por NF-e', ?, ?, ?
      FROM products WHERE tenant_id = ? AND code = ?
    `).bind(crypto.randomUUID(), p.quantity, p.quantity, accessKey, userId, now, now, tenantId, p.code));
  }

  try {
    await c.env.DB.batch(statements);
    return c.json({ imported: sorted.length }, 201);
  } catch (error) {
    console.error('Falha ao registrar entrada de NF-e:', error);
    return c.json({ error: 'A entrada não foi gravada. Confira o fornecedor e os itens da nota.' }, 400);
  }
});

api.patch('/products/:id', async (c) => {
  requirePermission(c, 'products:update');
  const data = await c.req.json();
  
  // Bloquear stock direto
  if (data.stock !== undefined) {
    return c.json({ error: 'Não é permitido definir estoque diretamente. Use /products/:id/stock/sale|supply|adjustment' }, 400);
  }
  
  const validation = validateProductInput(data, true);
  if (!validation.ok) return c.json({ error: validation.error }, 400);
  
  const now = new Date().toISOString();
  const fields: string[] = [];
  const values: (string | number)[] = [];
  
  for (const [key, val] of Object.entries(data)) {
    if (PRODUCT_ALLOWED_FIELDS.has(key)) {
      fields.push(`${key} = ?`);
      values.push(val as string | number);
    }
  }
  if (fields.length === 0) return c.json({ success: true });
  
  fields.push('updated_at = ?');
  values.push(now);
  values.push(c.req.param('id'));
  values.push(c.get('tenantId'));
  
  await c.env.DB.prepare(`UPDATE products SET ${fields.join(', ')} WHERE id = ? AND tenant_id = ?`).bind(...values).run();
  return c.json({ success: true });
});

api.delete('/products/:id', async (c) => {
  requirePermission(c, 'products:delete');
  await c.env.DB.prepare('UPDATE products SET is_active = 0, updated_at = ? WHERE id = ? AND tenant_id = ?')
    .bind(new Date().toISOString(), c.req.param('id'), c.get('tenantId')).run();
  return c.json({ success: true });
});

// ---- Stock Movements ----
api.post('/products/:id/stock/sale', async (c) => {
  requirePermission(c, 'products:stock');
  const { quantity, sale_id, register_id, description } = await c.req.json();
  const result = await c.get('inventory').recordSale(
    c.req.param('id'), quantity, sale_id, c.get('user').id, register_id, description
  );
  return c.json(result);
});

api.post('/products/:id/stock/supply', async (c) => {
  requirePermission(c, 'products:stock');
  const { quantity, register_id, reference_doc, description } = await c.req.json();
  const result = await c.get('inventory').recordSupply(
    c.req.param('id'), quantity, c.get('user').id, register_id, reference_doc, description
  );
  return c.json(result);
});

api.post('/products/:id/stock/adjustment', async (c) => {
  requirePermission(c, 'products:stock');
  const { new_stock, description } = await c.req.json();
  const result = await c.get('inventory').recordAdjustment(
    c.req.param('id'), new_stock, c.get('user').id, description
  );
  return c.json(result);
});

// ---- Uploads (R2) ----
const UPLOAD_MAX_SIZE = 5 * 1024 * 1024; // 5MB
const UPLOAD_ALLOWED_EXTENSIONS = new Set(['jpeg', 'jpg', 'png', 'webp', 'pdf', 'pfx', 'p12']);
const UPLOAD_ALLOWED_MIME_RE = /^(image\/(jpeg|png|webp)|application\/(pdf|pfx|x-pkcs12|pkcs12|octet-stream)|)$/;

api.post('/uploads', async (c) => {
  requirePermission(c, 'products:update');
  try {
    const contentType = c.req.header('content-type') || '';
    if (!contentType.includes('multipart/form-data')) {
      return c.json({ error: 'Envie o arquivo como multipart/form-data (campo "file")' }, 400);
    }
    const formData = await c.req.formData();
    const file = formData.get('file');
    if (!file || typeof file === 'string') {
      return c.json({ error: 'Nenhum arquivo enviado' }, 400);
    }
    const f = file as File;
    const dot = f.name.lastIndexOf('.');
    const ext = dot >= 0 ? f.name.slice(dot + 1).toLowerCase() : '';
    if (!UPLOAD_ALLOWED_EXTENSIONS.has(ext) || !UPLOAD_ALLOWED_MIME_RE.test(f.type)) {
      return c.json({ error: 'Apenas imagens, PDFs e certificados são permitidos!' }, 400);
    }
    if (f.size > UPLOAD_MAX_SIZE) {
      return c.json({ error: 'Arquivo muito grande (limite de 5MB)' }, 400);
    }
    const filename = `file-${Date.now()}-${Math.round(Math.random() * 1e9)}.${ext}`;
    await c.env.ASSETS_BUCKET.put(`uploads/${filename}`, await f.arrayBuffer(), {
      httpMetadata: { contentType: f.type || 'application/octet-stream' },
    });
    const fileUrl = `/uploads/${filename}`;
    const origin = new URL(c.req.url).origin;
    return c.json({
      message: 'Arquivo enviado com sucesso',
      filename,
      path: fileUrl,
      url: `${origin}${fileUrl}`,
    });
  } catch (error: any) {
    console.error('Upload error:', error);
    return c.json({ error: error?.message || 'Erro ao processar upload' }, 500);
  }
});

// ---- Cash Register ----
api.post('/cash-register/open', async (c) => {
  requirePermission(c, 'cash_register:open');
  const { opening_balance, description } = await c.req.json();
  const result = await c.get('cashRegister').openRegister(c.get('user').id, opening_balance, description);
  return c.json(result);
});

api.get('/cash-register/current', async (c) => {
  requirePermission(c, 'cash_register:read');
  const register = await c.get('cashRegister').getOpenRegisterByOperator(c.get('user').id);
  if (!register) return c.json({ register: null });
  return c.json({ register });
});

api.post('/cash-register/transaction', async (c) => {
  requireAnyPermission(c, ['cash_register:supply', 'cash_register:bleed']);
  const { type, amount, description, reference_id } = await c.req.json();
  const register = await c.get('cashRegister').getOpenRegisterByOperator(c.get('user').id);
  if (!register) throw new HTTPException(400, { message: 'Nenhum caixa aberto' });
  
  const result = await c.get('cashRegister').recordTransaction({
    register_id: register.id,
    type,
    amount,
    description,
    reference_id,
    operator_id: c.get('user').id
  });
  return c.json(result);
});

api.post('/cash-register/close', async (c) => {
  requirePermission(c, 'cash_register:close');
  const { user_counted, description } = await c.req.json();
  const register = await c.get('cashRegister').getOpenRegisterByOperator(c.get('user').id);
  if (!register) throw new HTTPException(400, { message: 'Nenhum caixa aberto' });
  
  const result = await c.get('cashRegister').closeRegister(register.id, c.get('user').id, user_counted, description);
  return c.json(result);
});

api.get('/cash-register/:id/transactions', async (c) => {
  requirePermission(c, 'cash_register:read');
  const { limit = '50', offset = '0', type } = c.req.query();
  const transactions = await c.get('cashRegister').getTransactions(c.req.param('id'), {
    limit: parseInt(limit), offset: parseInt(offset), type: type as any
  });
  return c.json(transactions);
});

api.get('/cash-register/:id/summary', async (c) => {
  requirePermission(c, 'cash_register:read');
  const summary = await c.get('cashRegister').getRegisterSummary(c.req.param('id'));
  if (!summary) return c.json({ error: 'Caixa não encontrado' }, 404);
  return c.json(summary);
});

api.get('/cash-register/:id/validate', async (c) => {
  requirePermission(c, 'cash_register:read');
  const validation = await c.get('cashRegister').validateRegisterIntegrity(c.req.param('id'));
  return c.json(validation);
});

// ---- Admin Cash Register endpoints ----
// List closed registers (admin)
api.get('/cash-register/closed', async (c) => {
  requireRole(c, 'ADMIN');
  const { limit = '50', offset = '0' } = c.req.query();
  const safeLimit = Math.min(Math.max(parseInt(limit) || 50, 1), 200);
  const safeOffset = Math.max(parseInt(offset) || 0, 0);

  const tenantId = c.get('tenantId');
  const rows = await c.env.DB.prepare(`
    SELECT cr.*, u.name as operator_name
    FROM cash_registers cr
    LEFT JOIN users u ON cr.operator_id = u.id
    WHERE cr.tenant_id = ? AND cr.status = 'CLOSED'
    ORDER BY cr.closed_at DESC
    LIMIT ? OFFSET ?
  `).bind(tenantId, safeLimit, safeOffset).all();

  const countRow: any = await c.env.DB.prepare(`
    SELECT COUNT(*) as total FROM cash_registers WHERE tenant_id = ? AND status = 'CLOSED'
  `).bind(tenantId).first();

  return c.json({ results: rows.results, total: Number(countRow?.total ?? 0) });
});

// List open registers (admin)
api.get('/cash-register/open', async (c) => {
  requireRole(c, 'ADMIN');
  const { limit = '50', offset = '0' } = c.req.query();
  const safeLimit = Math.min(Math.max(parseInt(limit) || 50, 1), 200);
  const safeOffset = Math.max(parseInt(offset) || 0, 0);

  const tenantId = c.get('tenantId');
  const rows = await c.env.DB.prepare(`
    SELECT cr.*, u.name as operator_name
    FROM cash_registers cr
    LEFT JOIN users u ON cr.operator_id = u.id
    WHERE cr.tenant_id = ? AND cr.status = 'OPEN'
    ORDER BY cr.opened_at DESC
    LIMIT ? OFFSET ?
  `).bind(tenantId, safeLimit, safeOffset).all();

  const countRow: any = await c.env.DB.prepare(`
    SELECT COUNT(*) as total FROM cash_registers WHERE tenant_id = ? AND status = 'OPEN'
  `).bind(tenantId).first();

  return c.json({ results: rows.results, total: Number(countRow?.total ?? 0) });
});

// List all transactions across registers (admin)
api.get('/cash-register/transactions', async (c) => {
  requireRole(c, 'ADMIN');
  const { limit = '50', offset = '0', type, register_id } = c.req.query();
  const safeLimit = Math.min(Math.max(parseInt(limit) || 50, 1), 200);
  const safeOffset = Math.max(parseInt(offset) || 0, 0);

  const tenantId = c.get('tenantId');
  let where = 'WHERE ct.tenant_id = ?';
  const params: (string | number)[] = [tenantId];
  if (type) { where += ' AND ct.type = ?'; params.push(type); }
  if (register_id) { where += ' AND ct.register_id = ?'; params.push(register_id); }

  const rows = await c.env.DB.prepare(`
    SELECT ct.*, cr.status as register_status, u.name as operator_name
    FROM cash_transactions ct
    LEFT JOIN cash_registers cr ON ct.register_id = cr.id
    LEFT JOIN users u ON ct.operator_id = u.id
    ${where}
    ORDER BY ct.date DESC
    LIMIT ? OFFSET ?
  `).bind(...params, safeLimit, safeOffset).all();

  const countRow: any = await c.env.DB.prepare(`
    SELECT COUNT(*) as total FROM cash_transactions ct ${where}
  `).bind(...params).first();

  return c.json({ results: rows.results, total: Number(countRow?.total ?? 0) });
});

// Force close register (admin)
api.post('/cash-register/:id/force-close', async (c) => {
  requireRole(c, 'ADMIN');
  const registerId = c.req.param('id');
  const { user_counted = 0, description = 'Fechamento forçado pelo administrador' } = await c.req.json();

  const register: any = await c.env.DB.prepare('SELECT * FROM cash_registers WHERE id = ? AND tenant_id = ?')
    .bind(registerId, c.get('tenantId')).first();

  if (!register) return c.json({ error: 'Caixa não encontrado' }, 404);
  if (register.status === 'CLOSED') return c.json({ error: 'Caixa já está fechado' }, 400);

  const result = await c.get('cashRegister').closeRegister(registerId, c.get('user').id, user_counted, description);
  return c.json({ ...result, forced: true });
});

// ---- Sales ----
api.get('/sales', async (c) => {
  requirePermission(c, 'sales:read');
  const { limit = '50', offset = '0', date_from, date_to, operator_id, customer_id, payment_method, status } = c.req.query();

  const where: string[] = ['s.tenant_id = ?'];
  const params: (string | number)[] = [c.get('tenantId')];

  if (date_from) { where.push('date(s.date) >= date(?)'); params.push(date_from); }
  if (date_to) { where.push('date(s.date) <= date(?)'); params.push(date_to); }
  if (operator_id) { where.push('s.operator_id = ?'); params.push(operator_id); }
  if (customer_id) { where.push('s.customer_id = ?'); params.push(customer_id); }
  if (payment_method) { where.push('s.payment_method = ?'); params.push(payment_method); }
  if (status === 'cancelled') where.push('s.is_cancelled = 1');
  if (status === 'active') where.push('s.is_cancelled = 0');

  const whereSql = `WHERE ${where.join(' AND ')}`;
  const safeLimit = Math.min(Math.max(parseInt(limit) || 50, 1), 200);
  const safeOffset = Math.max(parseInt(offset) || 0, 0);

  const results = await c.env.DB.prepare(`
    SELECT s.id, s.date, s.total, s.subtotal, s.discount, s.payment_method,
           s.fiscal_status, s.is_cancelled, s.cancellation_reason, s.access_key,
           s.customer_id, s.operator_id, s.register_id, s.notes,
           u.name AS operator_name,
           c.name AS customer_name,
           (SELECT COUNT(*) FROM sale_items si WHERE si.sale_id = s.id) AS item_count
    FROM sales s
    LEFT JOIN users u ON u.id = s.operator_id
    LEFT JOIN customers c ON c.id = s.customer_id
    ${whereSql}
    ORDER BY s.date DESC
    LIMIT ? OFFSET ?
  `).bind(...params, safeLimit, safeOffset).all();

  const countRow: any = await c.env.DB.prepare(`SELECT COUNT(*) AS total FROM sales s ${whereSql}`)
    .bind(...params).first();

  return c.json({ results: results.results, total: Number(countRow?.total ?? 0) });
});

// Analytics de vendas (antes de /sales/:id para não colidir com o parâmetro)
api.get('/sales/analytics/summary', async (c) => {
  requirePermission(c, 'reports:read');
  const startDate = c.req.query('startDate') || c.req.query('date_from');
  const endDate = c.req.query('endDate') || c.req.query('date_to');

  const filters: string[] = ['s.tenant_id = ?'];
  const params: (string | number)[] = [c.get('tenantId')];
  if (startDate) { filters.push('date(s.date) >= date(?)'); params.push(startDate); }
  if (endDate) { filters.push('date(s.date) <= date(?)'); params.push(endDate); }
  const whereSql = ` AND ${filters.join(' AND ')}`;

  const summary: any = await c.env.DB.prepare(`
    SELECT
      COUNT(*) AS total_sales,
      SUM(s.total) AS total_revenue,
      AVG(s.total) AS average_sale,
      MIN(s.total) AS min_sale,
      MAX(s.total) AS max_sale,
      COUNT(CASE WHEN s.payment_method = 'CASH' THEN 1 END) AS cash_sales,
      COUNT(CASE WHEN s.payment_method = 'PIX' THEN 1 END) AS pix_sales,
      COUNT(CASE WHEN s.payment_method = 'CARD' THEN 1 END) AS card_sales,
      COUNT(CASE WHEN s.payment_method = 'CREDIT' THEN 1 END) AS credit_sales,
      COUNT(CASE WHEN s.payment_method = 'DEBIT' THEN 1 END) AS debit_sales
    FROM sales s
    WHERE s.is_cancelled = 0${whereSql}
  `).bind(...params).first();

  const topProducts = await c.env.DB.prepare(`
    SELECT p.name, p.code, SUM(si.quantity) AS total_quantity, SUM(si.total) AS total_revenue
    FROM sale_items si
    JOIN sales s ON si.sale_id = s.id
    JOIN products p ON si.product_id = p.id
    WHERE s.is_cancelled = 0${whereSql}
    GROUP BY p.id, p.name, p.code
    ORDER BY total_quantity DESC
    LIMIT 10
  `).bind(...params).all();

  return c.json({
    summary: {
      totalSales: Number(summary?.total_sales ?? 0),
      totalRevenue: Number(summary?.total_revenue ?? 0),
      averageSale: Number(summary?.average_sale ?? 0),
      minSale: Number(summary?.min_sale ?? 0),
      maxSale: Number(summary?.max_sale ?? 0),
      paymentMethods: {
        cash: Number(summary?.cash_sales ?? 0),
        pix: Number(summary?.pix_sales ?? 0),
        card: Number(summary?.card_sales ?? 0),
        credit: Number(summary?.credit_sales ?? 0),
        debit: Number(summary?.debit_sales ?? 0),
      },
    },
    topProducts: (topProducts.results as any[]).map((p) => ({
      ...p,
      total_quantity: Number(p.total_quantity),
      total_revenue: Number(p.total_revenue),
    })),
    filters: { startDate, endDate },
  });
});

// Resumo do dia (hoje)
api.get('/sales/daily/summary', async (c) => {
  requirePermission(c, 'reports:read');

  const tenantId = c.get('tenantId');
  const summary: any = await c.env.DB.prepare(`
    SELECT
      COUNT(*) AS total_sales,
      SUM(total) AS total_revenue,
      SUM(CASE WHEN payment_method = 'CASH' THEN total ELSE 0 END) AS cash_revenue,
      SUM(CASE WHEN payment_method = 'PIX' THEN total ELSE 0 END) AS pix_revenue,
      SUM(CASE WHEN payment_method = 'CARD' THEN total ELSE 0 END) AS card_revenue,
      SUM(CASE WHEN payment_method = 'CREDIT' THEN total ELSE 0 END) AS credit_revenue,
      SUM(CASE WHEN payment_method = 'DEBIT' THEN total ELSE 0 END) AS debit_revenue
    FROM sales
    WHERE tenant_id = ? AND is_cancelled = 0 AND date(date) = date('now')
  `).bind(tenantId).first();

  const recentSales = await c.env.DB.prepare(`
    SELECT s.id, s.total, s.payment_method, s.date,
           (SELECT COUNT(*) FROM sale_items si WHERE si.sale_id = s.id) AS item_count
    FROM sales s
    WHERE s.tenant_id = ? AND s.is_cancelled = 0 AND date(s.date) = date('now')
    ORDER BY s.date DESC
    LIMIT 20
  `).bind(tenantId).all();

  return c.json({
    summary: {
      totalSales: Number(summary?.total_sales ?? 0),
      totalRevenue: Number(summary?.total_revenue ?? 0),
      cashRevenue: Number(summary?.cash_revenue ?? 0),
      pixRevenue: Number(summary?.pix_revenue ?? 0),
      cardRevenue: Number(summary?.card_revenue ?? 0),
      creditRevenue: Number(summary?.credit_revenue ?? 0),
      debitRevenue: Number(summary?.debit_revenue ?? 0),
    },
    recentSales: (recentSales.results as any[]).map((sale) => ({
      ...sale,
      total: Number(sale.total),
      item_count: Number(sale.item_count),
    })),
    date: new Date().toISOString().slice(0, 10),
  });
});

api.post('/sales', async (c) => {
  requirePermission(c, 'sales:create');
  const body: any = await c.req.json().catch(() => ({}));
  const operatorId = c.get('user').id;
  const tenantId = c.get('tenantId');
  const now = new Date().toISOString();

  // ---- Normalização / validação do payload (camelCase legado + snake_case) ----
  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (rawItems.length === 0) return c.json({ error: 'Dados inválidos: informe ao menos um item' }, 400);

  const items: RequestedSaleItem[] = [];
  for (let i = 0; i < rawItems.length; i++) {
    const raw: any = rawItems[i] ?? {};
    const productId = String(raw.productId ?? raw.product_id ?? '').trim();
    const quantity = Number(raw.quantity);
    if (!productId) return c.json({ error: `Dados inválidos: item ${i + 1} sem produto` }, 400);
    if (!Number.isFinite(quantity) || quantity < 0.001) {
      return c.json({ error: `Dados inválidos: quantidade inválida no item ${i + 1}` }, 400);
    }
    const price = raw.price === undefined || raw.price === null || raw.price === '' ? undefined : Number(raw.price);
    const discount = raw.discount === undefined || raw.discount === null || raw.discount === '' ? undefined : Number(raw.discount);
    if (price !== undefined && (!Number.isFinite(price) || price < 0)) {
      return c.json({ error: `Dados inválidos: preço inválido no item ${i + 1}` }, 400);
    }
    if (discount !== undefined && (!Number.isFinite(discount) || discount < 0)) {
      return c.json({ error: `Dados inválidos: desconto inválido no item ${i + 1}` }, 400);
    }
    items.push({ productId, quantity, price, discount });
  }

  const paymentMethod = String(body.paymentMethod ?? body.payment_method ?? '');
  if (!PAYMENT_METHODS.includes(paymentMethod as any)) {
    return c.json({ error: 'Dados inválidos: forma de pagamento inválida' }, 400);
  }

  let payments: Array<{ method: string; amount: number }> | undefined;
  if (Array.isArray(body.payments) && body.payments.length > 0) {
    payments = [];
    for (let i = 0; i < body.payments.length; i++) {
      const p: any = body.payments[i] ?? {};
      const method = String(p.method ?? '');
      const amount = Number(p.amount);
      if (!PAYMENT_METHODS.includes(method as any) || !Number.isFinite(amount) || amount <= 0) {
        return c.json({ error: `Dados inválidos: pagamento ${i + 1} inválido` }, 400);
      }
      payments.push({ method, amount: round2(amount) });
    }
  }

  const customerId = body.customerId ?? body.customer_id ?? null;
  const customerIdValue = customerId ? String(customerId) : null;
  const notes = body.notes === undefined || body.notes === null ? null : String(body.notes).slice(0, 500);
  const requestId = body.requestId ?? body.request_id ?? null;
  const requestIdValue = requestId ? String(requestId) : null;
  const expectedRegister = body.registerId ?? body.register_id ?? null;
  const expectedRegisterValue = expectedRegister ? String(expectedRegister) : null;

  let globalDiscount: GlobalDiscount | undefined;
  const rawDiscount = body.discount;
  if (rawDiscount && typeof rawDiscount === 'object' && rawDiscount.value !== undefined && rawDiscount.value !== null && Number(rawDiscount.value) > 0) {
    const type = String(rawDiscount.type ?? 'AMOUNT');
    if (type !== 'AMOUNT' && type !== 'PERCENT') {
      return c.json({ error: 'Dados inválidos: tipo de desconto global inválido' }, 400);
    }
    globalDiscount = { type, value: Number(rawDiscount.value) };
  }

  const requestHash = requestIdValue
    ? await sha256Hex(JSON.stringify({
        items,
        customerId: customerIdValue,
        paymentMethod,
        payments: payments ?? null,
        notes,
        discount: globalDiscount ?? null,
        expectedRegister: expectedRegisterValue,
      }))
    : null;

  // ---- Idempotência (request_id por operador) ----
  if (requestIdValue) {
    const prior: any = await c.env.DB.prepare(
      'SELECT request_hash, response_snapshot FROM sales WHERE operator_id = ? AND request_id = ? AND tenant_id = ?'
    ).bind(operatorId, requestIdValue, tenantId).first();
    if (prior) {
      if (prior.request_hash !== requestHash || !prior.response_snapshot) {
        return c.json({ error: 'Identificador já utilizado em outra venda.' }, 409);
      }
      try {
        return c.json({ ...JSON.parse(prior.response_snapshot), message: 'Venda registrada com sucesso' }, 201);
      } catch {
        return c.json({ error: 'Identificador já utilizado em outra venda.' }, 409);
      }
    }
  }

  // ---- Caixa aberto obrigatório ----
  const openRegister: any = await c.env.DB.prepare(`
    SELECT id FROM cash_registers
    WHERE operator_id = ? AND status = 'OPEN' AND tenant_id = ?
    ORDER BY opened_at DESC LIMIT 1
  `).bind(operatorId, tenantId).first();
  if (!openRegister) {
    return c.json({ error: 'Nenhum caixa aberto para registrar a venda' }, 400);
  }
  const registerId: string = openRegister.id;
  if (expectedRegisterValue && expectedRegisterValue !== registerId) {
    return c.json({ error: 'O caixa original da venda não está aberto.' }, 409);
  }

  // ---- Produtos + cálculo de preços ----
  const productIds = items.map((item) => item.productId);
  if (new Set(productIds).size !== productIds.length) {
    return c.json({ error: 'Agrupe a quantidade de cada produto em um único item.' }, 400);
  }

  const placeholders = productIds.map(() => '?').join(',');
  const productRows = await c.env.DB.prepare(
    `SELECT id, code, name, stock, price FROM products WHERE id IN (${placeholders}) AND is_active = 1 AND tenant_id = ?`
  ).bind(...productIds, tenantId).all();
  const byId = new Map<string, StockedProduct & { code: string }>(
    (productRows.results as any[]).map((p) => [p.id, {
      id: p.id,
      code: p.code,
      name: p.name,
      stock: Number(p.stock),
      price: Number(p.price),
    }])
  );

  try {
    const { pricedItems, subtotal, totalDiscount, total } = priceSale(
      items,
      productIds.map((id) => byId.get(id)),
      globalDiscount
    );

    const paymentList = payments && payments.length > 0
      ? payments
      : [{ method: paymentMethod, amount: total }];

    const paidCents = paymentList.reduce((sum, p) => sum + Math.round(p.amount * 100), 0);
    if (paidCents !== Math.round(total * 100)) {
      return c.json({ error: 'A soma dos pagamentos difere do total da venda.' }, 400);
    }

    let customerName: string | null = null;
    if (customerIdValue) {
      const customer: any = await c.env.DB.prepare('SELECT name FROM customers WHERE id = ? AND tenant_id = ?')
        .bind(customerIdValue, tenantId).first();
      customerName = customer?.name ?? null;
    }
    const operatorName = c.get('user').name;

    const saleId = crypto.randomUUID();
    const snapshotItems = pricedItems.map((priced) => {
      const itemDiscount = priced.itemDiscount;
      const lineTotal = round2(priced.itemTotal - itemDiscount);
      return {
        id: crypto.randomUUID(),
        sale_id: saleId,
        product_id: priced.product.id,
        product_code: priced.product.code,
        product_name: priced.product.name,
        quantity: priced.item.quantity,
        unit_price: priced.unitPrice,
        discount: itemDiscount,
        total: lineTotal,
        created_at: now,
      };
    });

    const snapshot = {
      sale: {
        id: saleId,
        total,
        subtotal,
        discount: totalDiscount,
        payment_method: paymentMethod,
        customer_id: customerIdValue,
        customer_name: customerName,
        operator_id: operatorId,
        operator_name: operatorName,
        register_id: registerId,
        request_id: requestIdValue,
        request_hash: requestHash,
        fiscal_status: 'PENDING',
        is_cancelled: 0,
        cancellation_reason: null,
        notes,
        date: now,
        created_at: now,
      },
      items: snapshotItems,
      payments: paymentList,
    };

    const statements: D1PreparedStatement[] = [
      c.env.DB.prepare(`
        INSERT INTO sales (
          id, tenant_id, total, subtotal, discount, payment_method, customer_id, operator_id,
          register_id, request_id, request_hash, response_snapshot, notes, date, created_at, fiscal_status, is_cancelled
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 0)
      `).bind(
        saleId, tenantId, total, subtotal, totalDiscount, paymentMethod, customerIdValue, operatorId,
        registerId, requestIdValue, requestHash, JSON.stringify(snapshot), notes, now, now
      ),
    ];

    for (const priced of pricedItems) {
      const itemDiscount = priced.itemDiscount;
      const lineTotal = round2(priced.itemTotal - itemDiscount);
      statements.push(c.env.DB.prepare(`
        INSERT INTO sale_items (id, tenant_id, sale_id, product_id, quantity, unit_price, discount, total, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        crypto.randomUUID(), tenantId, saleId, priced.product.id, priced.item.quantity,
        priced.unitPrice, itemDiscount, lineTotal, now
      ));
      // O trigger trigger_kardex_stock_update aplica balance_after em products.stock
      statements.push(c.env.DB.prepare(`
        INSERT INTO kardex (id, tenant_id, product_id, type, quantity, balance_after, sale_id, register_id, description, operator_id, date, created_at)
        SELECT ?, tenant_id, id, 'SALE', ?, stock - ?, ?, ?, ?, ?, ?, ?
        FROM products WHERE id = ? AND tenant_id = ?
      `).bind(
        crypto.randomUUID(), priced.item.quantity, priced.item.quantity,
        saleId, registerId, `Venda: ${saleId}`, operatorId, now, now, priced.product.id, tenantId
      ));
    }

    for (const pay of paymentList) {
      statements.push(c.env.DB.prepare(
        'INSERT INTO sale_payments (id, tenant_id, sale_id, method, amount) VALUES (?, ?, ?, ?, ?)'
      ).bind(crypto.randomUUID(), tenantId, saleId, pay.method, pay.amount));
      if (pay.method === 'CASH') {
        statements.push(c.env.DB.prepare(`
          INSERT INTO cash_transactions (id, tenant_id, register_id, type, amount, description, operator_id, reference_id, date, created_at)
          VALUES (?, ?, ?, 'SALE', ?, ?, ?, ?, ?, ?)
        `).bind(
          crypto.randomUUID(), tenantId, registerId, pay.amount,
          `Venda: ${saleId}`, operatorId, saleId, now, now
        ));
      }
    }

    await c.env.DB.batch(statements);

    return c.json({ ...snapshot, message: 'Venda registrada com sucesso' }, 201);
  } catch (error) {
    if (error instanceof SalePricingError) {
      return c.json({ error: error.message }, error.statusCode as 400 | 409);
    }
    console.error('Sale creation error:', error);
    return c.json({ error: 'Erro ao registrar venda' }, 500);
  }
});

api.get('/sales/:id', async (c) => {
  requirePermission(c, 'sales:read');
  const tenantId = c.get('tenantId');
  const sale: any = await c.env.DB.prepare(`
    SELECT s.*, c.name AS customer_name, c.email AS customer_email, u.name AS operator_name
    FROM sales s
    LEFT JOIN customers c ON c.id = s.customer_id AND c.tenant_id = s.tenant_id
    LEFT JOIN users u ON u.id = s.operator_id
    WHERE s.id = ? AND s.tenant_id = ?
  `).bind(c.req.param('id'), tenantId).first();
  if (!sale) throw new HTTPException(404, { message: 'Venda não encontrada' });

  const items = await c.env.DB.prepare(`
    SELECT si.*, p.name as product_name, p.code as product_code, p.unit
    FROM sale_items si
    LEFT JOIN products p ON si.product_id = p.id
    WHERE si.sale_id = ? AND si.tenant_id = ?
    ORDER BY si.created_at
  `).bind(sale.id, tenantId).all();
  const payments = await c.env.DB.prepare('SELECT * FROM sale_payments WHERE sale_id = ? AND tenant_id = ?')
    .bind(sale.id, tenantId).all();
  const transactions = await c.env.DB.prepare(`
    SELECT type, amount, description, date FROM cash_transactions WHERE reference_id = ? AND tenant_id = ?
  `).bind(sale.id, tenantId).all();

  return c.json({
    ...sale,
    items: items.results,
    payments: payments.results,
    transactions: transactions.results,
  });
});

api.post('/sales/:id/cancel', async (c) => {
  requirePermission(c, 'sales:cancel');
  const saleId = c.req.param('id');
  const body: any = await c.req.json().catch(() => ({}));
  const reason = String(body.reason ?? '').trim();
  if (reason.length < 5 || reason.length > 200) {
    return c.json({ error: 'Informe o motivo do cancelamento (5 a 200 caracteres).' }, 400);
  }

  const tenantId = c.get('tenantId');
  const sale: any = await c.env.DB.prepare(
    'SELECT id, is_cancelled, register_id, fiscal_status FROM sales WHERE id = ? AND tenant_id = ?'
  ).bind(saleId, tenantId).first();
  if (!sale) return c.json({ error: 'Venda não encontrada.' }, 404);
  if (sale.is_cancelled) return c.json({ error: 'Venda já está cancelada.' }, 409);
  if (['AUTHORIZED', 'OFFLINE'].includes(sale.fiscal_status)) {
    return c.json({ error: 'Cancele o documento fiscal antes de estornar esta venda.' }, 409);
  }

  const register: any = sale.register_id
    ? await c.env.DB.prepare("SELECT id FROM cash_registers WHERE id = ? AND status = 'OPEN' AND tenant_id = ?")
        .bind(sale.register_id, tenantId).first()
    : null;
  if (!register) {
    return c.json({ error: 'O caixa da venda já foi fechado.' }, 409);
  }

  const items = await c.env.DB.prepare(
    'SELECT product_id, quantity FROM sale_items WHERE sale_id = ? AND tenant_id = ? ORDER BY product_id'
  ).bind(saleId, tenantId).all();

  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare('UPDATE sales SET is_cancelled = 1, cancellation_reason = ? WHERE id = ? AND tenant_id = ?')
      .bind(reason, saleId, tenantId),
  ];

  for (const item of items.results as any[]) {
    statements.push(c.env.DB.prepare(`
      INSERT INTO kardex (id, tenant_id, product_id, type, quantity, balance_after, description, operator_id, date, created_at)
      SELECT ?, tenant_id, id, 'ADJUSTMENT', ?, stock + ?, ?, ?, ?, ?
      FROM products WHERE id = ? AND tenant_id = ?
    `).bind(
      crypto.randomUUID(), Number(item.quantity), Number(item.quantity),
      `Cancelamento venda: ${saleId}`, c.get('user').id, now, now, item.product_id, tenantId
    ));
  }

  // O trigger de DELETE devolve o saldo do caixa
  statements.push(c.env.DB.prepare('DELETE FROM cash_transactions WHERE reference_id = ? AND tenant_id = ?').bind(saleId, tenantId));

  try {
    await c.env.DB.batch(statements);
    return c.json({ message: 'Venda cancelada com sucesso' });
  } catch (error) {
    console.error('Sale cancel error:', error);
    return c.json({ error: 'Erro ao cancelar venda' }, 500);
  }
});

// ---- Customers ----
api.get('/customers', async (c) => {
  requirePermission(c, 'customers:read');
  const tenantId = c.get('tenantId');
  const { limit = '50', offset = '0', search } = c.req.query();
  
  let query = 'SELECT * FROM customers WHERE tenant_id = ? AND is_active = 1';
  const params: (string | number)[] = [tenantId];
  let countQuery = 'SELECT COUNT(*) as total FROM customers WHERE tenant_id = ? AND is_active = 1';
  const countParams: (string | number)[] = [tenantId];
  
  if (search) {
    query += ' AND (name LIKE ? OR document LIKE ? OR email LIKE ?)';
    countQuery += ' AND (name LIKE ? OR document LIKE ? OR email LIKE ?)';
    const term = `%${search}%`;
    params.push(term, term, term);
    countParams.push(term, term, term);
  }
  
  query += ' ORDER BY name LIMIT ? OFFSET ?';
  params.push(parseInt(limit), parseInt(offset));
  
  const rows = await c.env.DB.prepare(query).bind(...params).all();
  const countRow: any = await c.env.DB.prepare(countQuery).bind(...countParams).first();
  return c.json({ results: rows.results, total: Number(countRow?.total ?? 0) });
});

api.get('/customers/:id', async (c) => {
  requirePermission(c, 'customers:read');
  const customer: any = await c.env.DB.prepare('SELECT * FROM customers WHERE id = ? AND tenant_id = ?')
    .bind(c.req.param('id'), c.get('tenantId')).first();
  if (!customer) return c.json({ error: 'Cliente não encontrado' }, 404);
  return c.json(customer);
});

api.post('/customers', async (c) => {
  requirePermission(c, 'customers:create');
  const data = await c.req.json();
  if (!data.name) return c.json({ error: 'Nome é obrigatório' }, 400);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await c.env.DB.prepare(`
    INSERT INTO customers (id, tenant_id, name, document, email, phone, address, credit_limit, current_debt, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?)
  `).bind(id, c.get('tenantId'), data.name, data.document ?? null, data.email ?? null, data.phone ?? null,
    data.address ?? null, Number(data.credit_limit ?? 0), now, now).run();
  return c.json({ id }, 201);
});

api.patch('/customers/:id', async (c) => {
  requirePermission(c, 'customers:update');
  const data = await c.req.json();
  const fields: string[] = [];
  const values: (string | number | null)[] = [];
  for (const key of ['name', 'document', 'email', 'phone', 'address', 'credit_limit']) {
    if (data[key] !== undefined) { fields.push(`${key} = ?`); values.push(data[key]); }
  }
  if (data.is_active !== undefined) { fields.push('is_active = ?'); values.push(data.is_active ? 1 : 0); }
  if (fields.length === 0) return c.json({ success: true });
  fields.push('updated_at = ?');
  values.push(new Date().toISOString());
  values.push(c.req.param('id'));
  values.push(c.get('tenantId'));
  await c.env.DB.prepare(`UPDATE customers SET ${fields.join(', ')} WHERE id = ? AND tenant_id = ?`).bind(...values).run();
  return c.json({ success: true });
});

// ---- Suppliers ----
const SUPPLIER_TEXT_FIELDS = [
  'name', 'email', 'phone', 'address', 'fantasy_name', 'postal_code', 'city',
  'state', 'neighborhood', 'street_complement', 'street_number', 'reference_point', 'cellphone',
] as const;
const DOCUMENT_RE = /^(\d{11}|\d{14})$/;

api.get('/suppliers', async (c) => {
  requirePermission(c, 'products:read');
  const { limit = '50', offset = '0', search, document, include_inactive } = c.req.query();

  const where: string[] = ['tenant_id = ?'];
  const params: (string | number)[] = [c.get('tenantId')];

  if (include_inactive !== '1') where.push('is_active = 1');
  if (document !== undefined && document !== '') {
    const doc = digitsOnly(document);
    if (!DOCUMENT_RE.test(doc)) return c.json({ error: 'Informe CPF ou CNPJ válido.' }, 400);
    where.push('document = ?');
    params.push(doc);
  }
  if (search && search.trim()) {
    const term = `%${search.trim()}%`;
    where.push('(name LIKE ? OR fantasy_name LIKE ? OR document LIKE ? OR email LIKE ?)');
    params.push(term, term, term, term);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const safeLimit = Math.min(Math.max(parseInt(limit) || 50, 1), 200);
  const safeOffset = Math.max(parseInt(offset) || 0, 0);

  const rows = await c.env.DB.prepare(
    `SELECT * FROM suppliers ${whereSql} ORDER BY name LIMIT ? OFFSET ?`
  ).bind(...params, safeLimit, safeOffset).all();
  const countRow: any = await c.env.DB.prepare(
    `SELECT COUNT(*) AS total FROM suppliers ${whereSql}`
  ).bind(...params).first();

  return c.json({ results: rows.results, total: Number(countRow?.total ?? 0) });
});

api.get('/suppliers/:id', async (c) => {
  requirePermission(c, 'products:read');
  const supplier: any = await c.env.DB.prepare('SELECT * FROM suppliers WHERE id = ? AND tenant_id = ?')
    .bind(c.req.param('id'), c.get('tenantId')).first();
  if (!supplier) return c.json({ error: 'Fornecedor não encontrado' }, 404);
  return c.json(supplier);
});

api.post('/suppliers', async (c) => {
  requirePermission(c, 'products:create');
  const tenantId = c.get('tenantId');
  const data: any = await c.req.json().catch(() => ({}));
  const name = String(data.name ?? '').trim();
  const document = digitsOnly(data.document);
  if (!name || name.length > 200 || !DOCUMENT_RE.test(document)) {
    return c.json({ error: 'Confira o nome e o documento do fornecedor.' }, 400);
  }

  const existing: any = await c.env.DB.prepare('SELECT * FROM suppliers WHERE document = ? AND tenant_id = ?')
    .bind(document, tenantId).first();
  const now = new Date().toISOString();
  const userId = c.get('user').id;

  if (existing) {
    if (!existing.is_active) return c.json({ error: 'O fornecedor está inativo.' }, 409);
    const fields: string[] = ['name = ?', 'updated_at = ?'];
    const values: (string | number | null)[] = [name, now];
    for (const key of SUPPLIER_TEXT_FIELDS) {
      if (key === 'name') continue;
      if (data[key] !== undefined && data[key] !== null && String(data[key]).trim() !== '') {
        fields.push(`${key} = ?`);
        const val = String(data[key]).trim();
        values.push(key === 'state' ? val.toUpperCase().slice(0, 2) : val);
      }
    }
    values.push(existing.id);
    values.push(tenantId);
    await c.env.DB.prepare(`UPDATE suppliers SET ${fields.join(', ')} WHERE id = ? AND tenant_id = ?`).bind(...values).run();
    const updated: any = await c.env.DB.prepare('SELECT * FROM suppliers WHERE id = ? AND tenant_id = ?').bind(existing.id, tenantId).first();
    return c.json(updated, 201);
  }

  const id = crypto.randomUUID();
  const colValues: Record<string, string | number | null> = { id, tenant_id: tenantId, name, document };
  for (const key of SUPPLIER_TEXT_FIELDS) {
    if (key === 'name') continue;
    const raw = data[key];
    if (raw === undefined || raw === null || String(raw).trim() === '') {
      colValues[key] = null;
      continue;
    }
    const val = String(raw).trim();
    colValues[key] = key === 'state' ? val.toUpperCase().slice(0, 2) : val;
  }
  colValues.is_active = 1;
  colValues.created_by = userId;
  colValues.created_at = now;
  colValues.updated_at = now;

  const cols = Object.keys(colValues);
  await c.env.DB.prepare(
    `INSERT INTO suppliers (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
  ).bind(...cols.map((col) => colValues[col])).run();

  const created: any = await c.env.DB.prepare('SELECT * FROM suppliers WHERE id = ? AND tenant_id = ?').bind(id, tenantId).first();
  return c.json(created, 201);
});

api.patch('/suppliers/:id', async (c) => {
  requirePermission(c, 'products:update');
  const tenantId = c.get('tenantId');
  const id = c.req.param('id');
  const data: any = await c.req.json().catch(() => ({}));
  const existing: any = await c.env.DB.prepare('SELECT * FROM suppliers WHERE id = ? AND tenant_id = ?').bind(id, tenantId).first();
  if (!existing) return c.json({ error: 'Fornecedor não encontrado' }, 404);

  const fields: string[] = [];
  const values: (string | number | null)[] = [];

  if (data.name !== undefined) {
    const name = String(data.name).trim();
    if (!name || name.length > 200) return c.json({ error: 'Confira o nome do fornecedor.' }, 400);
    fields.push('name = ?'); values.push(name);
  }
  if (data.document !== undefined) {
    const doc = digitsOnly(data.document);
    if (!DOCUMENT_RE.test(doc)) return c.json({ error: 'Informe CPF ou CNPJ válido.' }, 400);
    fields.push('document = ?'); values.push(doc);
  }
  for (const key of SUPPLIER_TEXT_FIELDS) {
    if (key === 'name') continue;
    if (data[key] !== undefined) {
      const raw = data[key];
      if (raw === null || String(raw).trim() === '') { fields.push(`${key} = ?`); values.push(null); }
      else {
        const val = String(raw).trim();
        fields.push(`${key} = ?`);
        values.push(key === 'state' ? val.toUpperCase().slice(0, 2) : val);
      }
    }
  }
  if (data.is_active !== undefined) { fields.push('is_active = ?'); values.push(data.is_active ? 1 : 0); }
  if (fields.length === 0) return c.json(existing);

  fields.push('updated_at = ?');
  values.push(new Date().toISOString());
  values.push(id);
  values.push(tenantId);

  try {
    await c.env.DB.prepare(`UPDATE suppliers SET ${fields.join(', ')} WHERE id = ? AND tenant_id = ?`).bind(...values).run();
  } catch (error: any) {
    if (String(error?.message ?? '').includes('UNIQUE')) {
      return c.json({ error: 'Já existe um fornecedor com este documento.' }, 409);
    }
    throw error;
  }
  const updated: any = await c.env.DB.prepare('SELECT * FROM suppliers WHERE id = ? AND tenant_id = ?').bind(id, tenantId).first();
  return c.json(updated);
});

api.delete('/suppliers/:id', async (c) => {
  requirePermission(c, 'products:delete');
  await c.env.DB.prepare('UPDATE suppliers SET is_active = 0, updated_at = ? WHERE id = ? AND tenant_id = ?')
    .bind(new Date().toISOString(), c.req.param('id'), c.get('tenantId')).run();
  return c.json({ success: true });
});

// ---- Financial ----
api.get('/financial', async (c) => {
  requirePermission(c, 'financial:read');
  const { limit = '50', offset = '0', type, status, date_from, date_to } = c.req.query();
  
  let where = 'WHERE tenant_id = ?';
  const params: (string | number)[] = [c.get('tenantId')];
  
  if (type) { where += ' AND type = ?'; params.push(type); }
  if (status) { where += ' AND status = ?'; params.push(status); }
  if (date_from) { where += ' AND date >= ?'; params.push(date_from); }
  if (date_to) { where += ' AND date <= ?'; params.push(date_to); }
  
  const safeLimit = Math.min(Math.max(parseInt(limit) || 50, 1), 200);
  const safeOffset = Math.max(parseInt(offset) || 0, 0);
  
  const rows = await c.env.DB.prepare(
    `SELECT * FROM financial_records ${where} ORDER BY date DESC LIMIT ? OFFSET ?`
  ).bind(...params, safeLimit, safeOffset).all();
  
  const countRow: any = await c.env.DB.prepare(
    `SELECT COUNT(*) as total FROM financial_records ${where}`
  ).bind(...params).first();
  
  return c.json({ results: rows.results, total: Number(countRow?.total ?? 0) });
});

// Financial dashboard summary
api.get('/financial/summary/dashboard', async (c) => {
  requirePermission(c, 'financial:read');
  const { date_from, date_to } = c.req.query();
  
  let where = 'WHERE tenant_id = ?';
  const params: (string | number)[] = [c.get('tenantId')];
  if (date_from) { where += ' AND date >= ?'; params.push(date_from); }
  if (date_to) { where += ' AND date <= ?'; params.push(date_to); }
  
  const [incomeRow, expenseRow, pendingRow, overdueRow] = await Promise.all([
    c.env.DB.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM financial_records ${where} AND type = 'INCOME'`).bind(...params).first(),
    c.env.DB.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM financial_records ${where} AND type = 'EXPENSE'`).bind(...params).first(),
    c.env.DB.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM financial_records ${where} AND status = 'PENDING'`).bind(...params).first(),
    c.env.DB.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM financial_records ${where} AND status = 'OVERDUE'`).bind(...params).first(),
  ]);
  
  const income = Number(incomeRow?.total ?? 0);
  const expense = Number(expenseRow?.total ?? 0);
  const pending = Number(pendingRow?.total ?? 0);
  const overdue = Number(overdueRow?.total ?? 0);
  
  return c.json({
    income,
    expense,
    net: income - expense,
    pending,
    overdue,
    pendingCount: 0, // would need separate count query
    overdueCount: 0,
  });
});

api.post('/financial', async (c) => {
  requirePermission(c, 'financial:create');
  const data = await c.req.json();
  if (!data.description) return c.json({ error: 'Descrição é obrigatória' }, 400);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await c.env.DB.prepare(`
    INSERT INTO financial_records (id, tenant_id, type, description, amount, category, date, status, due_date, notes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    id, c.get('tenantId'), data.type ?? 'EXPENSE', data.description, Number(data.amount ?? 0),
    data.category ?? 'Outros', data.date ?? now, data.status ?? 'PENDING',
    data.due_date ?? null, data.notes ?? null, now, now
  ).run();
  return c.json({ id }, 201);
});

api.patch('/financial/:id', async (c) => {
  requirePermission(c, 'financial:update');
  const data = await c.req.json();
  const allowed = ['type', 'description', 'amount', 'category', 'date', 'status', 'due_date', 'notes'];
  const fields: string[] = [];
  const values: (string | number | null)[] = [];
  for (const key of allowed) {
    if (data[key] !== undefined) { fields.push(`${key} = ?`); values.push(data[key]); }
  }
  if (fields.length === 0) return c.json({ success: true });
  fields.push('updated_at = ?');
  values.push(new Date().toISOString());
  values.push(c.req.param('id'));
  values.push(c.get('tenantId'));
  await c.env.DB.prepare(`UPDATE financial_records SET ${fields.join(', ')} WHERE id = ? AND tenant_id = ?`).bind(...values).run();
  return c.json({ success: true });
});

api.delete('/financial/:id', async (c) => {
  requirePermission(c, 'financial:delete');
  await c.env.DB.prepare('DELETE FROM financial_records WHERE id = ? AND tenant_id = ?').bind(c.req.param('id'), c.get('tenantId')).run();
  return c.json({ success: true });
});

// ---- Reports ----
api.get('/reports/sales-summary', async (c) => {
  requirePermission(c, 'reports:read');
  const { date_from, date_to } = c.req.query();
  
  let query = `
    SELECT 
      COUNT(*) as total_sales,
      SUM(total) as total_revenue,
      SUM(subtotal) as total_subtotal,
      SUM(discount) as total_discount,
      AVG(total) as avg_ticket
    FROM sales WHERE tenant_id = ? AND is_cancelled = 0
  `;
  const params: (string | number)[] = [c.get('tenantId')];
  
  if (date_from) { query += ' AND date >= ?'; params.push(date_from); }
  if (date_to) { query += ' AND date <= ?'; params.push(date_to); }
  
  return c.json(await c.env.DB.prepare(query).bind(...params).first());
});

api.get('/reports/inventory-value', async (c) => {
  requirePermission(c, 'reports:read');
  const value = await c.get('inventory').getInventoryValue();
  return c.json(value);
});

// Kardex (livro de movimentações de estoque)
api.get('/reports/kardex', async (c) => {
  requirePermission(c, 'reports:read');
  const {
    product_id,
    type,
    date_from,
    date_to,
    q,
    limit = '50',
    offset = '0',
  } = c.req.query();

  const allowedTypes = ['SALE', 'ADJUSTMENT', 'SUPPLY', 'BLEED', 'OPENING', 'CLOSING'];
  const filters: string[] = ['k.tenant_id = ?'];
  const params: (string | number)[] = [c.get('tenantId')];

  if (product_id) {
    filters.push('k.product_id = ?');
    params.push(product_id);
  }
  if (type && allowedTypes.includes(type)) {
    filters.push('k.type = ?');
    params.push(type);
  }
  if (date_from) {
    filters.push('date(k.date) >= date(?)');
    params.push(date_from);
  }
  if (date_to) {
    filters.push('date(k.date) <= date(?)');
    params.push(date_to);
  }
  if (q && q.trim()) {
    const term = `%${q.trim()}%`;
    filters.push('(p.name LIKE ? OR p.code LIKE ? OR k.description LIKE ? OR k.reference_doc LIKE ?)');
    params.push(term, term, term, term);
  }

  const where = filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : '';
  const safeLimit = Math.min(Math.max(parseInt(limit) || 50, 1), 200);
  const safeOffset = Math.max(parseInt(offset) || 0, 0);

  const rows = await c.env.DB.prepare(`
    SELECT k.id, k.product_id,
           COALESCE(p.code, 'DELETADO') AS product_code,
           COALESCE(p.name, 'Produto Desconhecido') AS product_name,
           COALESCE(p.unit, 'UN') AS product_unit,
           k.type, k.quantity, k.balance_after,
           k.sale_id, k.register_id, k.reference_doc, k.description,
           k.operator_id, k.date,
           u.name AS operator_name
    FROM kardex k
    LEFT JOIN products p ON p.id = k.product_id
    LEFT JOIN users u ON u.id = k.operator_id
    ${where}
    ORDER BY k.date DESC, k.created_at DESC
    LIMIT ? OFFSET ?
  `).bind(...params, safeLimit, safeOffset).all();

  const countRow: any = await c.env.DB.prepare(`
    SELECT COUNT(*) AS total
    FROM kardex k
    LEFT JOIN products p ON p.id = k.product_id
    ${where}
  `).bind(...params).first();

  return c.json({
    results: (rows.results as any[]).map((row) => ({
      ...row,
      quantity: Number(row.quantity),
      balance_after: Number(row.balance_after),
    })),
    total: Number(countRow?.total ?? 0),
    limit: safeLimit,
    offset: safeOffset,
  });
});

// ---- Settings ----
api.get('/settings', async (c) => {
  requirePermission(c, 'settings:read');
  const settings = await c.env.DB.prepare('SELECT key, value FROM settings WHERE tenant_id = ?')
    .bind(c.get('tenantId')).all();
  return c.json(Object.fromEntries(settings.results.map((s: any) => [s.key, JSON.parse(s.value)])));
});

// Configuração enxuta para o PDV (sem segredos fiscais).
// Acessível a qualquer operador que pode registrar vendas (ADMIN/MANAGER/CASHIER).
api.get('/pos/config', async (c) => {
  requirePermission(c, 'sales:create');
  const tenantId = c.get('tenantId');
  const rows = await c.env.DB.prepare('SELECT key, value FROM settings WHERE tenant_id = ?')
    .bind(tenantId).all<any>();
  const map: Record<string, any> = {};
  for (const row of rows.results ?? []) {
    try { map[row.key] = JSON.parse(row.value); } catch { /* ignora valor inválido */ }
  }
  const company = map.company ?? {};
  const payment = map.payment ?? {};
  const fiscal = map.fiscal ?? {};
  const acbr = map.acbr ?? {};
  const logoPath = typeof map.app_logo_path === 'string' ? map.app_logo_path : 
                   (typeof map.company?.logo === 'string' ? map.company.logo : '');
  const origin = new URL(c.req.url).origin;
  const logoUrl = !logoPath
    ? null
    : /^https?:\/\//i.test(logoPath)
      ? logoPath
      : logoPath.startsWith('data:')  // base64 data URL fallback
        ? logoPath
        : `${origin}${logoPath.startsWith('/') ? '' : '/'}${logoPath}`;

  return c.json({
    company: {
      corporateName: company.corporateName ?? '',
      fantasyName: company.fantasyName ?? '',
      cnpj: company.cnpj ?? '',
      ie: company.ie ?? '',
      address: company.address ?? '',
      phone: company.phone ?? '',
    },
    fiscal: { environment: String(fiscal.environment ?? '2') },
    payment: {
      pixKey: payment.pixKey ?? '',
      pixKeyType: payment.pixKeyType ?? '',
    },
    appearance: { logoUrl },
    acbr: { enabled: acbr.enabled === true || acbr.enabled === 'true' },
  });
});

api.get('/settings/:key', async (c) => {
  requirePermission(c, 'settings:read');
  const row: any = await c.env.DB.prepare('SELECT value FROM settings WHERE key = ? AND tenant_id = ?')
    .bind(c.req.param('key'), c.get('tenantId')).first();
  if (!row) return c.json({ error: 'Configuração não encontrada' }, 404);
  return c.json({ key: c.req.param('key'), value: JSON.parse(row.value) });
});

api.post('/settings/batch', async (c) => {
  requirePermission(c, 'settings:update');
  const { settings } = await c.req.json(); // { key: value, ... }
  if (!settings || typeof settings !== 'object') {
    return c.json({ error: 'Objeto "settings" é obrigatório' }, 400);
  }
  const tenantId = c.get('tenantId');
  const now = new Date().toISOString();
  const userId = c.get('user').is_global ? null : c.get('user').id;
  for (const [key, value] of Object.entries(settings)) {
    await c.env.DB.prepare(`
      INSERT INTO settings (id, tenant_id, key, value, updated_at, updated_by)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by
    `).bind(crypto.randomUUID(), tenantId, key, JSON.stringify(value), now, userId).run();
  }
  return c.json({ success: true });
});

api.patch('/settings/:key', async (c) => {
  requirePermission(c, 'settings:update');
  const { value } = await c.req.json();
  const tenantId = c.get('tenantId');
  const userId = c.get('user').is_global ? null : c.get('user').id;
  const now = new Date().toISOString();
  await c.env.DB.prepare(`
    INSERT INTO settings (id, tenant_id, key, value, updated_at, updated_by)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by
  `).bind(crypto.randomUUID(), tenantId, c.req.param('key'), JSON.stringify(value), now, userId).run();
  return c.json({ success: true });
});

// ---- PIX ----
api.get('/pix/qrcode', async (c) => {
  requirePermission(c, 'sales:create');
  const { amount, tx_id } = c.req.query();
  
  const tenantId = c.get('tenantId');
  const paymentSettings = await c.env.DB.prepare('SELECT value FROM settings WHERE key = ? AND tenant_id = ?')
    .bind('payment', tenantId).first<{ value: string }>();
  
  if (!paymentSettings?.value) {
    return c.json({ error: 'Configurações de pagamento não encontradas' }, 404);
  }
  
  const payment = JSON.parse(paymentSettings.value);
  const pixKey = payment.pixKey;
  const pixKeyType = payment.pixKeyType;
  
  if (!pixKey || !pixKeyType) {
    return c.json({ error: 'Chave PIX não configurada' }, 400);
  }
  
  const companySettings = await c.env.DB.prepare('SELECT value FROM settings WHERE key = ? AND tenant_id = ?')
    .bind('company', tenantId).first<{ value: string }>();
  
  let merchantName = 'PDV Master';
  let merchantCity = 'Cidade';
  let postalCode = '';
  
  if (companySettings?.value) {
    const company = JSON.parse(companySettings.value);
    merchantName = company.fantasyName || company.corporateName || 'PDV Master';
    merchantCity = company.city || company.address?.split(',')[0]?.slice(0, 15) || 'Cidade';
    postalCode = company.postalCode || '';
  }
  
  const config: PixConfig = {
    chave: `${pixKeyType.toLowerCase()}:${pixKey}`, // EMV format: tipo:chave
    merchantName,
    merchantCity,
    postalCode,
  };
  
  const amountNum = amount ? parseFloat(amount) : undefined;
  const qrCode = generatePixQrCode(config, amountNum, tx_id);
  
  return c.json({ 
    qrCode,
    amount: amountNum,
    txId: tx_id,
    merchantName,
    merchantCity,
  });
});

// ---- Auditoria / Segurança ----
api.get('/audit', async (c) => {
  requirePermission(c, 'audit:read');
  const { limit = '50', offset = '0', action, user_id } = c.req.query();
  const safeLimit = Math.min(Math.max(parseInt(limit) || 50, 1), 200);
  const safeOffset = Math.max(parseInt(offset) || 0, 0);

  let where = 'WHERE tenant_id = ?';
  const params: (string | number)[] = [c.get('tenantId')];
  if (action) {
    where += ' AND action LIKE ?';
    params.push(`%${action}%`);
  }
  if (user_id) {
    where += ' AND user_id = ?';
    params.push(user_id);
  }

  const rows = await c.env.DB.prepare(
    `SELECT id, user_id, user_role, action, resource_type, resource_id, details, ip_address, user_agent, timestamp, severity
     FROM audit_logs ${where} ORDER BY timestamp DESC LIMIT ? OFFSET ?`
  ).bind(...params, safeLimit, safeOffset).all();
  const countRow: any = await c.env.DB.prepare(
    `SELECT COUNT(*) as total FROM audit_logs ${where}`
  ).bind(...params).first();

  return c.json({ results: rows.results, total: Number(countRow?.total ?? 0) });
});

api.get('/security-status', async (c) => {
  requireRole(c, 'ADMIN');
  return c.json({
    timestamp: new Date().toISOString(),
    environment: c.env.APP_ENV,
    security: {
      cipher_suite: 'TLS 1.3 (Cloudflare)',
      hsts: true,
      cors_enabled: true,
      security_headers: true,
      rate_limiting_auth: true,
      audit_logging: true,
      must_change_password_enforced: true,
      jwt_access_ttl_seconds: 900,
      jwt_refresh_ttl_seconds: 604800,
    },
    server: {
      runtime: 'cloudflare-workers',
      database: 'd1',
      log_level: c.env.LOG_LEVEL,
      login_rate_limit_max_attempts: LOGIN_RATE_MAX_ATTEMPTS,
      login_rate_limit_window_minutes: Math.round(LOGIN_RATE_WINDOW_MS / 60000),
    },
  });
});

// ---- AI / Business Analysis ----
api.post('/ai/business-analysis', async (c) => {
  requirePermission(c, 'reports:read');
  const { prompt } = await c.req.json();
  if (!prompt || String(prompt).trim().length === 0) {
    return c.json({ error: 'Prompt é obrigatório' }, 400);
  }
  
  // Placeholder - integração real com AI binding ou provedor externo
  const analysis = `Análise de negócio baseada em: "${String(prompt).slice(0, 100)}..."
  
Resumo executivo: O sistema PDV Master possui ${(await c.env.DB.prepare('SELECT COUNT(*) as c FROM sales WHERE tenant_id = ?').bind(c.get('tenantId')).first())?.c ?? 0} vendas registradas e ${(await c.env.DB.prepare('SELECT COUNT(*) as c FROM products WHERE tenant_id = ? AND is_active = 1').bind(c.get('tenantId')).first())?.c ?? 0} produtos ativos.

Recomendações:
1. Monitore produtos com estoque baixo
2. Analise formas de pagamento mais usadas
3. Considere promoções para produtos parados

Nota: Esta é uma resposta simulada. Integre com AI binding (c.env.AI) ou provedor externo (Groq, OpenAI) para análise real.`;
  
  return c.json({ analysis, generatedAt: new Date().toISOString() });
});

// ---- Fiscal (NFC-e via ACBr Monitor + LC 214/2025 + LC 235/2026) ----
api.get('/fiscal/status', async (c) => {
  const status = await new FiscalService({ ...c.env, tenantId: c.get('tenantId') }).checkStatus();
  return c.json(status);
});

api.post('/fiscal/emitir-nfce/:saleId', async (c) => {
  const saleId = c.req.param('saleId');
  const user = c.get('user');
  const tenantId = c.get('tenantId');
  const sale: any = await c.env.DB.prepare('SELECT operator_id FROM sales WHERE id = ? AND tenant_id = ?')
    .bind(saleId, tenantId).first();
  if (!sale || (user.role !== 'ADMIN' && sale.operator_id !== user.id)) {
    return c.json({ success: false, message: 'Venda não encontrada' }, 404);
  }

  try {
    const result = await new FiscalService({ ...c.env, tenantId }).emitSaleNFCe(saleId);
    const status = (result.httpStatus ?? (result.success ? 200 : 500)) as 200 | 404 | 409 | 500;
    if (result.success) {
      return c.json({ success: true, accessKey: result.data?.chaveAcesso, message: result.message }, status);
    }
    return c.json({ success: false, message: result.message }, status);
  } catch (error: any) {
    console.error('Erro ao emitir NFC-e:', error);
    return c.json({ success: false, message: error?.message ?? String(error) }, 500);
  }
});

api.post('/fiscal/imprimir/:saleId', async (c) => {
  const user = c.get('user');
  const tenantId = c.get('tenantId');
  const sale: any = await c.env.DB.prepare(
    "SELECT fiscal_xml_path, operator_id FROM sales WHERE id = ? AND tenant_id = ? AND fiscal_status = 'AUTHORIZED'"
  ).bind(c.req.param('saleId'), tenantId).first();
  if (!sale || (user.role !== 'ADMIN' && sale.operator_id !== user.id) || !sale.fiscal_xml_path) {
    return c.json({ error: 'XML da nota autorizada não encontrado para impressão.' }, 404);
  }

  try {
    return c.json(await createAcbrService({ ...c.env, tenantId }).imprimirDANFE(sale.fiscal_xml_path));
  } catch (error: any) {
    return c.json({ success: false, message: error?.message ?? String(error) }, 500);
  }
});

// Monta todas as rotas autenticadas sob /api
// ============================================================================
// LEGACY COMPATIBILITY ROUTES (frontend legacy / Android WebView)
// ============================================================================

// Legacy auth endpoints (no /api prefix, match legacy frontend)
const legacyAuth = new Hono<{ Bindings: Env }>();

legacyAuth.post('/auth/login', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const email = String(body.email ?? '').trim().toLowerCase();
  const password = String(body.password ?? '');
  if (!email || !password) return c.json({ error: 'E-mail e senha são obrigatórios' }, 400);
  const row: any = await c.env.DB.prepare(
    'SELECT id, name, email, password_hash, role, is_active, must_change_password, token_version FROM users WHERE lower(email) = ?'
  ).bind(email).first();
  const ok = row ? await verifyPassword(password, row.password_hash) : false;
  if (!row || !ok) return c.json({ error: 'Credenciais inválidas' }, 401);
  if (!row.is_active) return c.json({ error: 'Usuário inativo' }, 403);
  const user = { id: row.id, name: row.name, email: row.email, role: row.role, is_active: Boolean(row.is_active), must_change_password: Boolean(row.must_change_password), token_version: Number(row.token_version ?? 0) };
  const tokens = await generateTokens(user, c.env);
  return c.json({ ...tokens, user, token: tokens.access_token }); // legacy expects 'token'
});

legacyAuth.post('/auth/logout', async (c) => {
  const authHeader = c.req.header('Authorization');
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.slice(7);
    try {
      const payload = await verify(token, c.env.JWT_SECRET, { alg: 'HS256', iss: c.env.JWT_ISSUER, aud: c.env.JWT_AUDIENCE }) as unknown as JWTPayload;
      await invalidateUserTokens(payload.sub, c.env.DB);
    } catch {}
  }
  return c.json({ success: true });
});

legacyAuth.get('/auth/profile', authMiddleware, (c) => {
  const user = c.get('user');
  return c.json({ user: normalizeUser(user) });
});

legacyAuth.post('/auth/change-password', authMiddleware, async (c) => {
  const user = c.get('user');
  const { current_password, new_password } = await c.req.json();
  if (!new_password || String(new_password).length < 6) return c.json({ error: 'Nova senha deve ter pelo menos 6 caracteres' }, 400);
  const row: any = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(user.id).first();
  const ok = row ? await verifyPassword(String(current_password ?? ''), row.password_hash) : false;
  if (!ok) return c.json({ error: 'Senha atual incorreta' }, 400);
  const newHash = await hashPassword(String(new_password));
  await c.env.DB.prepare(`UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?`).bind(newHash, new Date().toISOString(), user.id).run();
  await invalidateUserTokens(user.id, c.env.DB);
  return c.json({ success: true });
});

legacyAuth.get('/auth/validate', authMiddleware, (c) => {
  return c.json({ valid: true });
});

app.route('/', legacyAuth);

// Legacy register endpoints (alias to /cash-register)
const legacyRegister = new Hono<{ Bindings: Env; Variables: AppContext }>();
legacyRegister.use('*', authMiddleware);
legacyRegister.use('*', tenantMiddleware as any);
legacyRegister.use('*', injectTenantServices);

legacyRegister.get('/register/current', async (c) => {
  const register = await c.get('cashRegister').getOpenRegisterByOperator(c.get('user').id);
  if (!register) return c.json({ register: null });
  return c.json({ register });
});

legacyRegister.post('/register/open', async (c) => {
  const { opening_balance, description } = await c.req.json();
  const result = await c.get('cashRegister').openRegister(c.get('user').id, opening_balance, description);
  return c.json(result);
});

legacyRegister.post('/register/close', async (c) => {
  const { user_counted, description } = await c.req.json();
  const register = await c.get('cashRegister').getOpenRegisterByOperator(c.get('user').id);
  if (!register) throw new HTTPException(400, { message: 'Nenhum caixa aberto' });
  const result = await c.get('cashRegister').closeRegister(register.id, c.get('user').id, user_counted, description);
  return c.json(result);
});

legacyRegister.post('/register/transaction', async (c) => {
  const { type, amount, description, reference_id } = await c.req.json();
  const register = await c.get('cashRegister').getOpenRegisterByOperator(c.get('user').id);
  if (!register) throw new HTTPException(400, { message: 'Nenhum caixa aberto' });
  const result = await c.get('cashRegister').recordTransaction({
    register_id: register.id, type, amount, description, reference_id, operator_id: c.get('user').id
  });
  return c.json(result);
});

legacyRegister.get('/register/:id/transactions', async (c) => {
  const { limit = '50', offset = '0', type } = c.req.query();
  const transactions = await c.get('cashRegister').getTransactions(c.req.param('id'), {
    limit: parseInt(limit), offset: parseInt(offset), type: type as any
  });
  return c.json(transactions);
});

legacyRegister.get('/register/:id/summary', async (c) => {
  const summary = await c.get('cashRegister').getRegisterSummary(c.req.param('id'));
  if (!summary) return c.json({ error: 'Caixa não encontrado' }, 404);
  return c.json(summary);
});

app.route('/', legacyRegister);

// Legacy finance alias
const legacyFinance = new Hono<{ Bindings: Env; Variables: AppContext }>();
legacyFinance.use('*', authMiddleware);
legacyFinance.use('*', tenantMiddleware as any);
legacyFinance.use('*', injectTenantServices);

legacyFinance.get('/finance', async (c) => {
  requirePermission(c, 'financial:read');
  const { limit = '50', offset = '0', type, status, date_from, date_to } = c.req.query();
  const tenantId = c.get('tenantId');
  let where = 'WHERE tenant_id = ?';
  const params: (string | number)[] = [tenantId];
  if (type) { where += ' AND type = ?'; params.push(type); }
  if (status) { where += ' AND status = ?'; params.push(status); }
  if (date_from) { where += ' AND date >= ?'; params.push(date_from); }
  if (date_to) { where += ' AND date <= ?'; params.push(date_to); }
  const safeLimit = Math.min(Math.max(parseInt(limit) || 50, 1), 200);
  const safeOffset = Math.max(parseInt(offset) || 0, 0);
  const rows = await c.env.DB.prepare(`SELECT * FROM financial_records ${where} ORDER BY date DESC LIMIT ? OFFSET ?`).bind(...params, safeLimit, safeOffset).all();
  const countRow: any = await c.env.DB.prepare(`SELECT COUNT(*) as total FROM financial_records ${where}`).bind(...params).first();
  return c.json({ results: rows.results, total: Number(countRow?.total ?? 0) });
});

legacyFinance.post('/finance', async (c) => {
  requirePermission(c, 'financial:create');
  const data = await c.req.json();
  if (!data.description) return c.json({ error: 'Descrição é obrigatória' }, 400);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await c.env.DB.prepare(`INSERT INTO financial_records (id, tenant_id, type, description, amount, category, date, status, due_date, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, c.get('tenantId'), data.type ?? 'EXPENSE', data.description, Number(data.amount ?? 0), data.category ?? 'Outros', data.date ?? now, data.status ?? 'PENDING', data.due_date ?? null, data.notes ?? null, now, now).run();
  return c.json({ id }, 201);
});

legacyFinance.put('/finance/:id', async (c) => {
  requirePermission(c, 'financial:update');
  const data = await c.req.json();
  const allowed = ['type', 'description', 'amount', 'category', 'date', 'status', 'due_date', 'notes'];
  const fields: string[] = [];
  const values: (string | number | null)[] = [];
  for (const key of allowed) { if (data[key] !== undefined) { fields.push(`${key} = ?`); values.push(data[key]); } }
  if (fields.length === 0) return c.json({ success: true });
  fields.push('updated_at = ?');
  values.push(new Date().toISOString());
  values.push(c.req.param('id'));
  values.push(c.get('tenantId'));
  await c.env.DB.prepare(`UPDATE financial_records SET ${fields.join(', ')} WHERE id = ? AND tenant_id = ?`).bind(...values).run();
  return c.json({ success: true });
});

legacyFinance.delete('/finance/:id', async (c) => {
  requirePermission(c, 'financial:delete');
  await c.env.DB.prepare('DELETE FROM financial_records WHERE id = ? AND tenant_id = ?').bind(c.req.param('id'), c.get('tenantId')).run();
  return c.json({ success: true });
});

legacyFinance.get('/finance/summary/dashboard', async (c) => {
  requirePermission(c, 'financial:read');
  const { date_from, date_to } = c.req.query();
  let where = 'WHERE tenant_id = ?';
  const params: (string | number)[] = [c.get('tenantId')];
  if (date_from) { where += ' AND date >= ?'; params.push(date_from); }
  if (date_to) { where += ' AND date <= ?'; params.push(date_to); }
  const [incomeRow, expenseRow, pendingRow, overdueRow] = await Promise.all([
    c.env.DB.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM financial_records ${where} AND type = 'INCOME'`).bind(...params).first(),
    c.env.DB.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM financial_records ${where} AND type = 'EXPENSE'`).bind(...params).first(),
    c.env.DB.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM financial_records ${where} AND status = 'PENDING'`).bind(...params).first(),
    c.env.DB.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM financial_records ${where} AND status = 'OVERDUE'`).bind(...params).first(),
  ]);
  return c.json({ income: Number(incomeRow?.total ?? 0), expense: Number(expenseRow?.total ?? 0), net: Number(incomeRow?.total ?? 0) - Number(expenseRow?.total ?? 0), pending: Number(pendingRow?.total ?? 0), overdue: Number(overdueRow?.total ?? 0) });
});

app.route('/', legacyFinance);

// Legacy products (POST, PUT)
const legacyProducts = new Hono<{ Bindings: Env; Variables: AppContext }>();
legacyProducts.use('*', authMiddleware);
legacyProducts.use('*', tenantMiddleware as any);
legacyProducts.use('*', injectTenantServices);

legacyProducts.post('/products', async (c) => {
  requirePermission(c, 'products:create');
  const data = await c.req.json();
  if (data.stock !== undefined) return c.json({ error: 'Não é permitido definir estoque diretamente. Use /products/:id/stock/sale|supply|adjustment' }, 400);
  const validation = validateProductInput(data, false);
  if (!validation.ok) return c.json({ error: validation.error }, 400);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const insertData: Record<string, any> = { id, tenant_id: c.get('tenantId'), created_at: now, updated_at: now, created_by: c.get('user').is_global ? null : c.get('user').id };
  for (const key of PRODUCT_ALLOWED_FIELDS) { if (data[key] !== undefined) insertData[key] = data[key]; }
  insertData.stock ??= 0; insertData.min_stock ??= 0; insertData.origin ??= '0'; insertData.unit ??= 'UN'; insertData.is_active = insertData.is_active ?? 1;
  const cols = Object.keys(insertData);
  await c.env.DB.prepare(`INSERT INTO products (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...cols.map((col) => insertData[col])).run();
  return c.json({ id }, 201);
});

legacyProducts.put('/products/:id', async (c) => {
  requirePermission(c, 'products:update');
  const data = await c.req.json();
  if (data.stock !== undefined) return c.json({ error: 'Não é permitido definir estoque diretamente. Use /products/:id/stock/sale|supply|adjustment' }, 400);
  const validation = validateProductInput(data, true);
  if (!validation.ok) return c.json({ error: validation.error }, 400);
  const now = new Date().toISOString();
  const fields: string[] = [];
  const values: (string | number)[] = [];
  for (const [key, val] of Object.entries(data)) {
    if (PRODUCT_ALLOWED_FIELDS.has(key)) { fields.push(`${key} = ?`); values.push(val as string | number); }
  }
  if (fields.length === 0) return c.json({ success: true });
  fields.push('updated_at = ?');
  values.push(now);
  values.push(c.req.param('id'));
  values.push(c.get('tenantId'));
  await c.env.DB.prepare(`UPDATE products SET ${fields.join(', ')} WHERE id = ? AND tenant_id = ?`).bind(...values).run();
  return c.json({ success: true });
});

app.route('/', legacyProducts);

// Legacy customers (POST, PUT)
const legacyCustomers = new Hono<{ Bindings: Env; Variables: AppContext }>();
legacyCustomers.use('*', authMiddleware);
legacyCustomers.use('*', tenantMiddleware as any);
legacyCustomers.use('*', injectTenantServices);

legacyCustomers.post('/customers', async (c) => {
  requirePermission(c, 'customers:create');
  const data = await c.req.json();
  if (!data.name) return c.json({ error: 'Nome é obrigatório' }, 400);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await c.env.DB.prepare(`INSERT INTO customers (id, tenant_id, name, document, email, phone, address, credit_limit, current_debt, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?)`).bind(id, c.get('tenantId'), data.name, data.document ?? null, data.email ?? null, data.phone ?? null, data.address ?? null, Number(data.credit_limit ?? 0), now, now).run();
  return c.json({ id }, 201);
});

legacyCustomers.put('/customers/:id', async (c) => {
  requirePermission(c, 'customers:update');
  const data = await c.req.json();
  const fields: string[] = [];
  const values: (string | number | null)[] = [];
  for (const key of ['name', 'document', 'email', 'phone', 'address', 'credit_limit']) {
    if (data[key] !== undefined) { fields.push(`${key} = ?`); values.push(data[key]); }
  }
  if (data.is_active !== undefined) { fields.push('is_active = ?'); values.push(data.is_active ? 1 : 0); }
  if (fields.length === 0) return c.json({ success: true });
  fields.push('updated_at = ?');
  values.push(new Date().toISOString());
  values.push(c.req.param('id'));
  values.push(c.get('tenantId'));
  await c.env.DB.prepare(`UPDATE customers SET ${fields.join(', ')} WHERE id = ? AND tenant_id = ?`).bind(...values).run();
  return c.json({ success: true });
});

legacyCustomers.get('/customers', async (c) => {
  requirePermission(c, 'customers:read');
  const { limit = '50', offset = '0', search } = c.req.query();
  const tenantId = c.get('tenantId');
  let query = 'SELECT * FROM customers WHERE tenant_id = ? AND is_active = 1';
  const params: (string | number)[] = [tenantId];
  let countQuery = 'SELECT COUNT(*) as total FROM customers WHERE tenant_id = ? AND is_active = 1';
  const countParams: (string | number)[] = [tenantId];
  if (search) {
    query += ' AND (name LIKE ? OR document LIKE ? OR email LIKE ?)';
    countQuery += ' AND (name LIKE ? OR document LIKE ? OR email LIKE ?)';
    const term = `%${search}%`;
    params.push(term, term, term);
    countParams.push(term, term, term);
  }
  query += ' ORDER BY name LIMIT ? OFFSET ?';
  params.push(parseInt(limit), parseInt(offset));
  const rows = await c.env.DB.prepare(query).bind(...params).all();
  const countRow: any = await c.env.DB.prepare(countQuery).bind(...countParams).first();
  return c.json({ results: rows.results, total: Number(countRow?.total ?? 0) });
});

// Accept active=true/false for products list
const legacyProductsList = new Hono<{ Bindings: Env; Variables: AppContext }>();
legacyProductsList.use('*', authMiddleware);
legacyProductsList.use('*', tenantMiddleware as any);
legacyProductsList.use('*', injectTenantServices);
legacyProductsList.get('/products', async (c) => {
  requirePermission(c, 'products:read');
  const tenantId = c.get('tenantId');
  const { limit = '50', offset = '0', active = '1', search } = c.req.query();
  let activeParam = active;
  if (active === 'true') activeParam = '1';
  else if (active === 'false') activeParam = '0';
  let query = 'SELECT * FROM products WHERE tenant_id = ? AND is_active = ?';
  const params: (string | number)[] = [tenantId, parseInt(activeParam)];
  if (search) { query += ' AND (name LIKE ? OR code LIKE ? OR description LIKE ?)'; const term = `%${search}%`; params.push(term, term, term); }
  query += ' ORDER BY name LIMIT ? OFFSET ?';
  let countQuery = 'SELECT COUNT(*) as total FROM products WHERE tenant_id = ? AND is_active = ?';
  const countParams: (string | number)[] = [tenantId, parseInt(activeParam)];
  if (search) { countQuery += ' AND (name LIKE ? OR code LIKE ? OR description LIKE ?)'; const term = `%${search}%`; countParams.push(term, term, term); }
  params.push(parseInt(limit), parseInt(offset));
  const results = await c.env.DB.prepare(query).bind(...params).all();
  const countRow: any = await c.env.DB.prepare(countQuery).bind(...countParams).first();
  return c.json({ results: results.results, total: Number(countRow?.total ?? 0) });
});

app.route('/', legacyProductsList);
app.route('/', legacyCustomers);

// ============================================================================
// TENANT MANAGEMENT ROUTES (Global Admin only)
// ============================================================================

const tenantRoutes = new Hono<{ Bindings: Env; Variables: AppContext }>();
// Escopo restrito a /api/tenants/* para não interceptar as demais rotas /api (montadas em seguida)
tenantRoutes.use('/tenants', authMiddleware as any);
tenantRoutes.use('/tenants/*', authMiddleware as any);
tenantRoutes.use('/tenants', async (c, next) => {
  const user = c.get('user');
  if (!user.is_global || user.role !== 'SUPER_ADMIN') {
    return c.json({ error: 'Acesso restrito a SUPER_ADMIN global' }, 403);
  }
  return next();
});
tenantRoutes.use('/tenants/*', async (c, next) => {
  const user = c.get('user');
  if (!user.is_global || user.role !== 'SUPER_ADMIN') {
    return c.json({ error: 'Acesso restrito a SUPER_ADMIN global' }, 403);
  }
  return next();
});

// List all tenants
tenantRoutes.get('/tenants', async (c) => {
  const { limit = '50', offset = '0', status, search } = c.req.query();
  let where = 'WHERE 1=1';
  const params: (string | number)[] = [];
  if (status) { where += ' AND status = ?'; params.push(status); }
  if (search) {
    where += ' AND (corporate_name LIKE ? OR fantasy_name LIKE ? OR cnpj LIKE ? OR slug LIKE ?)';
    const term = `%${search}%`;
    params.push(term, term, term, term);
  }
  const safeLimit = Math.min(Math.max(parseInt(limit) || 50, 1), 200);
  const safeOffset = Math.max(parseInt(offset) || 0, 0);
  const rows = await c.env.MASTER_DB.prepare(
    `SELECT * FROM tenants ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`
  ).bind(...params, safeLimit, safeOffset).all();
  const countRow = await c.env.MASTER_DB.prepare(
    `SELECT COUNT(*) as total FROM tenants ${where}`
  ).bind(...params).first();
  return c.json({ results: rows.results, total: Number(countRow?.total ?? 0) });
});

// List global users available for tenant assignment (must be before /tenants/:identifier)
tenantRoutes.get('/tenants/global-users', async (c) => {
  const rows = await c.env.MASTER_DB.prepare(
    'SELECT id, name, email, role, is_active FROM global_users ORDER BY name'
  ).all();
  return c.json({ results: rows.results });
});

// Get tenant by ID or slug
tenantRoutes.get('/tenants/:identifier', async (c) => {
  const identifier = c.req.param('identifier');
  const tenant = await c.env.MASTER_DB.prepare(
    `SELECT * FROM tenants WHERE id = ? OR slug = ?`
  ).bind(identifier, identifier).first();
  if (!tenant) return c.json({ error: 'Tenant não encontrado' }, 404);
  return c.json(tenant);
});

// Create new tenant
tenantRoutes.post('/tenants', async (c) => {
  let createdTenantId: string | null = null;
  try {
    const body = await c.req.json();
    const {
      slug, corporate_name, fantasy_name, cnpj, ie, im, tax_regime,
      address, city, state, postal_code, phone, email,
      logo_url, primary_color, receipt_footer,
      fiscal_environment, nfe_series, nfce_series, csc_id, csc_token,
      acbr_host, acbr_port, pix_key, pix_key_type,
      plan, trial_days, max_users, max_products, max_registers,
      admin_name, admin_email, admin_password
    } = body;

    if (!slug || !corporate_name || !fantasy_name || !cnpj || !tax_regime || !address || !city || !state) {
      return c.json({ error: 'Campos obrigatórios: slug, corporate_name, fantasy_name, cnpj, tax_regime, address, city, state' }, 400);
    }
    if (!admin_name || !admin_email || !admin_password) {
      return c.json({ error: 'Usuário admin obrigatório: admin_name, admin_email, admin_password' }, 400);
    }
    if (admin_password.length < 6) return c.json({ error: 'Senha do admin deve ter pelo menos 6 caracteres' }, 400);

    const validPlans = ['TRIAL', 'STANDARD', 'PRO', 'ENTERPRISE'];
    if (plan !== undefined && !validPlans.includes(plan)) {
      return c.json({ error: `Plano inválido. Use: ${validPlans.join(', ')}` }, 400);
    }
    if (!['1', '2', '3', '4'].includes(String(tax_regime))) {
      return c.json({ error: 'Regime tributário inválido (use 1 a 4)' }, 400);
    }
    if (pix_key_type && !['CPF', 'CNPJ', 'EMAIL', 'PHONE', 'RANDOM'].includes(pix_key_type)) {
      return c.json({ error: 'pix_key_type inválido' }, 400);
    }
    if (fiscal_environment && !['1', '2'].includes(String(fiscal_environment))) {
      return c.json({ error: 'fiscal_environment inválido (1=produção, 2=homologação)' }, 400);
    }

  // Optional columns have CHECK constraints (postal_code length 8, email pattern);
  // store empty strings as NULL so omitting them never violates a CHECK.
  const emptyToNull = (v: any) => (v === '' || v === undefined ? null : v);
  const tenantId = `store-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  createdTenantId = tenantId;
  const now = new Date().toISOString();
  const trialDays = trial_days ?? 14;
  const trialEndsAt = new Date(Date.now() + trialDays * 24 * 60 * 60 * 1000).toISOString();
  const dbName = `pdv-tenant-${slug}`;

  // Check uniqueness
  const existing = await c.env.MASTER_DB.prepare('SELECT id FROM tenants WHERE slug = ? OR cnpj = ?')
    .bind(slug, cnpj.replace(/\D/g, '')).first();
  if (existing) return c.json({ error: `Tenant com slug "${slug}" ou CNPJ já existe` }, 409);

  const d1DatabaseId = `d1-${tenantId}`;
  const d1DatabaseName = dbName;

  // Insert tenant - exactly 39 columns matching table definition (cid 0-38)
  await c.env.MASTER_DB.prepare(`
    INSERT INTO tenants (
      id, slug, corporate_name, fantasy_name, cnpj, ie, im, tax_regime,
      address, city, state, postal_code, phone, email,
      d1_database_id, d1_database_name, d1_migrations_dir,
      logo_url, primary_color, receipt_footer,
      fiscal_environment, nfe_series, nfce_series, csc_id, csc_token,
      acbr_host, acbr_port, pix_key, pix_key_type,
      status, plan, trial_ends_at,
      max_users, max_products, max_registers,
      created_at, updated_at, created_by, updated_by
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?, ?
    )
  `).bind(
    tenantId,
    slug,
    corporate_name,
    fantasy_name,
    cnpj.replace(/\D/g, ''),
    emptyToNull(ie),
    emptyToNull(im),
    tax_regime,
    address,
    city,
    state,
    emptyToNull(postal_code),
    emptyToNull(phone),
    emptyToNull(email),
    `d1-${tenantId}`,
    `pdv-tenant-${slug}`,
    'migrations/tenant',
    emptyToNull(logo_url),
    primary_color || '#2563eb',
    emptyToNull(receipt_footer),
    fiscal_environment ?? '2',
    nfe_series ?? 1,
    nfce_series ?? 1,
    emptyToNull(csc_id),
    emptyToNull(csc_token),
    emptyToNull(acbr_host),
    acbr_port || 3434,
    emptyToNull(pix_key),
    emptyToNull(pix_key_type),
    'PENDING_SETUP',
    plan ?? 'TRIAL',
    trialEndsAt,
    max_users ?? 10,
    max_products ?? 5000,
    max_registers ?? 5,
    now,
    now,
    c.get('user').id,
    c.get('user').id
  ).run();

  // Create the tenant admin user, scoped by tenant_id in the shared database.
  // (Physical per-tenant D1 provisioning is manual/async for now.)
  const adminEmail = String(admin_email).trim().toLowerCase();
  const existingAdmin: any = await c.env.DB.prepare('SELECT id FROM users WHERE lower(email) = ?').bind(adminEmail).first();
  if (existingAdmin) {
    // Roll back the master rows created above so the operation is atomic from the client's view.
    await c.env.MASTER_DB.batch([
      c.env.MASTER_DB.prepare('DELETE FROM tenant_settings WHERE tenant_id = ?').bind(tenantId),
      c.env.MASTER_DB.prepare('DELETE FROM subscriptions WHERE tenant_id = ?').bind(tenantId),
      c.env.MASTER_DB.prepare('DELETE FROM tenant_user_assignments WHERE tenant_id = ?').bind(tenantId),
      c.env.MASTER_DB.prepare('DELETE FROM tenants WHERE id = ?').bind(tenantId),
    ]);
    return c.json({ error: 'E-mail do admin já cadastrado' }, 409);
  }

  const adminUserId = crypto.randomUUID();
  const adminPasswordHash = await hashPassword(admin_password);
  await c.env.DB.prepare(`
    INSERT INTO users (id, name, email, password_hash, role, is_active, must_change_password, token_version, created_at, updated_at, created_by, tenant_id)
    VALUES (?, ?, ?, ?, 'ADMIN', 1, 1, 0, ?, ?, NULL, ?)
  `).bind(adminUserId, String(admin_name).trim(), adminEmail, adminPasswordHash, now, now, tenantId).run();

  // Assign creator as OWNER (somente o primeiro tenant vira o tenant padrão do usuário global)
  const existingDefault: any = await c.env.MASTER_DB.prepare(
    'SELECT 1 AS x FROM tenant_user_assignments WHERE global_user_id = ? AND is_default = 1 LIMIT 1'
  ).bind(c.get('user').id).first();
  await c.env.MASTER_DB.prepare(`
    INSERT INTO tenant_user_assignments (id, tenant_id, global_user_id, tenant_role, is_default, assigned_at, assigned_by)
    VALUES (?, ?, ?, 'OWNER', ?, ?, ?)
  `).bind(crypto.randomUUID(), tenantId, c.get('user').id, existingDefault ? 0 : 1, now, c.get('user').id).run();

  // Default tenant settings
  await c.env.MASTER_DB.prepare(`
    INSERT INTO tenant_settings (id, tenant_id, key, value, description, is_system, created_at, updated_at, created_by)
    VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)
  `).bind(crypto.randomUUID(), tenantId, 'company', JSON.stringify({
    corporateName: corporate_name, fantasyName: fantasy_name, cnpj: cnpj, ie,
    taxRegime: tax_regime, address, city, state, postalCode: postal_code, phone
  }), 'Dados da empresa', now, now, c.get('user').id).run();

  await c.env.MASTER_DB.prepare(`
    INSERT INTO tenant_settings (id, tenant_id, key, value, description, is_system, created_at, updated_at, created_by)
    VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)
  `).bind(crypto.randomUUID(), tenantId, 'fiscal', JSON.stringify({
    environment: fiscal_environment ?? '2', nfeSeries: nfe_series ?? 1,
    nfceSeries: nfce_series ?? 1, cscId: csc_id, cscToken: csc_token
  }), 'Configurações fiscais', now, now, c.get('user').id).run();

  await c.env.MASTER_DB.prepare(`
    INSERT INTO tenant_settings (id, tenant_id, key, value, description, is_system, created_at, updated_at, created_by)
    VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)
  `).bind(crypto.randomUUID(), tenantId, 'payment', JSON.stringify({
    pixKey: pix_key, pixKeyType: pix_key_type ?? 'CNPJ'
  }), 'Configurações de pagamento', now, now, c.get('user').id).run();

  await c.env.MASTER_DB.prepare(`
    INSERT INTO tenant_settings (id, tenant_id, key, value, description, is_system, created_at, updated_at, created_by)
    VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
  `).bind(crypto.randomUUID(), tenantId, 'system', JSON.stringify({ version: '1.0.0', syncEnabled: true, cacheEnabled: true }), 'Sistema', now, now, c.get('user').id).run();

  // Subscription trial
  await c.env.MASTER_DB.prepare(`
    INSERT INTO subscriptions (id, tenant_id, plan, status, billing_cycle, price_cents, currency, current_period_start, current_period_end, trial_ends_at, provider)
    VALUES (?, ?, ?, 'TRIALING', 'MONTHLY', 0, 'BRL', ?, ?, ?, 'MANUAL')
  `).bind(crypto.randomUUID(), tenantId, plan ?? 'TRIAL', now, trialEndsAt, trialEndsAt).run();

  // Audit log
  const clientIp = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  await c.env.MASTER_DB.prepare(`
    INSERT INTO master_audit_logs (id, global_user_id, action, resource_type, resource_id, tenant_id, details, ip_address, user_agent, severity)
    VALUES (?, ?, 'tenant_created', 'tenant', ?, ?, ?, ?, ?, 'INFO')
  `).bind(
    crypto.randomUUID(), c.get('user').id, tenantId, tenantId, JSON.stringify({ slug, cnpj }), clientIp, c.req.header('user-agent') || ''
  ).run();

  const tenant = await c.env.MASTER_DB.prepare('SELECT * FROM tenants WHERE id = ?').bind(tenantId).first();
  return c.json({ tenant, adminUserId }, 201);
    } catch (err) {
      console.error('[Tenant POST] Error:', err);
      if (createdTenantId) {
        try {
          await c.env.DB.prepare('DELETE FROM users WHERE tenant_id = ?').bind(createdTenantId).run();
          await c.env.MASTER_DB.batch([
            c.env.MASTER_DB.prepare('DELETE FROM tenant_settings WHERE tenant_id = ?').bind(createdTenantId),
            c.env.MASTER_DB.prepare('DELETE FROM subscriptions WHERE tenant_id = ?').bind(createdTenantId),
            c.env.MASTER_DB.prepare('DELETE FROM tenant_user_assignments WHERE tenant_id = ?').bind(createdTenantId),
            c.env.MASTER_DB.prepare('DELETE FROM master_audit_logs WHERE tenant_id = ?').bind(createdTenantId),
            c.env.MASTER_DB.prepare('DELETE FROM tenants WHERE id = ?').bind(createdTenantId),
          ]);
        } catch (cleanupErr) {
          console.error('[Tenant POST] Cleanup failed:', cleanupErr);
        }
      }
      return c.json({ error: 'Erro interno do servidor' }, 500);
    }
  });

// Update tenant
tenantRoutes.patch('/tenants/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json();
  const tenant = await c.env.MASTER_DB.prepare('SELECT * FROM tenants WHERE id = ?').bind(id).first();
  if (!tenant) return c.json({ error: 'Tenant não encontrado' }, 404);

  const fields: string[] = [];
  const values: (string | number | null)[] = [];

  const allowed = ['slug', 'corporate_name', 'fantasy_name', 'ie', 'im', 'tax_regime', 'address', 'city', 'state', 'postal_code', 'phone', 'email', 'logo_url', 'primary_color', 'receipt_footer', 'fiscal_environment', 'nfe_series', 'nfce_series', 'csc_id', 'csc_token', 'acbr_host', 'acbr_port', 'pix_key', 'pix_key_type', 'status', 'plan', 'max_users', 'max_products', 'max_registers'];
  const nullableFields = new Set(['ie', 'im', 'postal_code', 'phone', 'email', 'logo_url', 'receipt_footer', 'csc_id', 'csc_token', 'acbr_host', 'pix_key', 'pix_key_type']);
  for (const key of allowed) {
    if (body[key] !== undefined) {
      fields.push(`${key} = ?`);
      values.push(nullableFields.has(key) && body[key] === '' ? null : body[key]);
    }
  }
  if (fields.length === 0) return c.json({ success: true });

  const enumChecks: Record<string, string[]> = {
    status: ['ACTIVE', 'INACTIVE', 'SUSPENDED', 'PENDING_SETUP'],
    plan: ['TRIAL', 'STANDARD', 'PRO', 'ENTERPRISE'],
    tax_regime: ['1', '2', '3', '4'],
    fiscal_environment: ['1', '2'],
    pix_key_type: ['CPF', 'CNPJ', 'EMAIL', 'PHONE', 'RANDOM'],
  };
  for (const [key, allowedValues] of Object.entries(enumChecks)) {
    if (body[key] !== undefined && !allowedValues.includes(String(body[key]))) {
      return c.json({ error: `Valor inválido para ${key}. Use: ${allowedValues.join(', ')}` }, 400);
    }
  }

  fields.push('updated_at = ?');
  values.push(new Date().toISOString());
  values.push(id);

  try {
    await c.env.MASTER_DB.prepare(`UPDATE tenants SET ${fields.join(', ')} WHERE id = ?`).bind(...values).run();
  } catch (err) {
    console.error('[Tenant PATCH] Error:', err);
    return c.json({ error: 'Não foi possível atualizar o tenant' }, 400);
  }
  const updated = await c.env.MASTER_DB.prepare('SELECT * FROM tenants WHERE id = ?').bind(id).first();
  return c.json({ success: true, tenant: updated });
});

// Get tenant users
tenantRoutes.get('/tenants/:id/users', async (c) => {
  const id = c.req.param('id');
  const rows = await c.env.MASTER_DB.prepare(`
    SELECT tua.*, gu.name, gu.email, gu.role as global_role
    FROM tenant_user_assignments tua
    JOIN global_users gu ON gu.id = tua.global_user_id
    WHERE tua.tenant_id = ?
  `).bind(id).all();
  return c.json({ results: rows.results });
});

// Assign user to tenant
tenantRoutes.post('/tenants/:id/users', async (c) => {
  const id = c.req.param('id');
  const { global_user_id, tenant_role, is_default } = await c.req.json();
  if (!global_user_id || !tenant_role) return c.json({ error: 'global_user_id e tenant_role obrigatórios' }, 400);
  const allowedRoles = ['OWNER', 'ADMIN', 'MANAGER', 'CASHIER', 'VIEWER'];
  if (!allowedRoles.includes(String(tenant_role))) {
    return c.json({ error: `tenant_role inválido. Use: ${allowedRoles.join(', ')}` }, 400);
  }
  const [tenant, globalUser] = await Promise.all([
    c.env.MASTER_DB.prepare('SELECT id FROM tenants WHERE id = ?').bind(id).first(),
    c.env.MASTER_DB.prepare('SELECT id FROM global_users WHERE id = ?').bind(global_user_id).first(),
  ]);
  if (!tenant) return c.json({ error: 'Tenant não encontrado' }, 404);
  if (!globalUser) return c.json({ error: 'Usuário global não encontrado' }, 404);

  const now = new Date().toISOString();
  await c.env.MASTER_DB.prepare(`
    INSERT INTO tenant_user_assignments (id, tenant_id, global_user_id, tenant_role, is_default, assigned_at, assigned_by)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(tenant_id, global_user_id) DO UPDATE SET tenant_role = excluded.tenant_role, is_default = excluded.is_default, assigned_at = excluded.assigned_at, assigned_by = excluded.assigned_by
  `).bind(crypto.randomUUID(), id, global_user_id, tenant_role, is_default ? 1 : 0, now, c.get('user').id).run();

  return c.json({ success: true });
});

// Remove user from tenant
tenantRoutes.delete('/tenants/:id/users/:globalUserId', async (c) => {
  const id = c.req.param('id');
  const globalUserId = c.req.param('globalUserId');
  await c.env.MASTER_DB.prepare('DELETE FROM tenant_user_assignments WHERE tenant_id = ? AND global_user_id = ?').bind(id, globalUserId).run();
  return c.json({ success: true });
});

// Get tenant settings
tenantRoutes.get('/tenants/:id/settings', async (c) => {
  const id = c.req.param('id');
  const rows = await c.env.MASTER_DB.prepare('SELECT key, value FROM tenant_settings WHERE tenant_id = ?').bind(id).all<{ key: string; value: string }>();
  const result: Record<string, any> = {};
  for (const row of rows.results) {
    try { result[row.key] = JSON.parse(row.value); } catch { result[row.key] = row.value; }
  }
  return c.json(result);
});

// Update tenant setting
tenantRoutes.patch('/tenants/:id/settings/:key', async (c) => {
  const id = c.req.param('id');
  const key = c.req.param('key');
  const { value } = await c.req.json();
  const now = new Date().toISOString();
  await c.env.MASTER_DB.prepare(`
    INSERT INTO tenant_settings (id, tenant_id, key, value, updated_at, updated_by)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by
  `).bind(crypto.randomUUID(), id, key, JSON.stringify(value), now, c.get('user').id).run();
  return c.json({ success: true });
});

// Get tenant subscriptions
tenantRoutes.get('/tenants/:id/subscriptions', async (c) => {
  const id = c.req.param('id');
  const rows = await c.env.MASTER_DB.prepare('SELECT * FROM subscriptions WHERE tenant_id = ? ORDER BY created_at DESC').bind(id).all();
  return c.json({ results: rows.results });
});

// Get tenant invoices
tenantRoutes.get('/tenants/:id/invoices', async (c) => {
  const id = c.req.param('id');
  const rows = await c.env.MASTER_DB.prepare('SELECT * FROM invoices WHERE tenant_id = ? ORDER BY created_at DESC').bind(id).all();
  return c.json({ results: rows.results });
});

// Get tenant audit logs
tenantRoutes.get('/tenants/:id/audit', async (c) => {
  const id = c.req.param('id');
  const { limit = '50', offset = '0' } = c.req.query();
  const rows = await c.env.MASTER_DB.prepare(
    `SELECT * FROM master_audit_logs WHERE tenant_id = ? ORDER BY timestamp DESC LIMIT ? OFFSET ?`
  ).bind(id, parseInt(limit), parseInt(offset)).all();
  const countRow = await c.env.MASTER_DB.prepare(`SELECT COUNT(*) as total FROM master_audit_logs WHERE tenant_id = ?`).bind(id).first();
  return c.json({ results: rows.results, total: Number(countRow?.total ?? 0) });
});

// Delete tenant (soft delete)
tenantRoutes.delete('/tenants/:id', async (c) => {
  const id = c.req.param('id');
  const tenant = await c.env.MASTER_DB.prepare('SELECT id FROM tenants WHERE id = ?').bind(id).first();
  if (!tenant) return c.json({ error: 'Tenant n\u00e3o encontrado' }, 404);
  await c.env.MASTER_DB.prepare('UPDATE tenants SET status = \'INACTIVE\', updated_at = ? WHERE id = ?')
    .bind(new Date().toISOString(), id).run();
  return c.json({ success: true });
});

app.route('/api', tenantRoutes);

// ============================================================================
// MAIN API ROUTES
// ============================================================================

app.route('/api', api);

// ============================================================================
// QUEUE CONSUMERS (Background Jobs)
// ============================================================================

// Fiscal Queue Consumer
// Mensagem: { sale_id, action: 'emit' | 'cancel', chave?, justificativa? }
export async function fiscalQueueConsumer(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    try {
      const { sale_id, action = 'emit', chave, justificativa } = (message.body ?? {}) as {
        sale_id?: string;
        action?: 'emit' | 'cancel';
        chave?: string;
        justificativa?: string;
      };

      if (!sale_id) {
        console.warn('[FISCAL] Mensagem sem sale_id:', message.body);
        message.ack();
        continue;
      }

      const saleTenant: any = await env.DB.prepare('SELECT tenant_id FROM sales WHERE id = ?').bind(sale_id).first();
      const service = new FiscalService({ ...env, tenantId: saleTenant?.tenant_id ?? 'tenant-default-001' });

      if (action === 'cancel') {
        const record: any = chave ? null : await service.getNFCeBySale(sale_id);
        const chaveAcesso = chave ?? record?.chave_acesso;
        if (!chaveAcesso) {
          console.warn(`[FISCAL] Cancelamento sem chave para a venda ${sale_id}`);
          message.ack();
          continue;
        }
        const result = await service.cancelNFCe(chaveAcesso, justificativa ?? 'Cancelamento solicitado');
        console.log(`[FISCAL] cancel sale ${sale_id}: success=${result.success}`);
        if (result.success) message.ack();
        else message.retry();
        continue;
      }

      const result = await service.emitSaleNFCe(sale_id);
      console.log(`[FISCAL] emit sale ${sale_id}: success=${result.success} message=${result.message}`);
      // 409 = venda já autorizada/em processamento/cancelada: não faz sentido reprocessar.
      if (result.success || result.httpStatus === 409) message.ack();
      else message.retry();
    } catch (err) {
      console.error('[FISCAL] Error:', err);
      message.retry();
    }
  }
}

// Sync Queue Consumer
export async function syncQueueConsumer(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    try {
      const { device_id, operations } = message.body as { device_id: string; operations: any[] };
      // TODO: Processar sync_queue, resolver conflitos
      console.log(`[SYNC] Device ${device_id}: ${operations.length} ops`);
      message.ack();
    } catch (err) {
      console.error('[SYNC] Error:', err);
      message.retry();
    }
  }
}

// ============================================================================
// QUEUE CONSUMERS / CRONS - Comentados até implementação
// ============================================================================

// Sync Queue Consumer (desabilitado - implementar quando necessário)
// export async function syncQueueConsumer(batch: MessageBatch<unknown>, env: Env): Promise<void> {
//   for (const message of batch.messages) {
//     try {
//       const { device_id, operations } = message.body as { device_id: string; operations: any[] };
//       // TODO: Processar sync_queue, resolver conflitos
//       console.log(`[SYNC] Device ${device_id}: ${operations.length} ops`);
//       message.ack();
//     } catch (err) {
//       console.error('[SYNC] Error:', err);
//       message.retry();
//     }
//   }
// }

// Report Queue Consumer (desabilitado - implementar quando necessário)
// export async function reportQueueConsumer(batch: MessageBatch<unknown>, env: Env): Promise<void> {
//   for (const message of batch.messages) {
//     try {
//       const { type, params, recipient } = message.body as { type: string; params: any; recipient: string };
//       // TODO: Gerar relatório PDF/Excel, enviar por email
//       console.log(`[REPORT] ${type} for ${recipient}`);
//       message.ack();
//     } catch (err) {
//       console.error('[REPORT] Error:', err);
//       message.retry();
//     }
//   }
// }

// Daily Close Cron (desabilitado - implementar quando necessário)
// export async function dailyClose(env: Env): Promise<void> {
//   console.log('[CRON] Daily close started');
//   // TODO: Fechar caixas abertos automaticamente, gerar relatórios diários
// }

// Sync Offline Cron (desabilitado - implementar quando necessário)
// export async function syncOffline(env: Env): Promise<void> {
//   console.log('[CRON] Offline sync triggered');
//   // TODO: Enfileirar dispositivos offline para sync
// }

// Weekly Backup Cron: exporta todas as tabelas do D1 (JSON) para o
// BACKUP_BUCKET no R2. Restauração: scripts/restore-d1-backup.mjs gera o SQL
// de INSERTs a partir deste JSON (ver PRODUCAO-CLOUDFLARE.md).
export async function weeklyBackup(env: Env): Promise<void> {
  console.log('[CRON] Weekly backup started');
  const startedAt = new Date();
  const { results: tableRows } = await env.DB.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%\\_fts%' ESCAPE '\\'
      AND name != 'd1_migrations'
    ORDER BY name
  `).all<{ name: string }>();

  const tables: Record<string, unknown[]> = {};
  for (const { name } of tableRows) {
    try {
      const { results } = await env.DB.prepare(`SELECT * FROM "${name}" LIMIT 100000`).all();
      tables[name] = results;
    } catch (err) {
      console.error(`[CRON] Backup: falha ao exportar tabela ${name}:`, err);
      tables[name] = [];
    }
  }

  const payload = {
    exportedAt: startedAt.toISOString(),
    source: 'pdv-master-prod',
    format: 'pdv-d1-backup-v1',
    tables,
  };
  const date = startedAt.toISOString().slice(0, 10);
  const key = `d1-backup/${date}/backup-${startedAt.toISOString().replace(/[:.]/g, '-')}.json`;
  await env.BACKUP_BUCKET.put(key, JSON.stringify(payload), {
    httpMetadata: { contentType: 'application/json' },
    customMetadata: { exportedAt: payload.exportedAt, source: payload.source },
  });
  const totalRows = Object.values(tables).reduce((acc, rows) => acc + rows.length, 0);
  console.log(`[CRON] Weekly backup done: ${key} (${Object.keys(tables).length} tabelas, ${totalRows} linhas)`);
}

// ============================================================================
// ERROR HANDLING
// ============================================================================

app.onError((err, c) => {
  console.error('[ERROR]', err);
  if (err instanceof HTTPException) {
    return c.json({ error: err.message }, err.status);
  }
  const message = err instanceof Error ? err.message : '';
  if (message.includes('negada') || message.startsWith('Role insuficiente')) {
    return c.json({ error: message }, 403);
  }
  return c.json({ error: 'Erro interno do servidor' }, 500);
});

app.notFound((c) => c.json({ error: 'Rota não encontrada' }, 404));

// ============================================================================
// EXPORTS
// ============================================================================

// Durable Object exportado para compatibilidade (não usado atualmente, mantido para futura implementação)
export { CashRegisterDurableObject } from './durable-objects/CashRegisterDurableObject';

export default {
  fetch: app.fetch,
  async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    switch (batch.queue) {
      case 'pdv-fiscal':
        await fiscalQueueConsumer(batch, env);
        break;
      // case 'pdv-sync':
      //   await syncQueueConsumer(batch, env);
      //   break;
      // case 'pdv-reports':
      //   await reportQueueConsumer(batch, env);
      //   break;
      default:
        console.warn(`[QUEUE] Fila desconhecida: ${batch.queue}`);
        for (const message of batch.messages) message.ack();
    }
  },
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    switch (controller.cron) {
      case '0 3 * * 1':
        await weeklyBackup(env);
        break;
      default:
        console.warn(`[CRON] Expressão não mapeada: ${controller.cron}`);
    }
  },
} satisfies ExportedHandler<Env>;

export type { Env, AppContext };