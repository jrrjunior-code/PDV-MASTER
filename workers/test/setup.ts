/**
 * Vitest Setup — configuração global para testes (Node puro).
 *
 * Node 22 já oferece crypto/WebCrypto, TextEncoder e btoa/atob, então
 * nenhum mock global é necessário (substituir globalThis.crypto quebra
 * em Node >= 20, onde a propriedade é getter-only).
 */

import { beforeAll, afterAll, vi } from 'vitest';

// Silencia console.log durante testes (opcional)
const originalLog = console.log;
const originalError = console.error;
const originalWarn = console.warn;

beforeAll(() => {
  if (process.env.VITEST_VERBOSE !== 'true') {
    console.log = vi.fn();
    console.error = vi.fn();
    console.warn = vi.fn();
  }
});

afterAll(() => {
  console.log = originalLog;
  console.error = originalError;
  console.warn = originalWarn;
});

// Helper para criar tokens JWT de teste
export function createTestToken(payload: Record<string, any>, secret = 'test-secret') {
  const header = { alg: 'HS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const claims = { ...payload, iat: now, exp: now + 3600 };

  const encode = (obj: any) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const signingInput = `${encode(header)}.${encode(claims)}`;

  // Simula assinatura HMAC-SHA256
  const signature = 'test-signature';

  return `${signingInput}.${signature}`;
}

// Helper para criar context mock
export function createMockContext(user: any = null, permissions: string[] = []) {
  return {
    get: vi.fn((key: string) => key === 'user' ? user : key === 'permissions' ? permissions : undefined),
    set: vi.fn(),
    env: {
      JWT_SECRET: 'test-secret-key-min-32-characters-base64-encoded==',
      JWT_ISSUER: 'pdv-master',
      JWT_AUDIENCE: 'pdv-master-api',
      DB: {
        prepare: vi.fn((sql: string) => ({
          bind: vi.fn((...params: any[]) => ({
            first: vi.fn(async () => {
              if (sql.includes('FROM users WHERE id')) {
                if (params[0] === user?.id) return user;
                return null;
              }
              return null;
            }),
            all: vi.fn(async () => ({ results: [] })),
            run: vi.fn(async () => ({ success: true, meta: { changes: 1 } }))
          }))
        }))
      }
    },
    req: { header: vi.fn() },
    json: vi.fn((data, status) => ({ data, status })),
    error: vi.fn()
  };
}
