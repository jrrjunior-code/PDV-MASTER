/**
 * Export direto Supabase (PostgreSQL) -> Cloudflare D1 (SQLite).
 *
 * Gera um unico arquivo import.sql com limpeza das tabelas, INSERTs
 * convertidos para os tipos do D1 (boolean -> 0/1, timestamptz -> ISO8601,
 * numeric -> REAL, jsonb -> JSON.stringify) e restauracao dos triggers
 * de estoque/saldo que sao desativados durante a carga em lote.
 *
 * Pre-requisitos:
 *   - Node >= 22 e o pacote `pg` disponivel (npm install pg)
 *   - Migrations D1 aplicadas (workers/migrations/*.sql)
 *
 * Uso (PowerShell):
 *   $env:DATABASE_URL = "postgresql://...:5432/postgres"
 *   node scripts/export-supabase-to-d1.mjs ./d1_batches
 *   npx wrangler d1 execute pdv-master-prod --remote --file=./d1_batches/import.sql
 *     (executar dentro de PDV-MASTER/workers, onde esta o wrangler.jsonc)
 *
 * Observacao: o usuario admin@pdvmaster.com (id KEEP_ADMIN_ID) e preservado.
 */

import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});
await client.connect();

const KEEP_ADMIN_ID = 'admin-0001-0000-0000-000000000001';

// Target tables in dependency order (parents first). Columns match D1 after 0002_schema_parity.
const tables = [
  {
    name: 'users',
    columns: ['id', 'name', 'email', 'password_hash', 'role', 'is_active', 'created_at', 'updated_at', 'created_by', 'updated_by', 'must_change_password', 'token_version'],
  },
  {
    name: 'suppliers',
    columns: ['id', 'name', 'document', 'email', 'phone', 'address', 'created_by', 'created_at', 'updated_at', 'is_active', 'fantasy_name', 'postal_code', 'city', 'state', 'neighborhood', 'street_complement', 'street_number', 'reference_point', 'cellphone'],
  },
  {
    name: 'customers',
    columns: ['id', 'name', 'document', 'email', 'phone', 'address', 'credit_limit', 'current_debt', 'is_active', 'created_at', 'updated_at', 'created_by', 'updated_by', 'birth_date', 'postal_code', 'city', 'state', 'neighborhood', 'street_complement', 'street_number', 'reference_point', 'cellphone'],
  },
  {
    name: 'products',
    columns: ['id', 'code', 'name', 'price', 'cost', 'stock', 'min_stock', 'ncm', 'cest', 'origin', 'tax_group', 'unit', 'barcode', 'description', 'is_active', 'image_url', 'created_at', 'updated_at', 'created_by', 'updated_by', 'supplier_name', 'image_name'],
  },
  {
    name: 'settings',
    columns: ['id', 'key', 'value', 'description', 'is_system', 'created_at', 'updated_at', 'created_by', 'updated_by'],
  },
  {
    name: 'cash_registers',
    columns: ['id', 'status', 'opened_at', 'operator_id', 'opening_balance', 'current_balance', 'system_calculated', 'user_counted', 'difference', 'closed_at', 'final_count', 'created_at'],
  },
  {
    name: 'sales',
    columns: ['id', 'total', 'subtotal', 'discount', 'payment_method', 'customer_id', 'operator_id', 'register_id', 'date', 'created_at', 'is_cancelled', 'cancellation_reason', 'notes', 'fiscal_status', 'access_key', 'request_id', 'request_hash', 'response_snapshot', 'fiscal_protocol', 'fiscal_xml_path'],
  },
  {
    name: 'sale_items',
    columns: ['id', 'sale_id', 'product_id', 'quantity', 'unit_price', 'discount', 'total', 'created_at'],
  },
  {
    name: 'sale_payments',
    columns: ['id', 'sale_id', 'method', 'amount'],
  },
  {
    name: 'cash_transactions',
    columns: ['id', 'register_id', 'type', 'amount', 'description', 'reference_id', 'operator_id', 'date', 'created_at'],
  },
  {
    name: 'kardex',
    columns: ['id', 'product_id', 'type', 'quantity', 'balance_after', 'sale_id', 'register_id', 'reference_doc', 'description', 'date', 'created_at', 'operator_id'],
  },
  {
    name: 'financial_records',
    columns: ['id', 'type', 'description', 'amount', 'category', 'date', 'status', 'due_date', 'reference_id', 'notes', 'created_at', 'updated_at', 'created_by', 'updated_by', 'supplier_id'],
  },
  {
    name: 'audit_logs',
    columns: ['id', 'user_id', 'user_role', 'action', 'resource_type', 'resource_id', 'details', 'ip_address', 'user_agent', 'timestamp', 'severity'],
  },
  {
    name: 'sync_queue',
    columns: ['id', 'device_id', 'type', 'collection', 'data', 'timestamp', 'retry_count', 'last_error', 'status', 'created_at', 'synced_at'],
  },
];

