import path from 'path';
import { z } from 'zod';
import dotenv from 'dotenv';

// Load environment variables from the repo root and backend-local config.
// In this monorepo, the shared .env is stored at the project root and the
// backend is often started from its own directory, so we must resolve both.
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config();
dotenv.config({ path: '.env.production' }); // Load production env if exists

// Environment validation schema
/**
 * Relatório item 16: SSL só é obrigatório quando o banco está em host público.
 * Hostnames internos do Docker, localhost e IPs RFC1918 são considerados
 * redes privadas. O Cloud SQL via socket Unix nunca depende de SSL de rede.
 */
const isDatabaseSslRequired = (host: string, instanceConnectionName?: string): boolean => {
  if (instanceConnectionName) return false;

  const normalized = (host || '').trim().toLowerCase();

  if (!normalized) return false;

  // Hostname interno do compose / loopback
  if (
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === 'postgres' ||
    normalized.endsWith('.internal') ||
    normalized.endsWith('.local')
  ) {
    return false;
  }

  // Hostname sem ponto é a própria máquina, tratado como interno
  if (!normalized.includes('.') && !/^\d/.test(normalized)) return false;

  // IP de loopback e redes privadas (RFC1918/CGNAT/link-local)
  if (/^\d+\.\d+\.\d+\.\d+$/.test(normalized)) {
    const [a, b] = normalized.split('.').map(Number);
    if (a === 127 || a === 10 || a === 0) return false;
    if (a === 192 && b === 168) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 169 && b === 254) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    return true;
  }

  return true;
};

export { isDatabaseSslRequired };

const envSchema = z.object({
  // Server Configuration
  PORT: z.string().transform(Number).pipe(z.number().min(1000).max(65535)).prefault('3001'),
  NODE_ENV: z.enum(['development', 'staging', 'production', 'test']).default('development'),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),

  // Database Configuration
  DATABASE_HOST: z.string().min(1).optional(),
  DATABASE_PORT: z.string().transform(Number).pipe(z.number().min(1).max(65535)).prefault('5432'),
  DATABASE_NAME: z.string().min(1).optional(),
  DATABASE_USER: z.string().min(1).optional(),
  DATABASE_PASSWORD: z.string().min(1).optional(), // ⚠️ Never log this in production
  DATABASE_SSL: z.string().transform(val => val === 'true').prefault('false'),
  DATABASE_MAX_CONNECTIONS: z.string().transform(Number).pipe(z.number().min(1).max(100)).prefault('10'),
  DATABASE_URL: z.string().optional(), // For production cloud databases

  // Authentication - Enhanced Security
  JWT_SECRET: z.string().min(64, 'JWT_SECRET must be at least 64 characters for security'), // Minimum 64 chars required
  JWT_EXPIRES_IN: z.string().regex(/^\d+[smhd]$/, 'JWT_EXPIRES_IN must be format: 1h, 24h, 7d, etc.').default('24h'),
  JWT_REFRESH_SECRET: z.string().min(64, 'JWT_REFRESH_SECRET must be at least 64 characters'),
  JWT_REFRESH_EXPIRES_IN: z.string().regex(/^\d+[smhd]$/).default('7d'),
  BCRYPT_ROUNDS: z.string().transform(Number).pipe(z.number().min(8).max(16)).prefault('12'),
  CERTIFICATE_ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, 'CERTIFICATE_ENCRYPTION_KEY must be a 64-character hex string (32 bytes)').optional(),

  // Primeiro boot: senha do admin criado por src/scripts/seed.ts (relatório
  // item 9). Opcional fora de produção; em produção o seed exige o valor.
  ADMIN_INITIAL_PASSWORD: z.string().min(8, 'ADMIN_INITIAL_PASSWORD must be at least 8 characters').optional(),

  // File Upload Security
  MAX_FILE_SIZE: z.string().transform(Number).pipe(z.number().min(1024).max(52428800)).prefault('2097152'), // 2MB default
  ALLOWED_FILE_TYPES: z.string().optional(),
  UPLOAD_PATH: z.string().default('./uploads'),

  // Email Configuration
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.string().transform(Number).pipe(z.number().min(1).max(65535)).optional(),
  SMTP_SECURE: z.string().transform(val => val === 'true').optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(), // ⚠️ Never log this

  // Fiscal/SEFAZ Configuration
  SEFAZ_ENVIRONMENT: z.enum(['1', '2']).default('2'), // 1=Production, 2=Homologation
  CSC_ID: z.string().optional(),
  CSC_TOKEN: z.string().optional(),

  // ACBr Monitor (relatório item 11): roda na ESTAÇÃO do lojista, fora do
  // container — o compose aponta para host.docker.internal por padrão.
  // A linha `acbr` em settings (tela de Configurações) sobrescreve o env.
  ACBR_HOST: z.string().min(1).default('localhost'),
  ACBR_PORT: z.string().transform(Number).pipe(z.number().min(1).max(65535)).prefault('3434'),

  // Certificado digital (relatório item 12): caminho do .pfx montado por
  // volume no compose (backend/certs → /app/certs), nunca embutido na imagem.
  CERTIFICATE_PATH: z.string().min(1).default('./certs/nfce_certificate.pfx'),

  // Sync Configuration
  MAX_SYNC_ITEMS: z.string().transform(Number).pipe(z.number().min(1).max(10000)).prefault('1000'),
  SYNC_RETRY_ATTEMPTS: z.string().transform(Number).pipe(z.number().min(0).max(10)).prefault('3'),
  SYNC_BATCH_SIZE: z.string().transform(Number).pipe(z.number().min(1).max(500)).prefault('50'),
  SYNC_TIMEOUT_MS: z.string().transform(Number).pipe(z.number().min(1000).max(120000)).prefault('30000'),

  // Rate Limiting
  RATE_LIMIT_WINDOW_MS: z.string().transform(Number).pipe(z.number().min(1000).max(3600000)).prefault('900000'),
  RATE_LIMIT_MAX_REQUESTS: z.string().transform(Number).pipe(z.number().min(1).max(10000)).prefault('100'),
  RATE_LIMIT_SKIP_SUCCESSFUL_REQUESTS: z.string().transform(val => val === 'true').prefault('false'),

  // Security Headers
  SECURITY_HELMET: z.string().transform(val => val === 'true').prefault('true'),
  CONTENT_SECURITY_POLICY: z.string().optional(),
  HSTS_MAX_AGE: z.string().transform(Number).optional(),

  // Logging
  // Relatório item 33: variáveis de log-em-arquivo validavam e nada
  // escrevia em arquivo — variáveis-mortas removidas (logs vão para o
  // stdout do container; aggregator = docker logs do host).
  LOG_LEVEL: z.enum(['error', 'warn', 'info', 'debug']).default('info'),

  // Monitoring
  // Relatório item 33: sem endpoint de métricas real, a variável era
  // mentira (validada e ignorada) — removida.
  HEALTH_CHECK_ENDPOINT: z.string().default('/health'),

  // Cache removido no item 25: o app nunca teve um pool de cache real —
  // variáveis de cache eram variáveis-mortas que sugeriam funcionalidade
  // inexistente.

  // API Security
  IP_WHITELIST: z.string().optional(),
  CORS_CREDENTIALS: z.string().transform(val => val === 'true').prefault('false'),

  // Development flags - Remove in production
  DEBUG_MODE: z.string().transform(val => val === 'true').prefault('false'),
  EXPOSE_SWAGGER: z.string().transform(val => val === 'true').prefault('false'),
});

