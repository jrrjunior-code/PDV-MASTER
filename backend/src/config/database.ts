import { Pool, PoolClient } from 'pg';
import fs from 'fs';
import path from 'path';

export interface DatabaseConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  ssl: boolean;
  maxConnections: number;
}

// Database configuration
// import * as functions from 'firebase-functions'; 

export interface ParsedDatabaseUrl {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  query?: string;
}

/**
 * Parseia DATABASE_URL (relatório item 15): antes a variável era validada no
 * env.ts e ignorada aqui — quem configurasse só a URL caía em localhost.
 */
export const parseDatabaseUrl = (url: string): ParsedDatabaseUrl => {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    throw new Error('DATABASE_URL inválida: não é uma URL válida');
  }

  if (!/^postgres(ql)?:$/.test(parsed.protocol)) {
    throw new Error('DATABASE_URL inválida: use postgres:// ou postgresql://');
  }

  return {
    host: parsed.hostname,
    port: Number(parsed.port || 5432),
    database: decodeURIComponent(parsed.pathname.replace(/^\//, '')) || 'pdv_master',
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    query: parsed.search ? parsed.search.slice(1) : undefined,
  };
};

export const getDBConfig = (): DatabaseConfig => {
  // Check if running in Firebase Functions environment (Cloud SQL)
  // We use INSTANCE_CONNECTION_NAME to detect this
  if (process.env.INSTANCE_CONNECTION_NAME && process.env.NODE_ENV === 'production') {
    return {
      host: `/cloudsql/${process.env.INSTANCE_CONNECTION_NAME}`, // Unix socket path
      port: 5432,
      database: process.env.DB_NAME || 'pdv_master',
      user: process.env.DB_USER || 'postgres',
      password: process.env.DB_PASS || 'postgres',
      ssl: false,
      maxConnections: 10,
    };
  }

  // DATABASE_URL tem precedência (Supabase/Cloud SQL/Railway...): item 15.
  if (process.env.DATABASE_URL) {
    const fromUrl = parseDatabaseUrl(process.env.DATABASE_URL);

    return {
      host: fromUrl.host,
      port: fromUrl.port,
      database: fromUrl.database,
      user: fromUrl.user,
      password: fromUrl.password,
      ssl:
        process.env.DATABASE_SSL === 'true' ||
        /(^|&)sslmode=(require|verify-full|verify-ca)/.test(fromUrl.query ?? ''),
      maxConnections: parseInt(process.env.DATABASE_MAX_CONNECTIONS || '10'),
    };
  }

  return {
    host: process.env.DATABASE_HOST || 'localhost',
    port: parseInt(process.env.DATABASE_PORT || '5432'),
    database: process.env.DATABASE_NAME || 'pdv_master',
    user: process.env.DATABASE_USER || 'pdv_master_user',
    password: process.env.DATABASE_PASSWORD || 'pdv_master_pass',
    ssl: process.env.DATABASE_SSL === 'true',
    maxConnections: parseInt(process.env.DATABASE_MAX_CONNECTIONS || '10'),
  };
};

// Global database pool
let pool: Pool;

// Initialize database connection
export const connectDB = (): Pool => {
  if (!pool) {
    const config = getDBConfig();

    const poolConfig: any = {
      user: config.user,
      password: config.password,
      database: config.database,
      max: config.maxConnections,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000, // Increased timeout for cloud connections
    };

    // If INSTANCE_CONNECTION_NAME is present, use Unix socket (Cloud SQL)
    // Otherwise use TCP (Localhost)
    if (process.env.INSTANCE_CONNECTION_NAME && process.env.NODE_ENV === 'production') {
      poolConfig.host = `/cloudsql/${process.env.INSTANCE_CONNECTION_NAME}`;
      // No port needed for socket connection
    } else {
      poolConfig.host = config.host;
      poolConfig.port = config.port;
      const caFile = process.env.DATABASE_SSL_CA_FILE;
      poolConfig.ssl = config.ssl
        ? { rejectUnauthorized: true, ...(caFile ? { ca: fs.readFileSync(caFile, 'utf8') } : {}) }
        : false;
    }

    const poolConfigToLog = { ...poolConfig };
    delete poolConfigToLog.password;
    poolConfigToLog.ssl = config.ssl;
    console.log('🔌 Database pool created. Config:', JSON.stringify(poolConfigToLog, null, 2));

    pool = new Pool(poolConfig);

    // Handle pool errors
    pool.on('error', (err) => {
      console.error('Unexpected error on idle client', err);
      // Don't crash the process on transient pool errors.
      // The client will be replaced on the next query attempt.
    });
  }

  return pool;
};

// Initialize database and run migrations
export const initDB = async (): Promise<void> => {
  const pool = connectDB();

  try {
    // Test connection
    const client = await pool.connect();
    console.log('✅ Connected to PostgreSQL database');

    // Create required extensions and types if they don't exist
    await createExtensions(client);

    // Baseline: instalação nova não tem nada — aplica o schema.sql completo.
    // (O caminho antigo usava createEssentialTables, que criava só 6 das 14
    // tabelas do schema — relatório item 13.)
    const schemaExists = await client.query(`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'users'
      ) AS exists
    `);
    client.release();

    if (!schemaExists.rows[0].exists) {
      console.log('📝 Schema ausente — aplicando database/schema.sql (baseline)');
      const schemaPath = path.join(__dirname, '../../database/schema.sql');
      await query(fs.readFileSync(schemaPath, 'utf8'));
    }

    // Migrations versionadas (relatório item 13)
    const { runMigrations } = await import('../scripts/migrate.js');
    await runMigrations();

    // Verify schema integrity
    const verifyClient = await pool.connect();
    await verifySchema(verifyClient);
    verifyClient.release();

    console.log('🎯 Database initialized successfully');
  } catch (error) {
    console.error('❌ Database initialization failed:', error);
    throw error;
  }
};

// Create required PostgreSQL extensions
const createExtensions = async (client: any): Promise<void> => {
  await client.query(`
    CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
    CREATE EXTENSION IF NOT EXISTS "pg_trgm";
    CREATE EXTENSION IF NOT EXISTS "btree_gin";
  `);
};

// Verify schema integrity
const verifySchema = async (client: any): Promise<void> => {
  // Check if required tables exist
  const tables = ['users', 'products', 'settings', 'customers', 'sales', 'sale_items'];
  for (const table of tables) {
    const result = await client.query(`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public'
        AND table_name = $1
      );
    `, [table]);

    if (!result.rows[0].exists) {
      throw new Error(`Required table '${table}' does not exist`);
    }
  }
};

// Query helper functions
export const query = async (text: string, params?: any[]): Promise<any[]> => {
  const pool = connectDB();
  const client = await pool.connect();

  try {
    const result = await client.query(text, params);
    return result.rows;
  } finally {
    client.release();
  }
};

export const queryOne = async (text: string, params?: any[]): Promise<any> => {
  const rows = await query(text, params);
  return rows[0] || null;
};

export const transaction = async <T>(
  callback: (client: PoolClient) => Promise<T>
): Promise<T> => {
  const pool = connectDB();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

// Close database connections
export const closeDB = async (): Promise<void> => {
  if (pool) {
    await pool.end();
    pool = null as any;
    console.log('✅ Database connections closed');
  }
};

// Health check
export interface DatabaseHealth {
  ok: boolean;
  latencyMs: number;
  error?: string;
}

/**
 * Health check real de banco (relatório item 26): executa SELECT 1 e mede a
 * latência. /health usa isto para devolver 503 quando o Postgres não
 * responde, em vez de sempre reportar "healthy".
 */
export const checkDatabaseHealth = async (targetPool?: any): Promise<DatabaseHealth> => {
  const started = Date.now();

  try {
    const poolOrDb = targetPool ?? connectDB();
    const client = await poolOrDb.connect();

    try {
      await client.query('SELECT 1');
    } finally {
      client.release();
    }

    return { ok: true, latencyMs: Date.now() - started };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('Database health check failed:', message);
    return { ok: false, latencyMs: Date.now() - started, error: message };
  }
};

export const pingDB = async (): Promise<boolean> => {
  try {
    await query('SELECT 1');
    return true;
  } catch (error) {
    console.error('Database ping failed:', error);
    return false;
  }
};
