/**
 * PDV Master — Worker nativo Cloudflare (porta de backend/src/server.ts).
 *
 * Mapeamento Express → Hono/Workers:
 * - helmet/security middleware → middleware/security.ts (headers, sanitização,
 *   anti-injeção, rate limit via binding nativo)
 * - compression                → desnecessário (Cloudflare comprime na borda)
 * - morgan                     → auditMiddleware + securityLogger (observability)
 * - express.static('uploads')  → R2 (serveUpload abaixo)
 * - apiRouter em /api          → apiRouter Hono (frontend usa /api via VITE_API_URL)
 * - SPA frontend               → Static Assets (wrangler.jsonc); o Worker só
 *   recebe o que estiver em run_worker_first
 * - Socket.IO                  → removido (frontend não usa)
 * - ACBr (TCP na máquina do lojista) → rotas fiscais respondem erro controlado
 *   até a fase 2 (Cloudflare Tunnel)
 */
import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { initEnv, getEnv, getSecurityStatus } from './config/env';
import { withDatabase, checkDatabaseHealth } from './config/database';
import {
  securityHeaders,
  securityLogger,
  inputSanitization,
  sqlInjectionProtection,
  authRateLimit,
  generalRateLimit,
} from './middleware/security';
import {
  authenticate,
  requireAdmin,
  auditMiddleware,
  errorHandler,
  notFoundHandler,
} from './middleware';
import { authRoutes } from './routes/auth';
import { uploadRoutes } from './routes/uploads';
import { aiRoutes } from './routes/ai';
import { supplierRoutes } from './routes/suppliers';
import { productRoutes } from './routes/products';
import { customerRoutes } from './routes/customers';
import { saleRoutes } from './routes/sales';
import { financeRoutes } from './routes/finance';
import { settingRoutes } from './routes/settings';
import { registerRoutes } from './routes/cashRegister';
import { reportRoutes } from './routes/reports';
import { fiscalRoutes } from './routes/fiscal';
import adminRoutes from './routes/admin';
import type { AppEnv } from './types';

const VERSION = '1.0.0';

const app = new Hono<AppEnv>();

// ---------- Bindings → env + banco por requisição ----------
app.use('*', async (c, next) => {
  initEnv(c.env);
  await withDatabase(c.env.HYPERDRIVE.connectionString, next, task => c.executionCtx.waitUntil(task));
});

// ---------- Segurança (mesma ordem relativa do server.ts Express) ----------
app.use('*', securityHeaders); // helmet
// ipWhitelist: coberto pelo WAF/IP rules do Cloudflare — não aplicável no Worker
app.use('*', securityLogger);
// CORS com allowlist: mesma lista do backend (CORS_ORIGIN vírgula-separada).
// Mesmo-origin (SPA no mesmo Worker) não depende de CORS; o allowlist cobre
// acesso cross-origin de desenvolvimento (localhost:3000).
app.use('*', cors({
  origin: (origin) => {
    try {
      const allowed = (getEnv().CORS_ORIGIN || 'http://localhost:3000')
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean);
      return allowed.includes(origin) ? origin : undefined;
    } catch {
      return undefined;
    }
  },
  credentials: true,
  allowHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
}));
app.use('*', inputSanitization);
app.use('*', sqlInjectionProtection);

// Rate limiting: auth estrito + geral (Express: /api/auth e /api)
app.use('/api/auth/*', authRateLimit());
// app.use('/api/*', generalRateLimit()); // TEMPORARILY DISABLED

