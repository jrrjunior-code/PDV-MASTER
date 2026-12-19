/**
 * Multi-tenant Middleware — Isolamento lógico por tenant_id
 *
 * Como o Cloudflare D1 não suporta conexões dinâmicas a bancos diferentes no runtime,
 * usamos isolamento lógico: todas as tabelas transacionais têm tenant_id,
 * e este middleware injeta o tenant_id do usuário autenticado no context.
 *
 * Futuro: Quando D1 suportar multi-database dinâmico, trocar para banco por tenant.
 */

import { createMiddleware } from 'hono/factory';
import { Context, Next } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { authMiddleware, AuthContext, AuthUser } from './auth';

// ============================================================================
// TYPES
// ============================================================================

export interface TenantContext {
  tenantId: string;
  tenantSlug: string;
  tenantRole: 'OWNER' | 'ADMIN' | 'MANAGER' | 'CASHIER' | 'VIEWER';
  isDefaultTenant: boolean;
}

export interface MultiTenantEnv {
  DB: D1Database;
  MASTER_DB: D1Database;  // Master database para lookup de tenant
}

export type AppMultiTenantContext = AuthContext & TenantContext & {
  tenantDb: D1Database; // Same as DB for now, but typed for future per-tenant DB
};

// ============================================================================
// MIDDLEWARE
// ============================================================================

/**
 * Middleware que resolve o tenant do usuário autenticado e injeta no context
 * Deve rodar APÓS authMiddleware
 */
export const tenantMiddleware = createMiddleware<{ Bindings: MultiTenantEnv; Variables: AppMultiTenantContext }>(
  async (c, next) => {
    const user = c.get('user');
    const permissions = c.get('permissions');

    if (!user) {
      // Usuário não autenticado - pode ser request público (ex: /health)
      return next();
    }

    // SUPER_ADMIN / ADMIN globais podem acessar qualquer tenant via header X-Tenant-ID
    const isGlobalAdmin = user.is_global === true && (user.role === 'SUPER_ADMIN' || user.role === 'ADMIN');
    const requestedTenantId = c.req.header('X-Tenant-ID');

    let tenantId: string;
    let tenantSlug: string;
    let tenantRole: 'OWNER' | 'ADMIN' | 'MANAGER' | 'CASHIER' | 'VIEWER' = 'VIEWER';
    let isDefaultTenant = false;

    if (isGlobalAdmin && requestedTenantId) {
      // Admin global acessando tenant específico via header
      const tenant = await c.env.MASTER_DB.prepare(
        `SELECT id, slug FROM tenants WHERE id = ? AND status IN ('ACTIVE', 'PENDING_SETUP')`
      ).bind(requestedTenantId).first<{ id: string; slug: string }>();
      if (!tenant) {
        throw new HTTPException(404, { message: 'Tenant não encontrado ou inativo' });
      }
      tenantId = tenant.id;
      tenantSlug = tenant.slug;
      tenantRole = 'OWNER'; // Global admin tem acesso total
    } else if (!user.is_global) {
      // Usuário do tenant (tabela users): tenant_id fica na própria linha do usuário
      let userTenantId = user.tenant_id ?? null;
      if (!userTenantId) {
        const row = await c.env.DB.prepare('SELECT tenant_id FROM users WHERE id = ?')
          .bind(user.id).first<{ tenant_id: string | null }>();
        userTenantId = row?.tenant_id ?? null;
      }
      if (!userTenantId) {
        throw new HTTPException(403, { message: 'Usuário não vinculado a nenhum tenant' });
      }

      const tenant = await c.env.MASTER_DB.prepare(
        'SELECT id, slug, status FROM tenants WHERE id = ?'
      ).bind(userTenantId).first<{ id: string; slug: string; status: string }>();
      if (!tenant) {
        throw new HTTPException(403, { message: 'Tenant não encontrado' });
      }
      if (tenant.status === 'INACTIVE' || tenant.status === 'SUSPENDED') {
        throw new HTTPException(403, { message: 'Tenant inativo ou suspenso' });
      }

      tenantId = tenant.id;
      tenantSlug = tenant.slug;
      tenantRole = user.role === 'ADMIN' ? 'OWNER' : user.role === 'MANAGER' ? 'MANAGER' : 'CASHIER';
      isDefaultTenant = true;
    } else {
      // Usuário global sem header: usa o tenant padrão (assignment)
      const assignment: any = await c.env.MASTER_DB.prepare(`
        SELECT t.id, t.slug, tua.tenant_role, tua.is_default
        FROM tenants t
        JOIN tenant_user_assignments tua ON tua.tenant_id = t.id
        WHERE tua.global_user_id = ? AND t.status IN ('ACTIVE', 'PENDING_SETUP')
        ORDER BY tua.is_default DESC, tua.assigned_at ASC
        LIMIT 1
      `).bind(user.id).first();

      if (!assignment) {
        throw new HTTPException(403, { message: 'Usuário não tem acesso a nenhum tenant ativo' });
      }

      tenantId = assignment.id;
      tenantSlug = assignment.slug;
      tenantRole = assignment.tenant_role;
      isDefaultTenant = Boolean(assignment.is_default);
    }

    // Injetar no context
    c.set('tenantId', tenantId);
    c.set('tenantSlug', tenantSlug);
    c.set('tenantRole', tenantRole);
    c.set('isDefaultTenant', isDefaultTenant);

    // Para compatibilidade, o DB atual continua sendo o banco compartilhado
    // As queries devem filtrar por tenantId
    c.set('tenantDb', c.env.DB);

    await next();
  }
);

