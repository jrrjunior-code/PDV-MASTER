#!/usr/bin/env node
/**
 * Script de Migração: Supabase (PostgreSQL) → Cloudflare D1 (SQLite)
 * 
 * Uso:
 *   # 1. Export do Supabase (somente dados, com INSERTs)
 *   pg_dump --data-only --column-inserts --no-owner --no-privileges \
 *     -h <host> -U <user> -d <db> > supabase_data.sql
 * 
 *   # 2. Rode este script
 *   node migrate-supabase-to-d1.mjs supabase_data.sql --output-dir ./d1_batches
 * 
 *   # 3. Importe os batches no D1
 *   for f in ./d1_batches/*.sql; do
 *     cf d1 query <DB_ID> --file="$f"
 *   done
 * 
 * Transformações aplicadas:
 * - UUID: mantido como string canônica
 * - TIMESTAMPTZ: convertido para ISO8601 UTC (YYYY-MM-DDTHH:MM:SS.mmmZ)
 * - BOOLEAN: true/false → 1/0
 * - JSONB: JSON.stringify() (escapa aspas)
 * - ENUM values: mantidos como string (já compatíveis com CHECK)
 * - NULL: preservado
 * - Bytea: base64 (se houver)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ============================================================================
// CONFIGURAÇÃO
// ============================================================================

const BATCH_SIZE = 1000; // Rows per batch file (D1 limit: 1000 queries per Worker invocation)

// Parse args manually to handle --help and --output-dir
const args = process.argv.slice(2);
const INPUT_FILE = args.find(a => !a.startsWith('--'));
const OUTPUT_DIR = args.includes('--output-dir')
  ? args[args.indexOf('--output-dir') + 1]
  : './d1_batches';

if (args.includes('--help') || !INPUT_FILE) {
  console.error(`
Uso: node migrate-supabase-to-d1.mjs <arquivo_supabase_data.sql> [--output-dir <dir>]

Exemplo:
  pg_dump --data-only --column-inserts --no-owner --no-privileges -h host -U user db > data.sql
  node migrate-supabase-to-d1.mjs data.sql --output-dir ./d1_batches
`);
  process.exit(1);
}

// ============================================================================
// TRANSFORMADORES
// ============================================================================

/**
 * Converte valor PostgreSQL para SQLite/D1
 */
function transformValue(val) {
  // NULL
  if (val === 'NULL') return 'NULL';

  // Boolean: true/false → 1/0
  if (val === 'true') return '1';
  if (val === 'false') return '0';

  // Timestamp with timezone: '2026-12-13 14:30:00.123+00' → '2026-12-13T14:30:00.123Z'
  const tzMatch = val.match(/^'(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?)(?:[+-]\d{2}:?\d{2}|Z)'$/);
  if (tzMatch) {
    const iso = tzMatch[1].replace(' ', 'T') + 'Z';
    return `'${iso}'`;
  }

  // Timestamp without timezone: '2026-12-13 14:30:00.123' → '2026-12-13T14:30:00.123Z'
  const tsMatch = val.match(/^'(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?'?)$/);
  if (tsMatch) {
    const iso = tsMatch[1].replace(' ', 'T') + 'Z';
    return `'${iso}'`;
  }

  // Date: '2026-12-13' → '2026-12-13'
  const dateMatch = val.match(/^'(\d{4}-\d{2}-\d{2})'$/);
  if (dateMatch) return `'${dateMatch[1]}'`;

  // UUID: já está no formato correto
  if (val.match(/^'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'$/i)) {
    return val.toLowerCase();
  }

  // JSONB: '{...}' → escapa aspas simples para SQLite
  if (val.startsWith("'") && val.endsWith("'") && (val.includes('{') || val.includes('['))) {
    try {
      const parsed = JSON.parse(val.slice(1, -1));
      // Re-serializa com aspas simples escapadas (duplicadas no SQLite)
      return "'" + JSON.stringify(parsed).replace(/'/g, "''") + "'";
    } catch {
      // Não é JSON válido, mantém como está
    }
  }

  // Bytea: \x... → base64 (se houver)
  if (val.startsWith("'\\x")) {
    const hex = val.slice(3, -1);
    const base64 = Buffer.from(hex, 'hex').toString('base64');
    return `'${base64}'`;
  }

  // Interval: '1 day' → mantém como string (SQLite não tem interval)
  if (val.match(/^'\d+\s+\w+'$/)) {
    return val;
  }

  // Default: retorna como está (strings, números, etc.)
  return val;
}

/**
 * Processa uma linha INSERT do pg_dump
 * Ex: INSERT INTO table (col1, col2) VALUES ('val1', 'val2'), ('val3', 'val4');
 */
