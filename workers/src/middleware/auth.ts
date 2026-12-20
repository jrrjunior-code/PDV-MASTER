/**
 * AuthMiddleware â€” Substitui Supabase Auth + RLS (Row Level Security)
 * 
 * No Supabase: JWT validation + RLS policies no banco
 * No D1: JWT validation no Worker + autorizaÃ§Ã£o no service layer
 * 
 * Fluxo:
 * 1. Client envia Authorization: Bearer <jwt>
 * 2. Middleware valida JWT (assinatura, expiraÃ§Ã£o, issuer)
 * 3. Busca user no D1 (users table)
 * 4. Anexa `ctx.user` + `ctx.permissions` ao request
 * 5. Services verificam `requireRole()` / `requirePermission()`
 */

import { createMiddleware } from 'hono/factory';
import { verify } from 'hono/jwt';
import type { D1Database } from '@cloudflare/workers-types';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';

// ============================================================================
// TIPOS
// ============================================================================

export type UserRole = 'ADMIN' | 'CASHIER' | 'MANAGER' | 'SUPER_ADMIN';

export interface JWTPayload {
  sub: string;           // user.id
  email: string;
  role: UserRole;
  iat: number;
  exp: number;
  token_version: number; // Para invalidaÃ§Ã£o de tokens (logout global)
}

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  is_active: boolean;
  must_change_password: boolean;
  token_version: number;
  is_global?: boolean;  // True if user is from global_users table
  tenant_id?: string | null;  // Tenant of a tenant user (users table)
}

export interface AuthContext {
  user: AuthUser;
  permissions: Permission[];
}

// PermissÃµes granulares (mapeadas do role)
export type Permission =
  | 'sales:create'
  | 'sales:read'
  | 'sales:cancel'
  | 'sales:fiscal'
  | 'products:create'
  | 'products:read'
  | 'products:update'
  | 'products:delete'
  | 'products:stock'
  | 'customers:create'
  | 'customers:read'
  | 'customers:update'
  | 'customers:delete'
  | 'customers:credit'
  | 'cash_register:open'
  | 'cash_register:close'
  | 'cash_register:supply'
  | 'cash_register:bleed'
  | 'cash_register:read'
  | 'financial:create'
  | 'financial:read'
  | 'financial:update'
  | 'financial:delete'
  | 'reports:read'
  | 'settings:read'
  | 'settings:update'
  | 'users:create'
  | 'users:read'
  | 'users:update'
  | 'users:delete'
  | 'audit:read';

export interface Env {
  DB: D1Database;
  JWT_SECRET: string;
  JWT_ISSUER: string;
  JWT_AUDIENCE: string;
}

// ============================================================================
// MAPEAMENTO ROLE â†’ PERMISSÃ•ES
// ============================================================================

export const ROLE_PERMISSIONS: Record<UserRole, Permission[]> = {
  ADMIN: [
    'sales:create', 'sales:read', 'sales:cancel', 'sales:fiscal',
    'products:create', 'products:read', 'products:update', 'products:delete', 'products:stock',
    'customers:create', 'customers:read', 'customers:update', 'customers:delete', 'customers:credit',
    'cash_register:open', 'cash_register:close', 'cash_register:supply', 'cash_register:bleed', 'cash_register:read',
    'financial:create', 'financial:read', 'financial:update', 'financial:delete',
    'reports:read',
    'settings:read', 'settings:update',
    'users:create', 'users:read', 'users:update', 'users:delete',
    'audit:read'
  ],
  // SUPER_ADMIN global: mesmo conjunto do ADMIN (gerido via is_global/tenant)
  SUPER_ADMIN: [
    'sales:create', 'sales:read', 'sales:cancel', 'sales:fiscal',
    'products:create', 'products:read', 'products:update', 'products:delete', 'products:stock',
    'customers:create', 'customers:read', 'customers:update', 'customers:delete', 'customers:credit',
    'cash_register:open', 'cash_register:close', 'cash_register:supply', 'cash_register:bleed', 'cash_register:read',
    'financial:create', 'financial:read', 'financial:update', 'financial:delete',
    'reports:read',
    'settings:read', 'settings:update',
    'users:create', 'users:read', 'users:update', 'users:delete',
    'audit:read'
  ],
  MANAGER: [
    'sales:create', 'sales:read', 'sales:cancel', 'sales:fiscal',
    'products:create', 'products:read', 'products:update', 'products:stock',
    'customers:create', 'customers:read', 'customers:update', 'customers:credit',
    'cash_register:open', 'cash_register:close', 'cash_register:supply', 'cash_register:bleed', 'cash_register:read',
    'financial:create', 'financial:read', 'financial:update',
    'reports:read',
    'settings:read',
    'users:read',
    'audit:read'
  ],
  CASHIER: [
    'sales:create',
    'products:read',
    'customers:read',
    'cash_register:open', 'cash_register:close', 'cash_register:read',
    'cash_register:supply', 'cash_register:bleed'
  ]
};