// Fetch column types from Postgres.
const typeMap = new Map();
const colsRes = await client.query(`
  SELECT table_name, column_name, udt_name
  FROM information_schema.columns
  WHERE table_schema = 'public'
`);
for (const r of colsRes.rows) {
  typeMap.set(`${r.table_name}.${r.column_name}`, r.udt_name);
}

const NUMERIC_TYPES = new Set(['int2', 'int4', 'int8', 'float4', 'float8', 'numeric']);
const BOOL_TYPES = new Set(['bool']);
const JSON_TYPES = new Set(['json', 'jsonb']);
const TS_TYPES = new Set(['timestamp', 'timestamptz']);
const DATE_TYPES = new Set(['date']);

function convert(udt, value) {
  if (value === null || value === undefined) return null;
  if (BOOL_TYPES.has(udt)) return value ? 1 : 0;
  if (NUMERIC_TYPES.has(udt)) return Number(value);
  if (JSON_TYPES.has(udt)) return JSON.stringify(value);
  if (TS_TYPES.has(udt)) {
    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) throw new Error(`Invalid timestamp: ${value}`);
    return d.toISOString();
  }
  if (DATE_TYPES.has(udt)) {
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    return String(value).slice(0, 10);
  }
  return String(value);
}

function sqlLiteral(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return 'NULL';
    return String(v);
  }
  return "'" + String(v).replace(/'/g, "''") + "'";
}

const out = [];
out.push('-- Generated by export_all.mjs from Supabase PostgreSQL -> Cloudflare D1');
out.push('-- Data-mutating triggers are dropped during bulk import and restored afterwards.');
out.push('');
out.push('-- 1) Disable data-mutating triggers');
out.push('DROP TRIGGER IF EXISTS trigger_kardex_stock_update;');
out.push('DROP TRIGGER IF EXISTS trigger_cash_transactions_balance_insert;');
out.push('DROP TRIGGER IF EXISTS trigger_cash_transactions_balance_delete;');
out.push('');

// Cleanup in reverse dependency order.
const deleteOrder = [...tables].reverse().map((t) => t.name);
out.push('-- 2) Clear existing D1 rows (keeps deployed admin account)');
for (const name of deleteOrder) {
  if (name === 'users') {
    out.push(`DELETE FROM users WHERE id <> '${KEEP_ADMIN_ID}';`);
  } else {
    out.push(`DELETE FROM ${name};`);
  }
}
out.push('');

const counts = {};
const insertBlocks = [];

out.push('-- 3) Import Supabase data');

for (const table of tables) {
  const colList = table.columns.map((c) => `"${c}"`).join(', ');
  const selectList = table.columns.map((c) => `"${c}"`).join(', ');
  const res = await client.query(`SELECT ${selectList} FROM public."${table.name}"`);
  counts[table.name] = res.rowCount;

  let rows = res.rows;
  if (table.name === 'users') {
    // users has self-referencing FKs (created_by/updated_by); insert in dependency order.
    const inserted = new Set([KEEP_ADMIN_ID]);
    const pending = [...rows];
    const ordered = [];
    while (pending.length) {
      const idx = pending.findIndex(
        (r) =>
          (!r.created_by || inserted.has(r.created_by)) &&
          (!r.updated_by || inserted.has(r.updated_by))
      );
      if (idx === -1) {
        ordered.push(...pending);
        break;
      }
      const [row] = pending.splice(idx, 1);
      ordered.push(row);
      inserted.add(row.id);
    }
    rows = ordered;
  }

  const lines = [];
  for (const row of rows) {
    const values = table.columns.map((col) => {
      const key = `${table.name}.${col}`;
      if (!typeMap.has(key)) throw new Error(`Unknown column type for ${key}`);
      return sqlLiteral(convert(typeMap.get(key), row[col]));
    });
    lines.push(`INSERT INTO ${table.name} (${colList}) VALUES (${values.join(', ')});`);
  }
  insertBlocks.push({ name: table.name, lines });
}

// Emit inserts in parent->child order.
for (const block of insertBlocks) {
  if (!block.lines.length) continue;
  out.push(`-- ${block.name} (${block.lines.length} rows)`);
  out.push(...block.lines);
  out.push('');
}

