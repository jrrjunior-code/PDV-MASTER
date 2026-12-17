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
import { authMiddleware, requirePermission, requireRole, generateTokens, refreshAccessToken, invalidateUserTokens, AuthContext, AuthUser } from './middleware/auth';
import { InventoryService } from './services/inventory';
import { CashRegisterService } from './services/cashRegister';
import { hashPassword, verifyPassword } from './services/auth';
import { FiscalService } from './services/fiscalService';
import { createAcbrService } from './services/acbrService';

// ============================================================================
// TIPOS DE AMBIENTE
// ============================================================================

interface Env {
  // D1
  DB: D1Database;

  // R2
  ASSETS_BUCKET: R2Bucket;
  BACKUP_BUCKET: R2Bucket;

  // KV
  CACHE_KV: KVNamespace;
  SESSION_KV: KVNamespace;
  RATE_LIMIT_KV: KVNamespace;

  // Queues
  FISCAL_QUEUE: Queue;
  SYNC_QUEUE: Queue;
  REPORT_QUEUE: Queue;

  // Durable Objects
  CASH_REGISTER_DO: DurableObjectNamespace;

  // Hyperdrive (opcional)
  HYPERDRIVE?: Hyperdrive;

  // AI / Vectorize
  AI: Ai;
  VECTORIZE: VectorizeIndex;
  AI_GATEWAY: AiGateway;

  // Analytics
  ANALYTICS: AnalyticsEngineDataset;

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
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_KEY?: string;
}

// Estende Hono com nossas variáveis de context
type AppContext = AuthContext & {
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

// Injeta services no context
app.use('*', async (c, next) => {
  c.set('inventory', new InventoryService(c.env.DB));
  c.set('cashRegister', new CashRegisterService(c.env.DB));
  await next();
});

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
    reports: '/api/reports',
    settings: '/api/settings',
    fiscal: '/api/fiscal/status',
  },
});
app.get('/', apiInfo);
app.get('/api', apiInfo);
app.get('/api/', apiInfo);

// ============================================================================
// ROTAS PÚBLICAS (Auth opcional)
// ============================================================================

const publicRoutes = new Hono<{ Bindings: Env; Variables: Partial<AppContext> }>();
publicRoutes.get('/products/search', async (c) => {
  const q = c.req.query('q')?.trim();
  if (!q || q.length < 2) return c.json({ results: [] });

  // Busca FTS5
  const results = await c.env.DB.prepare(`
    SELECT p.id, p.code, p.name, p.price, p.stock, p.unit, p.image_url,
           snippet(products_fts, 1, '<mark>', '</mark>', '...', 32) as snippet
    FROM products_fts
    JOIN products p ON products_fts.rowid = p.rowid
    WHERE products_fts MATCH ? AND p.is_active = 1
    ORDER BY rank
    LIMIT 20
  `).bind(q).all();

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
  };
}

