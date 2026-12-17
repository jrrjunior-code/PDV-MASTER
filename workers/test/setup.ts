/**
 * Vitest Setup — Configuração global para testes
 * 
 * Este arquivo roda antes de todos os testes
 */

import { beforeAll, afterAll, vi } from 'vitest';

// Mock global de crypto para JWT
globalThis.crypto = {
  ...globalThis.crypto,
  randomUUID: () => 'test-uuid-' + Math.random().toString(36).slice(2),
  subtle: {
    importKey: vi.fn(),
    sign: vi.fn(),
    verify: vi.fn(),
    digest: vi.fn(),
    generateKey: vi.fn(),
    deriveKey: vi.fn(),
    deriveBits: vi.fn(),
    encrypt: vi.fn(),
    decrypt: vi.fn(),
    wrapKey: vi.fn(),
    unwrapKey: vi.fn()
  },
  getRandomValues: (arr: any) => {
    for (let i = 0; i < arr.length; i++) {
      arr[i] = Math.floor(Math.random() * 256);
    }
    return arr;
  }
} as any;

// Mock de TextEncoder/TextDecoder
globalThis.TextEncoder = class TextEncoder {
  encode(str: string) { return new Uint8Array(Buffer.from(str, 'utf-8')); }
};
globalThis.TextDecoder = class TextDecoder {
  decode(bytes: Uint8Array) { return Buffer.from(bytes).toString('utf-8'); }
};

// Mock de btoa/atob (não disponíveis no Node.js test environment)
globalThis.btoa = (str: string) => Buffer.from(str, 'binary').toString('base64');
globalThis.atob = (str: string) => Buffer.from(str, 'base64').toString('binary');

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