out.push('-- 4) Restore data-mutating triggers');
out.push(`CREATE TRIGGER trigger_kardex_stock_update
    AFTER INSERT ON kardex
    FOR EACH ROW
    BEGIN
        UPDATE products SET stock = NEW.balance_after, updated_at = datetime('now')
        WHERE id = NEW.product_id;
    END;`);
out.push(`CREATE TRIGGER trigger_cash_transactions_balance_insert
    AFTER INSERT ON cash_transactions
    FOR EACH ROW
    BEGIN
        UPDATE cash_registers
        SET current_balance = current_balance +
            CASE NEW.type
                WHEN 'SALE'   THEN NEW.amount
                WHEN 'SUPPLY' THEN NEW.amount
                WHEN 'BLEED'  THEN -NEW.amount
                ELSE 0
            END
        WHERE id = NEW.register_id;
    END;`);
out.push(`CREATE TRIGGER trigger_cash_transactions_balance_delete
    AFTER DELETE ON cash_transactions
    FOR EACH ROW
    BEGIN
        UPDATE cash_registers
        SET current_balance = current_balance +
            CASE OLD.type
                WHEN 'SALE'   THEN -OLD.amount
                WHEN 'SUPPLY' THEN -OLD.amount
                WHEN 'BLEED'  THEN OLD.amount
                ELSE 0
            END
        WHERE id = OLD.register_id;
    END;`);
out.push('');
out.push("INSERT INTO products_fts(products_fts) VALUES('rebuild');");
out.push('');

const outDir = process.argv[2] || './d1_batches';
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'import.sql');
fs.writeFileSync(outFile, out.join('\n'), 'utf8');

console.log('Exported tables:', JSON.stringify(counts, null, 2));
console.log(`Total rows: ${Object.values(counts).reduce((a, b) => a + b, 0)}`);
console.log(`SQL file: ${outFile} (${(fs.statSync(outFile).size / 1024).toFixed(1)} KB)`);

// Referential integrity checks (advisory).
const fkChecks = [
  ['sales orphan operator', `SELECT COUNT(*)::int c FROM sales s LEFT JOIN users u ON u.id=s.operator_id WHERE u.id IS NULL`],
  ['sales orphan customer', `SELECT COUNT(*)::int c FROM sales s LEFT JOIN customers c ON c.id=s.customer_id WHERE s.customer_id IS NOT NULL AND c.id IS NULL`],
  ['sales orphan register', `SELECT COUNT(*)::int c FROM sales s LEFT JOIN cash_registers cr ON cr.id=s.register_id WHERE s.register_id IS NOT NULL AND cr.id IS NULL`],
  ['sale_items orphan sale', `SELECT COUNT(*)::int c FROM sale_items si LEFT JOIN sales s ON s.id=si.sale_id WHERE s.id IS NULL`],
  ['sale_items orphan product', `SELECT COUNT(*)::int c FROM sale_items si LEFT JOIN products p ON p.id=si.product_id WHERE p.id IS NULL`],
  ['cash_transactions orphan register', `SELECT COUNT(*)::int c FROM cash_transactions ct LEFT JOIN cash_registers cr ON cr.id=ct.register_id WHERE cr.id IS NULL`],
  ['cash_transactions orphan operator', `SELECT COUNT(*)::int c FROM cash_transactions ct LEFT JOIN users u ON u.id=ct.operator_id WHERE u.id IS NULL`],
  ['kardex orphan product', `SELECT COUNT(*)::int c FROM kardex k LEFT JOIN products p ON p.id=k.product_id WHERE p.id IS NULL`],
  ['kardex orphan operator', `SELECT COUNT(*)::int c FROM kardex k LEFT JOIN users u ON u.id=k.operator_id WHERE k.operator_id IS NOT NULL AND u.id IS NULL`],
  ['kardex orphan sale', `SELECT COUNT(*)::int c FROM kardex k LEFT JOIN sales s ON s.id=k.sale_id WHERE k.sale_id IS NOT NULL AND s.id IS NULL`],
  ['audit orphan user', `SELECT COUNT(*)::int c FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id WHERE a.user_id IS NOT NULL AND u.id IS NULL`],
];
let orphanTotal = 0;
for (const [label, sql] of fkChecks) {
  const r = await client.query(sql);
  const c = r.rows[0].c;
  orphanTotal += c;
  if (c > 0) console.log(`FK WARNING ${label}: ${c}`);
}
console.log(orphanTotal === 0 ? 'Referential integrity: OK (0 orphans)' : `Referential integrity: ${orphanTotal} orphan rows`);

await client.end();
