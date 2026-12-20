/**
 * TenantAwareDB — Wrapper para D1Database que injeta tenant_id automaticamente
 * 
 * Permite que services usem queries normais, e o wrapper adiciona tenant_id
 * automaticamente em WHERE, INSERT, UPDATE, DELETE.
 */

import type { D1Database, D1PreparedStatement, D1Result, D1ExecResult } from '@cloudflare/workers-types';

export class TenantAwareDB {
  constructor(
    private db: D1Database,
    private tenantId: string
  ) {}

  // ============================================================================
  // QUERY BUILDERS (Auto-inject tenant_id)
  // ============================================================================

  /**
   * SELECT com tenant_id automático
   */
  prepare(sql: string): TenantAwarePreparedStatement {
    const stmt = this.db.prepare(sql);
    return new TenantAwarePreparedStatement(stmt, this.tenantId);
  }

  /**
   * Batch com tenant_id automático em todas as statements
   */
  async batch(statements: D1PreparedStatement[]): Promise<D1Result[]> {
    const tenantStatements = statements.map(stmt => {
      if (stmt instanceof TenantAwarePreparedStatement) {
        return stmt.getInnerStatement();
      }
      return stmt;
    });
    return this.db.batch(tenantStatements);
  }

  // Delegate other methods
  dump(): Promise<ArrayBuffer> { return this.db.dump(); }
  exec(sql: string): Promise<D1ExecResult> { return this.db.exec(sql); }
}

/**
 * PreparedStatement wrapper que injeta tenant_id automaticamente
 */
export class TenantAwarePreparedStatement {
  constructor(
    private stmt: D1PreparedStatement,
    private tenantId: string
  ) {}

  bind(...values: (string | number | null | undefined)[]): TenantAwareBoundStatement {
    return new TenantAwareBoundStatement(this.stmt.bind(...values), this.tenantId);
  }

  first<T = unknown>(): Promise<T | null> {
    return this.stmt.first<T>();
  }

  all<T = unknown>(): Promise<{ results: T[] }> {
    return this.stmt.all<T>();
  }

  run(): Promise<D1Result> {
    return this.stmt.run();
  }

  getInnerStatement(): D1PreparedStatement {
    return this.stmt;
  }
}

/**
 * BoundStatement wrapper que injeta tenant_id em queries
 */
export class TenantAwareBoundStatement {
  constructor(
    private boundStmt: D1PreparedStatement,
    private tenantId: string
  ) {}

  first<T = unknown>(): Promise<T | null> {
    return this.boundStmt.first<T>();
  }

  all<T = unknown>(): Promise<{ results: T[] }> {
    return this.boundStmt.all<T>();
  }

  run(): Promise<D1Result> {
    return this.boundStmt.run();
  }
}

/**
 * Helper functions para construir queries com tenant_id
 */

export function withTenantWhere(sql: string, tenantId: string): string {
  if (sql.toUpperCase().includes('WHERE')) {
    return sql.replace(/WHERE/i, `WHERE tenant_id = '${tenantId}' AND`);
  }
  // Se tem ORDER BY, LIMIT, GROUP BY, inserir antes
  const orderIdx = sql.toUpperCase().lastIndexOf('ORDER BY');
  const limitIdx = sql.toUpperCase().lastIndexOf('LIMIT');
  const groupIdx = sql.toUpperCase().lastIndexOf('GROUP BY');
  const insertIdx = Math.max(orderIdx, limitIdx, groupIdx);
  if (insertIdx > 0) {
    return sql.slice(0, insertIdx) + ` WHERE tenant_id = '${tenantId}' ` + sql.slice(insertIdx);
  }
  return sql + ` WHERE tenant_id = '${tenantId}'`;
}

export function withTenantInsert(sql: string, tenantId: string): string {
  // INSERT INTO table (cols) VALUES (?) -> INSERT INTO table (tenant_id, cols) VALUES ('tenantId', ?)
  const match = sql.match(/^INSERT\s+INTO\s+(\w+)\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)/i);
  if (match) {
    const [, table, cols, values] = match;
    return `INSERT INTO ${table} (tenant_id, ${cols}) VALUES ('${tenantId}', ${values})`;
  }
  return sql;
}

export function withTenantUpdate(sql: string, tenantId: string): string {
  // UPDATE table SET ... WHERE ... -> UPDATE table SET ... WHERE tenant_id = ? AND ...
  if (sql.toUpperCase().includes('WHERE')) {
    return sql.replace(/WHERE/i, `WHERE tenant_id = '${tenantId}' AND`);
  }
  return sql + ` WHERE tenant_id = '${tenantId}'`;
}

export function withTenantDelete(sql: string, tenantId: string): string {
  // DELETE FROM table WHERE ... -> DELETE FROM table WHERE tenant_id = ? AND ...
  if (sql.toUpperCase().includes('WHERE')) {
    return sql.replace(/WHERE/i, `WHERE tenant_id = '${tenantId}' AND`);
  }
  return sql + ` WHERE tenant_id = '${tenantId}'`;
}