authPublic.post('/login', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const email = String(body.email ?? '').trim().toLowerCase();
  const password = String(body.password ?? '');

  if (!email || !password) {
    return c.json({ error: 'E-mail e senha são obrigatórios' }, 400);
  }

  const row: any = await c.env.DB.prepare(
    'SELECT id, name, email, password_hash, role, is_active, must_change_password, token_version FROM users WHERE lower(email) = ?'
  ).bind(email).first();

  const ok = row ? await verifyPassword(password, row.password_hash) : false;
  if (!row || !ok) {
    return c.json({ error: 'Credenciais inválidas' }, 401);
  }
  if (!row.is_active) {
    return c.json({ error: 'Usuário inativo' }, 403);
  }

  const user: AuthUser = normalizeUser(row) as AuthUser;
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

app.route('/api/auth', authPublic);

// ============================================================================
// ROTAS AUTENTICADAS
// ============================================================================

const api = new Hono<{ Bindings: Env; Variables: AppContext }>();
api.use('*', authMiddleware);

// ---- Auth / User ----
api.get('/auth/me', (c) => {
  const user = c.get('user');
  return c.json({ user: normalizeUser(user) });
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
  const { limit = '50', offset = '0', search } = c.req.query();
  let query = 'SELECT id, name, email, role, is_active, must_change_password, token_version, created_at FROM users WHERE 1=1';
  const params: (string | number)[] = [];
  if (search) {
    query += ' AND (name LIKE ? OR email LIKE ?)';
    const term = `%${search}%`;
    params.push(term, term);
  }
  query += ' ORDER BY name LIMIT ? OFFSET ?';
  params.push(parseInt(limit), parseInt(offset));
  const rows = await c.env.DB.prepare(query).bind(...params).all();
  const countRow: any = await c.env.DB.prepare('SELECT COUNT(*) as total FROM users').first();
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

  await c.env.DB.prepare(`
    INSERT INTO users (id, name, email, password_hash, role, is_active, must_change_password, token_version, created_at, updated_at, created_by)
    VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)
  `).bind(id, name, email, passwordHash, role, data.is_active === false ? 0 : 1, now, now, c.get('user').id).run();

  return c.json({ id }, 201);
});

api.patch('/users/:id', async (c) => {
  const current = c.get('user');
  const targetId = c.req.param('id');
  if (current.id !== targetId) requirePermission(c, 'users:update');
  const data = await c.req.json();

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

  await c.env.DB.prepare(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`).bind(...values).run();
  return c.json({ success: true });
});

api.delete('/users/:id', async (c) => {
  requirePermission(c, 'users:delete');
  const targetId = c.req.param('id');
  if (targetId === c.get('user').id) return c.json({ error: 'Não é possível excluir o próprio usuário' }, 400);
  await c.env.DB.prepare('UPDATE users SET is_active = 0, updated_at = ? WHERE id = ?')
    .bind(new Date().toISOString(), targetId).run();
  return c.json({ success: true });
});

// ---- Products ----
api.get('/products', async (c) => {
  requirePermission(c, 'products:read');
  const { limit = '50', offset = '0', active = '1', search } = c.req.query();
  
  let query = 'SELECT * FROM products WHERE is_active = ?';
  const params: (string | number)[] = [parseInt(active)];
  
  if (search) {
    query += ' AND (name LIKE ? OR code LIKE ? OR description LIKE ?)';
    const term = `%${search}%`;
    params.push(term, term, term);
  }
  
  query += ' ORDER BY name LIMIT ? OFFSET ?';
  
  let countQuery = 'SELECT COUNT(*) as total FROM products WHERE is_active = ?';
  const countParams: (string | number)[] = [parseInt(active)];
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

api.get('/products/search', async (c) => {
  requirePermission(c, 'products:read');
  const q = c.req.query('q')?.trim();
  if (!q || q.length < 2) return c.json({ results: [] });

  try {
    // Busca FTS5
    const results = await c.env.DB.prepare(`
      SELECT p.id, p.code, p.name, p.price, p.stock, p.unit, p.image_url,
             snippet(products_fts, 1, '<mark>', '</mark>', '...', 32) as snippet
      FROM products_fts
      JOIN products p ON products_fts.rowid = p.rowid
      WHERE products_fts MATCH ? AND p.is_active = 1
      ORDER BY rank
      LIMIT 20
    `).bind(q).all();
    return c.json({ results: results.results });
  } catch {
    // Fallback LIKE para consultas que o FTS5 não aceita (ex.: símbolos)
    const term = `%${q}%`;
    const results = await c.env.DB.prepare(`
      SELECT id, code, name, price, stock, unit, image_url, NULL as snippet
      FROM products
      WHERE is_active = 1 AND (name LIKE ? OR code LIKE ? OR description LIKE ?)
      ORDER BY name
      LIMIT 20
    `).bind(term, term, term).all();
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
  const product = await c.env.DB.prepare('SELECT * FROM products WHERE id = ?')
    .bind(c.req.param('id')).first();
  if (!product) throw new HTTPException(404, { message: 'Produto não encontrado' });
  return c.json(product);
});

api.post('/products', async (c) => {
  requirePermission(c, 'products:create');
  const data = await c.req.json();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  
  await c.env.DB.prepare(`
    INSERT INTO products (id, code, name, price, cost, stock, min_stock, ncm, cest, origin, tax_group, unit, barcode, description, is_active, image_url, created_at, updated_at, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
  `).bind(
    id, data.code, data.name, data.price, data.cost ?? 0, data.stock ?? 0, data.min_stock ?? 0,
    data.ncm, data.cest, data.origin ?? '0', data.tax_group, data.unit ?? 'UN',
    data.barcode, data.description, data.image_url, now, now, c.get('user').id
  ).run();
  
  return c.json({ id }, 201);
});

api.patch('/products/:id', async (c) => {
  requirePermission(c, 'products:update');
  const data = await c.req.json();
  const now = new Date().toISOString();
  
  // Build dynamic update
  const fields: string[] = [];
  const values: (string | number)[] = [];
  
  for (const [key, val] of Object.entries(data)) {
    if (key !== 'id' && key !== 'created_at' && key !== 'created_by') {
      fields.push(`${key} = ?`);
      values.push(val as string | number);
    }
  }
  fields.push('updated_at = ?');
  values.push(now);
  values.push(c.req.param('id'));
  
  await c.env.DB.prepare(`UPDATE products SET ${fields.join(', ')} WHERE id = ?`).bind(...values).run();
  return c.json({ success: true });
});

api.delete('/products/:id', async (c) => {
  requirePermission(c, 'products:delete');
  await c.env.DB.prepare('UPDATE products SET is_active = 0, updated_at = ? WHERE id = ?')
    .bind(new Date().toISOString(), c.req.param('id')).run();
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
  requirePermission(c, 'cash_register:read');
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
  const summary = await c.get('cashRegister').getTransactionSummary(c.req.param('id'));
  return c.json(summary);
});

api.get('/cash-register/:id/validate', async (c) => {
  requirePermission(c, 'cash_register:read');
  const validation = await c.get('cashRegister').validateRegisterIntegrity(c.req.param('id'));
  return c.json(validation);
});

// ---- Sales ----
api.get('/sales', async (c) => {
  requirePermission(c, 'sales:read');
  const { limit = '50', offset = '0', date_from, date_to, operator_id, customer_id, payment_method } = c.req.query();
  
  let query = 'SELECT * FROM v_sales_detail WHERE 1=1';
  const params: (string | number)[] = [];
  
  if (date_from) { query += ' AND date >= ?'; params.push(date_from); }
  if (date_to) { query += ' AND date <= ?'; params.push(date_to); }
  if (operator_id) { query += ' AND operator_id = ?'; params.push(operator_id); }
  if (customer_id) { query += ' AND customer_id = ?'; params.push(customer_id); }
  if (payment_method) { query += ' AND payment_method = ?'; params.push(payment_method); }
  
  query += ' ORDER BY date DESC LIMIT ? OFFSET ?';
  params.push(parseInt(limit), parseInt(offset));
  
  const results = await c.env.DB.prepare(query).bind(...params).all();
  const countRow: any = await c.env.DB.prepare('SELECT COUNT(*) as total FROM sales WHERE 1=1').first();
  return c.json({ results: results.results, total: Number(countRow?.total ?? 0) });
});

api.post('/sales', async (c) => {
  requirePermission(c, 'sales:create');
  const data = await c.req.json();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  
  // Idempotency
  if (data.request_id) {
    const existing = await c.env.DB.prepare(
      'SELECT id FROM sales WHERE operator_id = ? AND request_id = ?'
    ).bind(c.get('user').id, data.request_id).first();
    if (existing) return c.json({ id: existing.id, duplicate: true });
  }
  
  await c.env.DB.prepare(`
    INSERT INTO sales (id, total, subtotal, discount, payment_method, customer_id, operator_id, register_id, request_id, request_hash, date, created_at, fiscal_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')
  `).bind(
    id, data.total, data.subtotal, data.discount ?? 0, data.payment_method,
    data.customer_id, c.get('user').id, data.register_id, data.request_id, data.request_hash, data.date ?? now, now
  ).run();
  
  // Items
  if (data.items?.length) {
    const batch = data.items.map((item: any) => c.env.DB.prepare(`
      INSERT INTO sale_items (id, sale_id, product_id, quantity, unit_price, discount, total, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(crypto.randomUUID(), id, item.product_id, item.quantity, item.unit_price, item.discount ?? 0, item.total, now));
    await c.env.DB.batch(batch);
  }
  
  // Payments (split)
  if (data.payments?.length) {
    const batch = data.payments.map((p: any) => c.env.DB.prepare(`
      INSERT INTO sale_payments (id, sale_id, method, amount) VALUES (?, ?, ?, ?)
    `).bind(crypto.randomUUID(), id, p.method, p.amount));
    await c.env.DB.batch(batch);
  }
  
  return c.json({ id }, 201);
});

api.get('/sales/:id', async (c) => {
  requirePermission(c, 'sales:read');
  const sale: any = await c.env.DB.prepare('SELECT * FROM v_sales_detail WHERE id = ?')
    .bind(c.req.param('id')).first();
  if (!sale) throw new HTTPException(404, { message: 'Venda não encontrada' });

  const items = await c.env.DB.prepare(`
    SELECT si.*, p.name as product_name, p.code as product_code
    FROM sale_items si
    LEFT JOIN products p ON si.product_id = p.id
    WHERE si.sale_id = ?
  `).bind(sale.id).all();
  const payments = await c.env.DB.prepare('SELECT * FROM sale_payments WHERE sale_id = ?')
    .bind(sale.id).all();

  return c.json({ ...sale, items: items.results, payments: payments.results });
});

// ---- Customers ----
api.get('/customers', async (c) => {
  requirePermission(c, 'customers:read');
  const { limit = '50', offset = '0', search } = c.req.query();
  
  let query = 'SELECT * FROM customers WHERE is_active = 1';
  const params: (string | number)[] = [];
  let countQuery = 'SELECT COUNT(*) as total FROM customers WHERE is_active = 1';
  const countParams: (string | number)[] = [];
  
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

api.post('/customers', async (c) => {
  requirePermission(c, 'customers:create');
  const data = await c.req.json();
  if (!data.name) return c.json({ error: 'Nome é obrigatório' }, 400);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await c.env.DB.prepare(`
    INSERT INTO customers (id, name, document, email, phone, address, credit_limit, current_debt, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?)
  `).bind(id, data.name, data.document ?? null, data.email ?? null, data.phone ?? null,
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
  await c.env.DB.prepare(`UPDATE customers SET ${fields.join(', ')} WHERE id = ?`).bind(...values).run();
  return c.json({ success: true });
});

// ---- Financial ----
api.get('/financial', async (c) => {
  requirePermission(c, 'financial:read');
  const { limit = '50', offset = '0', type, status, date_from, date_to } = c.req.query();
  
  let query = 'SELECT * FROM financial_records WHERE 1=1';
  const params: (string | number)[] = [];
  
  if (type) { query += ' AND type = ?'; params.push(type); }
  if (status) { query += ' AND status = ?'; params.push(status); }
  if (date_from) { query += ' AND date >= ?'; params.push(date_from); }
  if (date_to) { query += ' AND date <= ?'; params.push(date_to); }
  
  query += ' ORDER BY date DESC LIMIT ? OFFSET ?';
  params.push(parseInt(limit), parseInt(offset));
  
  const rows = await c.env.DB.prepare(query).bind(...params).all();
  return c.json({ results: rows.results, total: rows.results.length });
});

api.post('/financial', async (c) => {
  requirePermission(c, 'financial:create');
  const data = await c.req.json();
  if (!data.description) return c.json({ error: 'Descrição é obrigatória' }, 400);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await c.env.DB.prepare(`
    INSERT INTO financial_records (id, type, description, amount, category, date, status, due_date, notes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    id, data.type ?? 'EXPENSE', data.description, Number(data.amount ?? 0),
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
  await c.env.DB.prepare(`UPDATE financial_records SET ${fields.join(', ')} WHERE id = ?`).bind(...values).run();
  return c.json({ success: true });
});

api.delete('/financial/:id', async (c) => {
  requirePermission(c, 'financial:delete');
  await c.env.DB.prepare('DELETE FROM financial_records WHERE id = ?').bind(c.req.param('id')).run();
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
    FROM sales WHERE is_cancelled = 0
  `;
  const params: (string | number)[] = [];
  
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
  const filters: string[] = [];
  const params: (string | number)[] = [];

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
  const settings = await c.env.DB.prepare('SELECT key, value FROM settings').all();
  return c.json(Object.fromEntries(settings.results.map((s: any) => [s.key, JSON.parse(s.value)])));
});

api.patch('/settings/:key', async (c) => {
  requirePermission(c, 'settings:update');
  const { value } = await c.req.json();
  await c.env.DB.prepare('UPDATE settings SET value = ?, updated_at = ?, updated_by = ? WHERE key = ?')
    .bind(JSON.stringify(value), new Date().toISOString(), c.get('user').id, c.req.param('key')).run();
  return c.json({ success: true });
});

// ---- Fiscal (NFC-e via ACBr Monitor + LC 214/2025 + LC 235/2026) ----
api.get('/fiscal/status', async (c) => {
  const status = await new FiscalService(c.env).checkStatus();
  return c.json(status);
});

api.post('/fiscal/emitir-nfce/:saleId', async (c) => {
  const saleId = c.req.param('saleId');
  const user = c.get('user');
  const sale: any = await c.env.DB.prepare('SELECT operator_id FROM sales WHERE id = ?')
    .bind(saleId).first();
  if (!sale || (user.role !== 'ADMIN' && sale.operator_id !== user.id)) {
    return c.json({ success: false, message: 'Venda não encontrada' }, 404);
  }

  try {
    const result = await new FiscalService(c.env).emitSaleNFCe(saleId);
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
  const sale: any = await c.env.DB.prepare(
    "SELECT fiscal_xml_path, operator_id FROM sales WHERE id = ? AND fiscal_status = 'AUTHORIZED'"
  ).bind(c.req.param('saleId')).first();
  if (!sale || (user.role !== 'ADMIN' && sale.operator_id !== user.id) || !sale.fiscal_xml_path) {
    return c.json({ error: 'XML da nota autorizada não encontrado para impressão.' }, 404);
  }

  try {
    return c.json(await createAcbrService(c.env).imprimirDANFE(sale.fiscal_xml_path));
  } catch (error: any) {
    return c.json({ success: false, message: error?.message ?? String(error) }, 500);
  }
});

// Monta todas as rotas autenticadas sob /api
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

      const service = new FiscalService(env);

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

// Report Queue Consumer
export async function reportQueueConsumer(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    try {
      const { type, params, recipient } = message.body as { type: string; params: any; recipient: string };
      // TODO: Gerar relatório PDF/Excel, enviar por email
      console.log(`[REPORT] ${type} for ${recipient}`);
      message.ack();
    } catch (err) {
      console.error('[REPORT] Error:', err);
      message.retry();
    }
  }
}

// ============================================================================
// CRON TRIGGERS
// ============================================================================

export async function dailyClose(env: Env): Promise<void> {
  console.log('[CRON] Daily close started');
  // TODO: Fechar caixas abertos automaticamente, gerar relatórios diários
}

export async function syncOffline(env: Env): Promise<void> {
  console.log('[CRON] Offline sync triggered');
  // TODO: Enfileirar dispositivos offline para sync
}

export async function weeklyBackup(env: Env): Promise<void> {
  console.log('[CRON] Weekly backup started');
  // TODO: Export D1 para SQL, upload para R2 BACKUP_BUCKET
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
  if (message.startsWith('Permissão negada') || message.startsWith('Role insuficiente')) {
    return c.json({ error: message }, 403);
  }
  return c.json({ error: 'Erro interno do servidor' }, 500);
});

app.notFound((c) => c.json({ error: 'Rota não encontrada' }, 404));

// ============================================================================
// DURABLE OBJECT EXPORT
// ============================================================================

export { CashRegisterDurableObject } from './durable-objects/CashRegisterDurableObject';

// ============================================================================
// EXPORTS
// ============================================================================

export default {
  fetch: app.fetch,
  async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    switch (batch.queue) {
      case 'pdv-fiscal':
        await fiscalQueueConsumer(batch, env);
        break;
      case 'pdv-sync':
        await syncQueueConsumer(batch, env);
        break;
      case 'pdv-reports':
        await reportQueueConsumer(batch, env);
        break;
      default:
        console.warn(`[QUEUE] Fila desconhecida: ${batch.queue}`);
        for (const message of batch.messages) message.ack();
    }
  },
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    switch (controller.cron) {
      case '0 2 * * *':
        await dailyClose(env);
        break;
      case '0 */6 * * *':
        await syncOffline(env);
        break;
      case '0 3 * * 7':
        await weeklyBackup(env);
        break;
      default:
        console.warn(`[CRON] Expressão não mapeada: ${controller.cron}`);
    }
  },
} satisfies ExportedHandler<Env>;

export type { Env, AppContext };