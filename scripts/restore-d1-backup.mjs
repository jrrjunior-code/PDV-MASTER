#!/usr/bin/env node
/**
 * Gera o SQL de restauração a partir de um backup semanal do D1
 * (formato pdv-d1-backup-v1, produzido pelo cron weeklyBackup no Worker).
 *
 * Uso:
 *   node scripts/restore-d1-backup.mjs <backup.json> [saida.sql]
 *   cf d1 execute pdv-master-prod --remote --file=<saida.sql>
 *
 * O SQL gerado limpa as tabelas (DELETE) e reinsere todas as linhas.
 * Rode primeiro num banco descartável para validar antes de producao.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const [input, output = 'restore.sql'] = process.argv.slice(2);
if (!input) {
  console.error('Uso: node scripts/restore-d1-backup.mjs <backup.json> [saida.sql]');
  process.exit(1);
}

const backup = JSON.parse(readFileSync(input, 'utf8'));
if (backup.format !== 'pdv-d1-backup-v1' || typeof backup.tables !== 'object') {
  console.error('Formato invalido: esperado pdv-d1-backup-v1 com campo tables.');
  process.exit(1);
}

const sqlValue = (v) => {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'bigint') return v.toString();
  return `'${String(v).replaceAll("'", "''")}'`;
};

const lines = [`-- Restauracao PDV Master | exportado em ${backup.exportedAt} | fonte ${backup.source}`, 'PRAGMA foreign_keys=OFF;'];
// Tabelas sem chave estrangeira dependente primeiro nao importa com FK desligado.
for (const [table, rows] of Object.entries(backup.tables)) {
  lines.push(`DELETE FROM "${table}";`);
  for (const row of rows) {
    const cols = Object.keys(row);
    if (cols.length === 0) continue;
    const values = cols.map((c) => sqlValue(row[c])).join(', ');
    lines.push(`INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${values});`);
  }
}
lines.push('PRAGMA foreign_keys=ON;');

writeFileSync(output, lines.join('\n') + '\n');
const total = Object.values(backup.tables).reduce((acc, rows) => acc + rows.length, 0);
console.log(`OK: ${output} (${Object.keys(backup.tables).length} tabelas, ${total} linhas)`);