// ============================================================================
// MIDDLEWARE PRINCIPAL
// ============================================================================

export const authMiddleware = createMiddleware<{ Bindings: Env; Variables: AuthContext }>(
  async (c, next) => {
    const authHeader = c.req.header('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return c.json({ error: 'Token de autorizaÃ§Ã£o ausente' }, 401);
    }

    const token = authHeader.slice(7);

    // 1. Valida JWT (assinatura + exp + issuer + audience).
    // O try/catch cobre apenas a verificação para não mascarar erros de rotas
    // posteriores como "Token inválido".
    let payload: JWTPayload;
    try {
      payload = await verify(token, c.env.JWT_SECRET, {
        alg: 'HS256',
        iss: c.env.JWT_ISSUER,
        aud: c.env.JWT_AUDIENCE
      }) as unknown as JWTPayload;
    } catch (err) {
      if (err instanceof Error && err.message.includes('expired')) {
        return c.json({ error: 'Token expirado' }, 401);
      }
      return c.json({ error: 'Token inválido' }, 401);
    }

    // 2. Busca usuário no D1 (tenta users primeiro, depois global_users)
    let user = await c.env.DB.prepare(`
      SELECT id, name, email, role, is_active, must_change_password, token_version, tenant_id, 0 as is_global
      FROM users WHERE id = ?
    `).bind(payload.sub).first<AuthUser>();

    let isGlobal = false;
    if (!user) {
      user = await c.env.DB.prepare(`
        SELECT id, name, email, role, is_active, must_change_password, token_version, 1 as is_global
        FROM global_users WHERE id = ?
      `).bind(payload.sub).first<AuthUser>();
      isGlobal = true;
    }

    if (!user) {
      return c.json({ error: 'Usuário não encontrado' }, 401);
    }

    if (!user.is_active) {
      return c.json({ error: 'Usuário inativo' }, 403);
    }

    // 3. Verifica token_version (invalidação por logout/senha alterada)
    if (user.token_version !== payload.token_version) {
      return c.json({ error: 'Token invalidado — faça login novamente' }, 401);
    }

    // 4. Bloqueia troca de senha pendente (exceto ações de senha/sessão)
    // Usuários globais não têm must_change_password obrigatório
    const isPasswordAction = /\/auth\/(change-password|logout|me)\/?$/.test(c.req.path);
    if (!isGlobal && user.must_change_password && !isPasswordAction) {
      return c.json(
        { error: 'Troque a senha inicial antes de continuar.', code: 'PASSWORD_CHANGE_REQUIRED' },
        403
      );
    }

    // 5. Anexa ao context
    c.set('user', { ...user, is_global: isGlobal });
    // SUPER_ADMIN (global) não está em ROLE_PERMISSIONS: concede as permissões de ADMIN
    const rolePermissions = ROLE_PERMISSIONS[user.role] ?? (isGlobal ? ROLE_PERMISSIONS.ADMIN : []);
    c.set('permissions', rolePermissions);

    return next();
  }
);

// ============================================================================
// HELPERS DE AUTORIZAÃ‡ÃƒO (usar nos handlers/services)
// ============================================================================

