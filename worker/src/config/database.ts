/**
 * Camada de banco do Worker (porta de backend/src/config/database.ts).
 *
 * Mantém EXATAMENTE a mesma API (query/queryOne/transaction/checkDatabaseHealth)
 * para que as rotas portadas do Express precisem de mudanças mínimas.
 *
 * Conexão: Hyperdrive → Supabase Postgres. O driver `pg` roda no Workers com
 * nodejs_compat via TCP sockets nativos do runtime.
 */
import { Pool, type PoolClient } from 'pg';

import { AsyncLocalStorage } from 'node:async_hooks';

const requestPool = new AsyncLocalStorage<Pool>();

// Hyperdrive reutiliza conexões no servidor. Os sockets locais pertencem à requisição.
export const withDatabase = async (
  connectionString: string,
  next: () => Promise<void>,
  waitUntil: (task: Promise<void>) => void,
): Promise<void> => {
  const pool = new Pool({
    connectionString,
    max: 5, // Supabase free tem limite de conexões; Hyperdrive multiplexa no edge
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

  pool.on('error', (err) => {
    console.error('Unexpected error on idle client', err);
    // Não derruba o isolate em erro transiente de pool.
  });

  try {
    await requestPool.run(pool, next);
  } finally {
    waitUntil(pool.end());
  }
};

const getPool = (): Pool => {
  const pool = requestPool.getStore();
  if (!pool) throw new Error('Consulta fora do contexto da requisição');
  return pool;
};

// Query helpers — API idêntica ao backend
export const query = async (text: string, params?: unknown[]): Promise<any[]> => {
  const p = getPool();
  const start = Date.now();
  console.log('Query: executing via pool.query()...', { text: text.slice(0, 100), poolTotal: p.totalCount, poolIdle: p.idleCount, poolWaiting: p.waitingCount });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Timeout de 30s para Hyperdrive
    const result = await Promise.race([
      p.query(text, params as any[]),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Query timeout 30s')), 30000);
      }),
    ]);
    console.log('Query OK:', { text: text.slice(0, 100), rowCount: result.rowCount, durationMs: Date.now() - start });
    return result.rows;
  } catch (error) {
    console.error('Query error:', { text: text.slice(0, 200), params, durationMs: Date.now() - start, error: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

export const queryOne = async (text: string, params?: unknown[]): Promise<any> => {
  const rows = await query(text, params);
  return rows[0] || null;
};

export const transaction = async <T>(
  callback: (client: PoolClient) => Promise<T>
): Promise<T> => {
  const p = getPool();
  const client = await p.connect();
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

export interface DatabaseHealth {
  ok: boolean;
  latencyMs: number;
  error?: string;
}

/** SELECT 1 com latência — /health devolve 503 quando o Postgres não responde. */
export const checkDatabaseHealth = async (): Promise<DatabaseHealth> => {
  const started = Date.now();
  try {
    const p = getPool();
    const client = await p.connect();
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