// Validate environment variables
let env: z.infer<typeof envSchema>;

try {
  env = envSchema.parse(process.env);
  if (!env.DATABASE_URL) {
    for (const field of ['DATABASE_HOST', 'DATABASE_NAME', 'DATABASE_USER', 'DATABASE_PASSWORD'] as const) {
      if (!env[field]) {
        throw new Error(`${field} is required when DATABASE_URL is unset`);
      }
    }
  }

  // Additional security checks
  if (env.NODE_ENV === 'production') {
    // Strict validation for production
    if (!env.JWT_SECRET || env.JWT_SECRET.length < 64) {
      throw new Error('JWT_SECRET must be at least 64 characters in production');
    }
    if (!env.JWT_REFRESH_SECRET || env.JWT_REFRESH_SECRET.length < 64) {
      throw new Error('JWT_REFRESH_SECRET must be at least 64 characters in production');
    }

    // Relatório item 16: o SSL em rede é exigido só quando o banco está em
    // host público (nuvem). O Postgres interno do compose e localhost/rede
    // privada não precisam de TLS — exigir causava falha de boot. O host real
    // vem de DATABASE_URL quando presente, e o sslmode da própria URL também
    // satisfaz a exigência.
    if (!process.env.INSTANCE_CONNECTION_NAME) {
      const urlHost = (() => {
        const url = process.env.DATABASE_URL;
        if (!url) return '';
        try {
          return new URL(url).hostname;
        } catch {
          return ''; // parseDatabaseUrl acusará depois; aqui não exigimos SSL
        }
      })();
      const urlSslMode = /(^|[&?])sslmode=(require|verify-full|verify-ca)/.test(process.env.DATABASE_URL || '');
      const dbHost = urlHost || env.DATABASE_HOST || '';

      if (!process.env.DATABASE_SSL && !urlSslMode && isDatabaseSslRequired(dbHost)) {
        throw new Error('DATABASE_SSL must be enabled when the database host is public (production)');
      }
    }

    if (env.DEBUG_MODE === true) {
      throw new Error('DEBUG_MODE must be disabled in production');
    }
    if (!env.CERTIFICATE_ENCRYPTION_KEY) {
      throw new Error('CERTIFICATE_ENCRYPTION_KEY is required in production');
    }
  }

  console.log('✅ Environment variables validated successfully');
  console.log(`🌍 Environment: ${env.NODE_ENV}`);
  console.log(`🔒 Security Level: ${env.NODE_ENV === 'production' ? 'HIGH' : 'STANDARD'}`);

} catch (error) {
  console.error('❌ Environment validation failed:');
  if (error instanceof z.ZodError) {
    error.issues.forEach(err => {
      console.error(`  ${err.path.join('.')}: ${err.message}`);
    });
  } else {
    console.error(error);
  }
  // A misconfigured security variable must never degrade silently: an
  // unvalidated env means a weak or missing JWT_SECRET at runtime.
  process.exit(1);
}

// Export validated configuration
export { env };

// Helper functions
export const isProduction = () => env.NODE_ENV === 'production';
export const isDevelopment = () => env.NODE_ENV === 'development';
export const isSecureMode = () => env.SECURITY_HELMET && (isProduction() || env.SECURITY_HELMET);

// Security audit helper
export const getSecurityStatus = () => ({
  jwtSecretLength: env.JWT_SECRET ? env.JWT_SECRET.length : 0,
  refreshTokenEnabled: !!env.JWT_REFRESH_SECRET,
  bcryptRounds: env.BCRYPT_ROUNDS,
  databaseSSL: env.DATABASE_SSL,
  rateLimitingEnabled: true,
  securityHeadersEnabled: env.SECURITY_HELMET,
  environment: env.NODE_ENV,
  secureMode: isSecureMode()
});