/**
 * Verifica se usuÃ¡rio tem permissÃ£o especÃ­fica
 * Uso: requirePermission(c, 'products:delete')
 */
export function requirePermission(c: Context<any, any, any>, permission: Permission): void {
  const perms = c.get('permissions');
  if (!perms.includes(permission)) {
    throw new HTTPException(403, { message: `Permissão negada: ${permission}` });
  }
}

/**
 * Verifica se usuÃ¡rio tem uma das permissÃµes (OR)
 */
export function requireAnyPermission(c: Context<any, any, any>, permissions: Permission[]): void {
  const perms = c.get('permissions');
  if (!permissions.some(p => perms.includes(p))) {
    throw new HTTPException(403, { message: `Permissão negada: requer uma de [${permissions.join(', ')}]` });
  }
}

/**
 * Verifica role mÃ­nimo (hierarquia: ADMIN > MANAGER > CASHIER)
 */
export function requireRole(c: Context<any, any, any>, minRole: UserRole): void {
  const user = c.get('user');
  const hierarchy: UserRole[] = ['CASHIER', 'MANAGER', 'ADMIN', 'SUPER_ADMIN'];
  const userLevel = hierarchy.indexOf(user.role);
  const requiredLevel = hierarchy.indexOf(minRole);
  if (userLevel < requiredLevel) {
    throw new HTTPException(403, { message: `Role insuficiente: requer ${minRole} ou superior` });
  }
}

/**
 * Verifica se usuÃ¡rio Ã© dono do recurso ou tem permissÃ£o admin
 * Uso: requireOwnershipOrAdmin(c, resourceUserId, 'users:update')
 */
export function requireOwnershipOrAdmin(
  c: Context<any, any, any>,
  resourceUserId: string,
  adminPermission: Permission
): void {
  const user = c.get('user');
  if (user.id !== resourceUserId) {
    requirePermission(c, adminPermission);
  }
}

/**
 * Middleware opcional â€” nÃ£o falha se sem token, apenas anexa user se vÃ¡lido
 * Ãštil para endpoints pÃºblicos que personalizam resposta se autenticado
 */
export const optionalAuthMiddleware = createMiddleware<{ Bindings: Env; Variables: Partial<AuthContext> }>(
  async (c, next) => {
    const authHeader = c.req.header('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return next();
    }

    const token = authHeader.slice(7);
    try {
      const payload = await verify(token, c.env.JWT_SECRET, {
        alg: 'HS256',
        iss: c.env.JWT_ISSUER,
        aud: c.env.JWT_AUDIENCE
      }) as unknown as JWTPayload;

      const user = await c.env.DB.prepare(`
        SELECT id, name, email, role, is_active, must_change_password, token_version
        FROM users WHERE id = ?
      `).bind(payload.sub).first<AuthUser>();

      if (user && user.is_active && user.token_version === payload.token_version) {
        c.set('user', user);
        c.set('permissions', ROLE_PERMISSIONS[user.role] ?? []);
      }
    } catch {
      // Ignora token invÃ¡lido em middleware opcional
    }

    await next();
  }
);

// ============================================================================
// UTILITÃRIOS DE TOKEN (para auth service)
// ============================================================================

export interface TokenPair {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type: 'Bearer';
}

/**
 * Gera access token (curta duraÃ§Ã£o) + refresh token (longa duraÃ§Ã£o)
 */