// ---------- Uploads estáticos (R2) — sem rate limit, como no Express ----------
const serveUpload = async (c: Context<AppEnv>) => {
  const pathname = decodeURIComponent(new URL(c.req.url).pathname);
  const key = pathname.replace(/^\/api\/uploads\//, '').replace(/^\/uploads\//, '');

  if (!key || key.includes('..') || key.includes('/')) {
    return c.json({ error: 'Arquivo não encontrado' }, 404);
  }

  const object = await c.env.UPLOADS.get(key);
  if (!object) {
    return c.json({ error: 'Arquivo não encontrado' }, 404);
  }

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('ETag', object.httpEtag);
  // Nomes de arquivo são únicos (timestamp + random): cache imutável é seguro.
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');

  return new Response(object.body, { status: 200, headers });
};
app.on(['GET', 'HEAD'], ['/uploads/*', '/api/uploads/*'], serveUpload);

// ---------- Health check (SELECT 1 no Postgres — igual ao backend) ----------
app.get('/health', async (c) => {
  const db = await checkDatabaseHealth();
  return c.json(
    {
      status: db.ok ? 'healthy' : 'degraded',
      database: db.ok ? 'up' : 'down',
      timestamp: new Date().toISOString(),
      version: VERSION,
      uptime: Math.round(performance.now() / 1000),
    },
    db.ok ? 200 : 503,
  );
});

// ---------- Security status (só admin autenticado) ----------
app.get('/security-status', authenticate, requireAdmin, (c) => {
  const env = getEnv();
  return c.json({
    timestamp: new Date().toISOString(),
    environment: env.NODE_ENV,
    security: getSecurityStatus(env),
    server: {
      cors_enabled: true,
      rate_limiting: true,
      helmet_headers: true,
      input_sanitization: true,
      sql_injection_protection: true,
      // Whitelist de IP é responsabilidade do WAF/Zero Trust na plataforma
      ip_whitelist: false,
    },
  });
});

// ---------- API info ----------
const apiInfo = (c: Context<AppEnv>) =>
  c.json({
    name: 'PDV Master Enterprise API',
    version: VERSION,
    description: 'Sistema de PDV completo com gestão de vendas, estoque e finanças',
    status: 'operational',
    runtime: 'cloudflare-workers',
    timestamp: new Date().toISOString(),
    routes: {
      auth: { path: '/api/auth', description: 'Autenticação e autorização' },
      ai: { path: '/api/ai', description: 'Análises de negócio com IA' },
      products: { path: '/api/products', description: 'Gestão de produtos e estoque' },
      suppliers: { path: '/api/suppliers', description: 'Gestão de fornecedores' },
      customers: { path: '/api/customers', description: 'Gestão de clientes' },
      sales: { path: '/api/sales', description: 'Gestão de vendas e transações' },
      finance: { path: '/api/finance', description: 'Relatórios financeiros' },
      register: { path: '/api/register', description: 'Controle de caixas PDV' },
      reports: { path: '/api/reports', description: 'Relatórios de negócio' },
      settings: { path: '/api/settings', description: 'Configurações do sistema' },
      fiscal: { path: '/api/fiscal', description: 'Emissão fiscal NFe/NFCe (ACBr — fase 2: Cloudflare Tunnel)' },
      uploads: { path: '/api/uploads', description: 'Uploads em R2' },
      admin: { path: '/api/admin', description: 'Administração (usuários)' },
    },
  });
app.get('/api', apiInfo);
app.get('/api/', apiInfo);

// ---------- API Router ----------
const apiRouter = new Hono<AppEnv>();

apiRouter.use('*', async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});
apiRouter.use('*', auditMiddleware);

apiRouter.route('/auth', authRoutes);
apiRouter.route('/ai', aiRoutes);
apiRouter.route('/products', productRoutes);
apiRouter.route('/suppliers', supplierRoutes);
apiRouter.route('/customers', customerRoutes);
apiRouter.route('/sales', saleRoutes);
apiRouter.route('/finance', financeRoutes);
apiRouter.route('/settings', settingRoutes);
apiRouter.route('/register', registerRoutes);
apiRouter.route('/reports', reportRoutes);
apiRouter.route('/fiscal', fiscalRoutes);
apiRouter.route('/uploads', uploadRoutes);
apiRouter.route('/admin', adminRoutes);

app.route('/api', apiRouter);

// ---------- 404 + error handler (devem ser os últimos) ----------
app.notFound(notFoundHandler);
app.onError(errorHandler);

export default app;
