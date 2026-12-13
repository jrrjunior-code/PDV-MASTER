/**
 * Validação de variáveis de ambiente do Worker (porta de backend/src/config/env.ts).
 *
 * Diferenças do Express:
 * - Vars chegam de bindings do Workers (wrangler vars/secrets), não de dotenv.
 * - initEnv() é chamado uma vez por request no index.ts (custa só na primeira
 *   por isolate — vars não mudam entre requests).
 * - PORT/UPLOAD_PATH/CERTIFICATE_PATH/sync de disco não existem aqui.
 */
import { z } from 'zod';
import type { Bindings } from '../types';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'staging', 'production', 'test']).default('production'),
  CORS_ORIGIN: z.string().optional(),

  // Authentication
  JWT_SECRET: z.string().min(64, 'JWT_SECRET must be at least 64 characters for security'),
  JWT_EXPIRES_IN: z.string().regex(/^\d+[smhd]$/, 'JWT_EXPIRES_IN must be format: 1h, 24h, 7d, etc.').default('24h'),
  JWT_REFRESH_SECRET: z.string().min(64, 'JWT_REFRESH_SECRET must be at least 64 characters'),
  JWT_REFRESH_EXPIRES_IN: z.string().regex(/^\d+[smhd]$/).default('7d'),
  BCRYPT_ROUNDS: z.string().transform(Number).pipe(z.number().min(8).max(16)).prefault('12'),
  CERTIFICATE_ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, 'CERTIFICATE_ENCRYPTION_KEY must be a 64-character hex string (32 bytes)').optional(),

  // Fiscal/SEFAZ
  SEFAZ_ENVIRONMENT: z.enum(['1', '2']).default('2'),
  CSC_ID: z.string().optional(),
  CSC_TOKEN: z.string().optional(),

  // ACBr Monitor (na estação do lojista; do Cloudflare exige Cloudflare Tunnel — fase 2)
  ACBR_HOST: z.string().min(1).default('localhost'),
  ACBR_PORT: z.string().transform(Number).pipe(z.number().min(1).max(65535)).prefault('3434'),

  // File Upload
  MAX_FILE_SIZE: z.string().transform(Number).pipe(z.number().min(1024).max(52428800)).prefault('2097152'),

  // Rate Limiting
  RATE_LIMIT_WINDOW_MS: z.string().transform(Number).pipe(z.number().min(1000).max(3600000)).prefault('900000'),
  RATE_LIMIT_MAX_REQUESTS: z.string().transform(Number).pipe(z.number().min(1).max(10000)).prefault('100'),

  // Logging
  LOG_LEVEL: z.enum(['error', 'warn', 'info', 'debug']).default('info'),

  DEBUG_MODE: z.string().transform(val => val === 'true').prefault('false'),
});

export type WorkerEnv = z.infer<typeof envSchema>;

let cachedEnv: WorkerEnv | null = null;

/**
 * Inicializa/valida as vars a partir dos bindings. Chamado no início do fetch;
 * em isolate quente o cache module-level evita revalidar a cada request.
 */
export const initEnv = (bindings: Bindings): WorkerEnv => {
  if (cachedEnv) return cachedEnv;

  try {
    cachedEnv = envSchema.parse({
      NODE_ENV: bindings.NODE_ENV,
      CORS_ORIGIN: bindings.CORS_ORIGIN,
      JWT_SECRET: bindings.JWT_SECRET,
      JWT_EXPIRES_IN: bindings.JWT_EXPIRES_IN,
      JWT_REFRESH_SECRET: bindings.JWT_REFRESH_SECRET,
      JWT_REFRESH_EXPIRES_IN: bindings.JWT_REFRESH_EXPIRES_IN,
      BCRYPT_ROUNDS: bindings.BCRYPT_ROUNDS,
      CERTIFICATE_ENCRYPTION_KEY: bindings.CERTIFICATE_ENCRYPTION_KEY,
      SEFAZ_ENVIRONMENT: bindings.SEFAZ_ENVIRONMENT,
      CSC_ID: bindings.CSC_ID,
      CSC_TOKEN: bindings.CSC_TOKEN,
      ACBR_HOST: bindings.ACBR_HOST,
      ACBR_PORT: bindings.ACBR_PORT,
      MAX_FILE_SIZE: bindings.MAX_FILE_SIZE,
      RATE_LIMIT_WINDOW_MS: bindings.RATE_LIMIT_WINDOW_MS,
      RATE_LIMIT_MAX_REQUESTS: bindings.RATE_LIMIT_MAX_REQUESTS,
      LOG_LEVEL: bindings.LOG_LEVEL,
      DEBUG_MODE: bindings.DEBUG_MODE,
    });

    if (!bindings.JWT_SECRET) {
      throw new Error('JWT_SECRET é obrigatório: configure com `wrangler secret put JWT_SECRET`');
    }
    if (!bindings.JWT_REFRESH_SECRET) {
      throw new Error('JWT_REFRESH_SECRET é obrigatório: configure com `wrangler secret put JWT_REFRESH_SECRET`');
    }

    console.log('✅ Environment variables validated successfully');
    console.log(`🌍 Environment: ${cachedEnv.NODE_ENV}`);
    return cachedEnv;
  } catch (error) {
    console.error('❌ Environment validation failed:');
    if (error instanceof z.ZodError) {
      error.issues.forEach(err => {
        console.error(`  ${err.path.join('.')}: ${err.message}`);
      });
    } else {
      console.error(error);
    }
    // Sem env validado o JWT ficaria fraco/ausente: falha dura, como no backend.
    throw error;
  }
};

/** Acesso validado (só use após initEnv no request pipeline). */
export const getEnv = (): WorkerEnv => {
  if (!cachedEnv) throw new Error('initEnv() não foi chamado neste request');
  return cachedEnv;
};

export const isProduction = () => getEnv().NODE_ENV === 'production';
export const isDevelopment = () => getEnv().NODE_ENV === 'development';

// Compat: portado de env.ts do backend — exportado como `env` mutável não faz
// sentido aqui, então expomos um proxy imutável para minimizar o diff das rotas.
export const env = new Proxy({} as WorkerEnv, {
  get(_target, prop) {
    return getEnv()[prop as keyof WorkerEnv];
  },
});

// Security audit helper (porta de getSecurityStatus)
export const getSecurityStatus = (envData: WorkerEnv) => ({
  jwtSecretLength: envData.JWT_SECRET ? envData.JWT_SECRET.length : 0,
  refreshTokenEnabled: !!envData.JWT_REFRESH_SECRET,
  bcryptRounds: envData.BCRYPT_ROUNDS,
  rateLimitingEnabled: true,
  securityHeadersEnabled: true,
  environment: envData.NODE_ENV,
});