export async function generateTokens(
  user: AuthUser,
  env: Env
): Promise<TokenPair> {
  const now = Math.floor(Date.now() / 1000);
  const accessExp = now + 15 * 60; // 15 min
  const refreshExp = now + 7 * 24 * 60 * 60; // 7 dias

  const accessPayload: JWTPayload = {
    sub: user.id,
    email: user.email,
    role: user.role,
    iat: now,
    exp: accessExp,
    token_version: user.token_version
  };

  const refreshPayload = {
    sub: user.id,
    type: 'refresh',
    iat: now,
    exp: refreshExp,
    token_version: user.token_version
  };

  const [access_token, refresh_token] = await Promise.all([
    new SignJWT({ ...accessPayload })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(env.JWT_ISSUER)
      .setAudience(env.JWT_AUDIENCE)
      .setExpirationTime(accessExp)
      .setIssuedAt(now)
      .sign(env.JWT_SECRET),

    new SignJWT(refreshPayload)
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(env.JWT_ISSUER)
      .setAudience(env.JWT_AUDIENCE)
      .setExpirationTime(refreshExp)
      .setIssuedAt(now)
      .sign(env.JWT_SECRET)
  ]);

  return {
    access_token,
    refresh_token,
    expires_in: accessExp - now,
    token_type: 'Bearer'
  };
}

/**
 * Refresh access token usando refresh token vÃ¡lido
 */
export async function refreshAccessToken(
  refreshToken: string,
  env: Env
): Promise<TokenPair | null> {
  try {
    const payload = await verify(refreshToken, env.JWT_SECRET, {
      alg: 'HS256',
      iss: env.JWT_ISSUER,
      aud: env.JWT_AUDIENCE
    }) as unknown as JWTPayload & { type: string };

    if (payload.type !== 'refresh') return null;

    let user = await env.DB.prepare(`
      SELECT id, name, email, role, is_active, must_change_password, token_version, 0 as is_global
      FROM users WHERE id = ?
    `).bind(payload.sub).first<AuthUser>();

    if (!user) {
      user = await env.DB.prepare(`
        SELECT id, name, email, role, is_active, must_change_password, token_version, 1 as is_global
        FROM global_users WHERE id = ?
      `).bind(payload.sub).first<AuthUser>();
    }

    if (!user || !user.is_active || user.token_version !== payload.token_version) {
      return null;
    }

    return generateTokens(user, env);
  } catch {
    return null;
  }
}

/**
 * Invalida todos os tokens do usuÃ¡rio (logout global / troca de senha)
 * Incrementa token_version no banco
 */
export async function invalidateUserTokens(userId: string, db: D1Database): Promise<void> {
  await db.prepare(`
    UPDATE users SET token_version = token_version + 1, updated_at = datetime('now')
    WHERE id = ?
  `).bind(userId).run();
  await db.prepare(`
    UPDATE global_users SET token_version = token_version + 1, updated_at = datetime('now')
    WHERE id = ?
  `).bind(userId).run();
}

// ============================================================================
// IMPORTS LAZY (para evitar circular deps)
// ============================================================================

// hono/jwt nÃ£o exporta SignJWT diretamente; usar jose ou implementaÃ§Ã£o manual
// Para simplicidade, aqui estÃ¡ uma implementaÃ§Ã£o mÃ­nima de HS256:
function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i] ?? 0);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

class SignJWT {
  private payload: Record<string, unknown>;
  private header: Record<string, unknown>;
  private issuer?: string;
  private audience?: string;
  private exp?: number;
  private iat?: number;

  constructor(payload: Record<string, unknown>) {
    this.payload = payload;
    this.header = { alg: 'HS256', typ: 'JWT' };
  }

  setProtectedHeader(header: Record<string, unknown>) {
    this.header = { ...this.header, ...header };
    return this;
  }

  setIssuer(iss: string) { this.issuer = iss; return this; }
  setAudience(aud: string) { this.audience = aud; return this; }
  setExpirationTime(exp: number) { this.exp = exp; return this; }
  setIssuedAt(iat: number) { this.iat = iat; return this; }

  async sign(secret: string): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      ...this.payload,
      iss: this.issuer,
      aud: this.audience,
      exp: this.exp,
      iat: this.iat ?? now
    };

    const encoder = new TextEncoder();
    const headerB64 = toBase64Url(encoder.encode(JSON.stringify(this.header)));
    const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(claims)));
    const signingInput = `${headerB64}.${payloadB64}`;

    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(signingInput));
    const sigB64 = toBase64Url(new Uint8Array(signature));

    return `${signingInput}.${sigB64}`;
  }
}
