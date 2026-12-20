/**
 * AuthMiddleware — Unit Tests
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { 
  authMiddleware, 
  requirePermission, 
  requireAnyPermission,
  requireRole, 
  requireOwnershipOrAdmin,
  generateTokens,
  refreshAccessToken,
  invalidateUserTokens,
  ROLE_PERMISSIONS,
  type UserRole,
  type Permission
} from './auth';

const createMockEnv = () => ({
  JWT_SECRET: 'test-secret-key-min-32-characters-base64-encoded==',
  JWT_ISSUER: 'pdv-master',
  JWT_AUDIENCE: 'pdv-master-api',
  DB: {
    prepare: vi.fn((sql: string) => ({
      bind: vi.fn((...params: any[]) => ({
        first: vi.fn(async () => {
          if (sql.includes('SELECT id, name, email, role, is_active, must_change_password, token_version FROM users')) {
            if (params[0] === 'user-admin') {
              return { id: 'user-admin', name: 'Admin', email: 'admin@test.com', role: 'ADMIN', is_active: 1, must_change_password: 0, token_version: 0 };
            }
            if (params[0] === 'user-manager') {
              return { id: 'user-manager', name: 'Manager', email: 'manager@test.com', role: 'MANAGER', is_active: 1, must_change_password: 0, token_version: 0 };
            }
            if (params[0] === 'user-cashier') {
              return { id: 'user-cashier', name: 'Cashier', email: 'cashier@test.com', role: 'CASHIER', is_active: 1, must_change_password: 0, token_version: 0 };
            }
            if (params[0] === 'user-inactive') {
              return { id: 'user-inactive', name: 'Inactive', email: 'inactive@test.com', role: 'CASHIER', is_active: 0, must_change_password: 0, token_version: 0 };
            }
            if (params[0] === 'user-token-mismatch') {
              return { id: 'user-token-mismatch', name: 'Mismatch', email: 'mismatch@test.com', role: 'CASHIER', is_active: 1, must_change_password: 0, token_version: 5 };
            }
            return null;
          }
          return null;
        })
      }))
    }))
  }
}) as any;

const createMockContext = (user: any = null, permissions: Permission[] = []) => ({
  get: vi.fn((key: string) => key === 'user' ? user : key === 'permissions' ? permissions : undefined),
  set: vi.fn(),
  env: createMockEnv(),
  req: { header: vi.fn() },
  json: vi.fn((data, status) => ({ data, status })),
  error: vi.fn()
}) as any;

describe('Auth Helpers', () => {
  describe('ROLE_PERMISSIONS', () => {
    it('deve ter permissões corretas para ADMIN', () => {
      expect(ROLE_PERMISSIONS.ADMIN).toContain('users:delete');
      expect(ROLE_PERMISSIONS.ADMIN).toContain('settings:update');
      expect(ROLE_PERMISSIONS.ADMIN).toContain('audit:read');
      expect(ROLE_PERMISSIONS.ADMIN.length).toBe(31);
    });

    it('deve ter permissões corretas para MANAGER', () => {
      expect(ROLE_PERMISSIONS.MANAGER).toContain('products:update');
      expect(ROLE_PERMISSIONS.MANAGER).toContain('customers:credit');
      expect(ROLE_PERMISSIONS.MANAGER).not.toContain('users:delete');
      expect(ROLE_PERMISSIONS.MANAGER).not.toContain('settings:update');
      expect(ROLE_PERMISSIONS.MANAGER.length).toBe(24);
    });

    it('deve ter permissões corretas para CASHIER', () => {
      expect(ROLE_PERMISSIONS.CASHIER).toContain('sales:create');
      expect(ROLE_PERMISSIONS.CASHIER).toContain('products:read');
      expect(ROLE_PERMISSIONS.CASHIER).not.toContain('products:update');
      expect(ROLE_PERMISSIONS.CASHIER.length).toBe(8);
    });
  });

  describe('requirePermission', () => {
    it('deve passar se usuário tem permissão', () => {
      const c = createMockContext({ id: 'user-1', role: 'ADMIN' }, ROLE_PERMISSIONS.ADMIN);
      expect(() => requirePermission(c, 'products:delete')).not.toThrow();
    });

    it('deve lançar erro se usuário não tem permissão', () => {
      const c = createMockContext({ id: 'user-1', role: 'CASHIER' }, ROLE_PERMISSIONS.CASHIER);
      expect(() => requirePermission(c, 'products:delete')).toThrow('Permissão negada: products:delete');
    });
  });

  describe('requireAnyPermission', () => {
    it('deve passar se usuário tem uma das permissões', () => {
      const c = createMockContext({ id: 'user-1', role: 'MANAGER' }, ROLE_PERMISSIONS.MANAGER);
      expect(() => requireAnyPermission(c, ['products:delete', 'products:update'])).not.toThrow();
    });

    it('deve lançar erro se usuário não tem nenhuma das permissões', () => {
      const c = createMockContext({ id: 'user-1', role: 'CASHIER' }, ROLE_PERMISSIONS.CASHIER);
      expect(() => requireAnyPermission(c, ['products:delete', 'users:create'])).toThrow('Permissão negada');
    });
  });

  describe('requireRole', () => {
    it('deve passar se role do usuário >= role mínima', () => {
      const c = createMockContext({ id: 'user-1', role: 'ADMIN' }, []);
      expect(() => requireRole(c, 'MANAGER')).not.toThrow();
      
      const c2 = createMockContext({ id: 'user-1', role: 'MANAGER' }, []);
      expect(() => requireRole(c2, 'CASHIER')).not.toThrow();
    });

    it('deve lançar erro se role do usuário < role mínima', () => {
      const c = createMockContext({ id: 'user-1', role: 'CASHIER' }, []);
      expect(() => requireRole(c, 'MANAGER')).toThrow('Role insuficiente: requer MANAGER ou superior');
    });
  });

  describe('requireOwnershipOrAdmin', () => {
    it('deve passar se usuário é dono do recurso', () => {
      const c = createMockContext({ id: 'user-1', role: 'CASHIER' }, []);
      expect(() => requireOwnershipOrAdmin(c, 'user-1', 'users:update')).not.toThrow();
    });

    it('deve passar se usuário é ADMIN (mesmo não sendo dono)', () => {
      const c = createMockContext({ id: 'admin-1', role: 'ADMIN' }, ROLE_PERMISSIONS.ADMIN);
      expect(() => requireOwnershipOrAdmin(c, 'user-2', 'users:update')).not.toThrow();
    });

    it('deve lançar erro se não é dono e não é ADMIN', () => {
      const c = createMockContext({ id: 'user-1', role: 'CASHIER' }, ROLE_PERMISSIONS.CASHIER);
      expect(() => requireOwnershipOrAdmin(c, 'user-2', 'users:update')).toThrow('Permissão negada: users:update');
    });
  });
});

describe('Token Functions', () => {
  const env = createMockEnv();
  const user = { 
    id: 'user-1', 
    name: 'Test', 
    email: 'test@test.com', 
    role: 'CASHIER' as UserRole, 
    is_active: true, 
    must_change_password: false, 
    token_version: 0 
  };

  describe('generateTokens', () => {
    it('deve gerar access_token e refresh_token válidos', async () => {
      const tokens = await generateTokens(user, env);
      
      expect(tokens.access_token).toBeDefined();
      expect(tokens.refresh_token).toBeDefined();
      expect(tokens.token_type).toBe('Bearer');
      expect(tokens.expires_in).toBe(900); // 15 min
      
      // Verifica estrutura JWT (3 partes separadas por .)
      expect(tokens.access_token.split('.').length).toBe(3);
      expect(tokens.refresh_token.split('.').length).toBe(3);
    });
  });

  describe('refreshAccessToken', () => {
    it('deve retornar null para refresh token inválido', async () => {
      const result = await refreshAccessToken('invalid-token', env);
      expect(result).toBeNull();
    });

    it('deve retornar null para token não-refresh', async () => {
      const tokens = await generateTokens(user, env);
      const result = await refreshAccessToken(tokens.access_token, env);
      expect(result).toBeNull();
    });
  });

  describe('invalidateUserTokens', () => {
    it('deve incrementar token_version no banco', async () => {
      const mockDB = {
        prepare: vi.fn(() => ({
          bind: vi.fn(() => ({
            run: vi.fn(async () => ({ success: true }))
          }))
        }))
      };
      
      await invalidateUserTokens('user-1', mockDB as any);
      
      expect(mockDB.prepare).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE users SET token_version = token_version + 1')
      );
    });
  });
});