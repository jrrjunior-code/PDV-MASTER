/**
 * Tipos compartilhados do Worker (bindings e contexto Hono).
 */

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: 'ADMIN' | 'CASHIER';
}

// Rate Limiting binding (unsafe / beta) — presente quando configurado no wrangler.jsonc
export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Bindings {
  // Bindings de recursos
  HYPERDRIVE: Hyperdrive;
  UPLOADS: R2Bucket;
  ASSETS: Fetcher;
  RATE_LIMITER?: RateLimitBinding;

  // Vars (secrets ficam aqui também em runtime)
  NODE_ENV?: string;
  CORS_ORIGIN?: string;
  JWT_SECRET?: string;
  JWT_EXPIRES_IN?: string;
  JWT_REFRESH_SECRET?: string;
  JWT_REFRESH_EXPIRES_IN?: string;
  BCRYPT_ROUNDS?: string;
  CERTIFICATE_ENCRYPTION_KEY?: string;
  SEFAZ_ENVIRONMENT?: string;
  CSC_ID?: string;
  CSC_TOKEN?: string;
  ACBR_HOST?: string;
  ACBR_PORT?: string;
  MAX_FILE_SIZE?: string;
  RATE_LIMIT_WINDOW_MS?: string;
  RATE_LIMIT_MAX_REQUESTS?: string;
  LOG_LEVEL?: string;
  DEBUG_MODE?: string;
}

export interface Variables {
  user?: AuthUser;
}

export type AppEnv = {
  Bindings: Bindings;
  Variables: Variables;
};