function processInsertLine(line) {
  // Regex para capturar: INSERT INTO table (cols) VALUES (row1), (row2), ...;
  const match = line.match(/^INSERT INTO\s+(\w+)\s*\(([^)]+)\)\s*VALUES\s+(.+);$/i);
  if (!match) return [line]; // Não é INSERT padrão, retorna original

  const table = match[1];
  const columns = match[2].split(',').map(c => c.trim());
  const valuesPart = match[3].trim();

  // Divide em tuplas: (val1, val2), (val3, val4)
  // Cuidado com vírgulas dentro de strings/arrays
  const rows = [];
  let current = '';
  let depth = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;

  for (let i = 0; i < valuesPart.length; i++) {
    const char = valuesPart[i];
    const next = valuesPart[i + 1];

    if (char === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
    } else if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
    } else if (char === '(' && !inSingleQuote && !inDoubleQuote) {
      depth++;
    } else if (char === ')' && !inSingleQuote && !inDoubleQuote) {
      depth--;
    } else if (char === ',' && depth === 1 && !inSingleQuote && !inDoubleQuote) {
      // Fim de uma tupla
      rows.push(current.trim());
      current = '';
      continue;
    }

    current += char;
  }
  if (current.trim()) rows.push(current.trim());

  // Processa cada tupla
  return rows.map(row => {
    // Remove parênteses externos
    const inner = row.startsWith('(') && row.endsWith(')') ? row.slice(1, -1) : row;

    // Divide valores (mesma lógica de parsing)
    const values = [];
    let val = '';
    inSingleQuote = false;
    inDoubleQuote = false;

    for (let i = 0; i < inner.length; i++) {
      const char = inner[i];
      if (char === "'" && !inDoubleQuote) {
        inSingleQuote = !inSingleQuote;
      } else if (char === '"' && !inSingleQuote) {
        inDoubleQuote = !inDoubleQuote;
      } else if (char === ',' && !inSingleQuote && !inDoubleQuote) {
        values.push(val.trim());
        val = '';
        continue;
      }
      val += char;
    }
    if (val.trim()) values.push(val.trim());

    // Transforma cada valor
    const transformed = values.map(transformValue);

    // Reconstrói INSERT
    return `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${transformed.join(', ')});`;
  });
}

/**
 * Determina ordem de inserção baseada em FKs (tabelas pai antes de filhas)
 */
const TABLE_ORDER = [
  'users',
  'settings',
  'products',
  'customers',
  'cash_registers',
  'sales',
  'sale_items',
  'sale_payments',
  'cash_transactions',
  'kardex',
  'financial_records',
  'suppliers',
  'sync_queue',
  'audit_logs'
];

// ============================================================================
// MAIN
// ============================================================================

async function main() {
  console.log(`📥 Lendo: ${INPUT_FILE}`);
  const content = fs.readFileSync(INPUT_FILE, 'utf-8');

  // Cria diretório de saída
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  // Agrupa INSERTs por tabela
  const insertsByTable = {};
  const otherStatements = [];

  const lines = content.split('\n');
  let currentStatement = '';

  for (const line of lines) {
    currentStatement += line + '\n';

    if (line.trim().endsWith(';')) {
      const stmt = currentStatement.trim();
      currentStatement = '';

      if (stmt.toUpperCase().startsWith('INSERT INTO')) {
        const processed = processInsertLine(stmt);
        for (const p of processed) {
          // Extrai tabela do INSERT processado
          const tableMatch = p.match(/^INSERT INTO\s+(\w+)/i);
          if (tableMatch) {
            const table = tableMatch[1];
            if (!insertsByTable[table]) insertsByTable[table] = [];
            insertsByTable[table].push(p);
          } else {
            otherStatements.push(p);
          }
        }
      } else {
        otherStatements.push(stmt);
      }
    }
  }

  // Estatísticas
  let totalRows = 0;
  for (const [table, rows] of Object.entries(insertsByTable)) {
    console.log(`  ${table}: ${rows.length} rows`);
    totalRows += rows.length;
  }
  console.log(`\n📊 Total: ${totalRows} rows em ${Object.keys(insertsByTable).length} tabelas`);

  // Gera arquivos de batch ordenados por dependência
  let batchNum = 0;
  let currentBatch = [];
  let currentBatchRows = 0;

  const writeBatch = () => {
    if (currentBatch.length === 0) return;
    batchNum++;
    const filename = path.join(OUTPUT_DIR, `batch_${String(batchNum).padStart(4, '0')}.sql`);
    fs.writeFileSync(filename, currentBatch.join('\n') + '\n');
    console.log(`  ✅ ${filename} (${currentBatchRows} rows)`);
    currentBatch = [];
    currentBatchRows = 0;
  };

  // Processa tabelas na ordem de dependência
  for (const table of TABLE_ORDER) {
    const rows = insertsByTable[table];
    if (!rows || rows.length === 0) continue;

    console.log(`\n📦 Processando ${table} (${rows.length} rows)...`);

    for (const row of rows) {
      currentBatch.push(row);
      currentBatchRows++;

      if (currentBatchRows >= BATCH_SIZE) {
        writeBatch();
      }
    }
  }

  // Tabelas não listadas (ordem alfabética)
  const remainingTables = Object.keys(insertsByTable).filter(t => !TABLE_ORDER.includes(t)).sort();
  for (const table of remainingTables) {
    const rows = insertsByTable[table];
    console.log(`\n📦 Processando ${table} (${rows.length} rows)...`);
    for (const row of rows) {
      currentBatch.push(row);
      currentBatchRows++;
      if (currentBatchRows >= BATCH_SIZE) writeBatch();
    }
  }

  // Statements não-INSERT (sequences, etc.)
  if (otherStatements.length > 0) {
    console.log(`\n📝 Statements diversos: ${otherStatements.length}`);
    for (const stmt of otherStatements) {
      currentBatch.push(stmt);
      currentBatchRows++;
      if (currentBatchRows >= BATCH_SIZE) writeBatch();
    }
  }

  // Último batch
  writeBatch();

  console.log(`\n✅ Migração concluída! ${batchNum} arquivos em ${OUTPUT_DIR}`);
  console.log(`
📋 Próximos passos:
  1. Crie o banco D1: cf d1 create pdv-master
  2. Aplique schema: cf d1 query <DB_ID> --file=./schema_d1.sql
  3. Importe dados:
     for f in ${OUTPUT_DIR}/*.sql; do
       cf d1 query <DB_ID> --file="\$f"
     done
  4. Valide: cf d1 query <DB_ID> --sql="SELECT COUNT(*) FROM products;"
  `);
}

main().catch(err => {
  console.error('❌ Erro:', err);
  process.exit(1);
});