/**
 * Helper para obter tenantId do context (lança erro se não disponível)
 */
export function getTenantId(c: Context<{ Variables: AppMultiTenantContext }>): string {
  const tenantId = c.get('tenantId');
  if (!tenantId) {
    throw new HTTPException(500, { message: 'Tenant não resolvido no context' });
  }
  return tenantId;
}

/**
 * Helper para obter tenantSlug do context
 */
export function getTenantSlug(c: Context<{ Variables: AppMultiTenantContext }>): string {
  const tenantSlug = c.get('tenantSlug');
  if (!tenantSlug) {
    throw new HTTPException(500, { message: 'Tenant slug não resolvido no context' });
  }
  return tenantSlug;
}

/**
 * Helper para obter tenantRole do context
 */
export function getTenantRole(c: Context<{ Variables: AppMultiTenantContext }>): 'OWNER' | 'ADMIN' | 'MANAGER' | 'CASHIER' | 'VIEWER' {
  return c.get('tenantRole') ?? 'VIEWER';
}

/**
 * Verifica se usuário tem role mínima no tenant
 */
export function requireTenantRole(c: Context<{ Variables: AppMultiTenantContext }>, minRole: 'OWNER' | 'ADMIN' | 'MANAGER' | 'CASHIER' | 'VIEWER'): void {
  const hierarchy: ('OWNER' | 'ADMIN' | 'MANAGER' | 'CASHIER' | 'VIEWER')[] = ['VIEWER', 'CASHIER', 'MANAGER', 'ADMIN', 'OWNER'];
  const userRole = getTenantRole(c);
  const userLevel = hierarchy.indexOf(userRole);
  const requiredLevel = hierarchy.indexOf(minRole);

  if (userLevel < requiredLevel) {
    throw new HTTPException(403, { message: `Role de tenant insuficiente: requer ${minRole} ou superior` });
  }
}

/**
 * Verifica permissão específica no tenant
 */
export function requireTenantPermission(c: Context<{ Variables: AppMultiTenantContext }>, permission: string): void {
  const perms = c.get('permissions') ?? [];
  if (!perms.includes(permission)) {
    throw new HTTPException(403, { message: `Permissão negada no tenant: ${permission}` });
  }
}

/**
 * Middleware opcional - não falha se sem tenant, apenas injeta se disponível
 */
export const optionalTenantMiddleware = createMiddleware<{ Bindings: MultiTenantEnv; Variables: Partial<AppMultiTenantContext> }>(
  async (c, next) => {
    const authHeader = c.req.header('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return next();
    }

    try {
      // Tentar resolver tenant (lógica simplificada)
      const token = authHeader.slice(7);
      // ... validação JWT simplificada
      // Se falhar, continua sem tenant
    } catch {
      // Ignora erro
    }

    await next();
  }
);

// ============================================================================
// QUERY HELPERS (Auto-filter by tenant_id)
// ============================================================================

/**
 * Adiciona tenant_id automaticamente a queries
 * Uso: const query = withTenant(c, 'SELECT * FROM products WHERE is_active = 1');
 */
export function withTenant(c: Context<{ Variables: AppMultiTenantContext }>, baseQuery: string): string {
  const tenantId = getTenantId(c);
  // Substitui placeholders ou adiciona WHERE tenant_id = ?
  if (baseQuery.includes('WHERE')) {
    return baseQuery.replace('WHERE', `WHERE tenant_id = '${tenantId}' AND`);
  }
  if (baseQuery.includes('ORDER BY') || baseQuery.includes('LIMIT') || baseQuery.includes('GROUP BY')) {
    // Inserir antes de ORDER BY, LIMIT, GROUP BY
    const orderIdx = baseQuery.toUpperCase().lastIndexOf('ORDER BY');
    const limitIdx = baseQuery.toUpperCase().lastIndexOf('LIMIT');
    const groupIdx = baseQuery.toUpperCase().lastIndexOf('GROUP BY');
    const insertIdx = Math.max(orderIdx, limitIdx, groupIdx);
    if (insertIdx > 0) {
      return baseQuery.slice(0, insertIdx) + ` WHERE tenant_id = '${tenantId}' ` + baseQuery.slice(insertIdx);
    }
  }
  return baseQuery + ` WHERE tenant_id = '${tenantId}'`;
}

/**
 * Adiciona tenant_id a INSERT
 */
export function withTenantInsert(baseQuery: string, tenantId: string): string {
  // INSERT INTO table (cols) VALUES (?) → INSERT INTO table (tenant_id, cols) VALUES (?, ?)
  const match = baseQuery.match(/INSERT\s+INTO\s+(\w+)\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)/i);
  if (match) {
    const [, table, cols, values] = match;
    return `INSERT INTO ${table} (tenant_id, ${cols}) VALUES ('${tenantId}', ${values})`;
  }
  return baseQuery;
}

/**
 * Wrapper para queries que precisam de tenant_id como parâmetro
 */
export function withTenantParam(c: Context<{ Variables: AppMultiTenantContext }>, query: string): { sql: string; params: (string | number)[] } {
  const tenantId = getTenantId(c);
  // Substituir ? por tenant_id como primeiro parâmetro se query tem WHERE tenant_id = ?
  if (query.includes('tenant_id = ?')) {
    return { sql: query, params: [tenantId] };
  }
  // Se tem WHERE mas não tenant_id, adicionar
  if (query.includes('WHERE')) {
    return { sql: query.replace('WHERE', 'WHERE tenant_id = ? AND'), params: [tenantId] };
  }
  return { sql: query + ' WHERE tenant_id = ?', params: [tenantId] };
}

export type { MultiTenantEnv };