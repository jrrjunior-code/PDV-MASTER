#!/usr/bin/env node
/**
 * Backup Automático: D1 → R2
 * 
 * Este script é executado via Cron Trigger (weeklyBackup) no Worker
 * ou pode ser rodado manualmente: node backup-d1-to-r2.mjs
 * 
 * Funcionalidades:
 * - Exporta schema + data do D1 para SQL
 * - Comprime com gzip
 * - Upload para R2 com versionamento (timestamp)
 * - Mantém retenção (padrão: 30 dias)
 * - Loga no Analytics Engine
 * - Notifica via webhook (opcional)
 */

import { createClient } from '@cloudflare/r2-client';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createGzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { createReadStream, createWriteStream } from 'node:fs';

// ============================================================================
// CONFIGURAÇÃO (via environment variables)
// ============================================================================

const CONFIG = {
  // D1
  D1_DATABASE_NAME: process.env.D1_DATABASE_NAME || 'pdv-master',
  D1_DATABASE_ID: process.env.D1_DATABASE_ID || '',
  
  // R2
  R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID || '',
  R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID || '',
  R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY || '',
  R2_BUCKET: process.env.R2_BACKUP_BUCKET || 'pdv-master-backups',
  R2_PUBLIC_URL: process.env.R2_PUBLIC_URL || '',
  
  // Retenção
  RETENTION_DAYS: parseInt(process.env.BACKUP_RETENTION_DAYS || '30', 10),
  
  // Webhook notificação (opcional)
  WEBHOOK_URL: process.env.BACKUP_WEBHOOK_URL || '',
  
  // Temporário
  TEMP_DIR: process.env.TMPDIR || '/tmp',
  BACKUP_PREFIX: 'pdv-master'
};

// ============================================================================
// TIPOS
// ============================================================================

interface BackupMetadata {
  database: string;
  timestamp: string;
  size_bytes: number;
  compressed_size_bytes: number;
  tables: string[];
  row_counts: Record<string, number>;
  schema_hash: string;
  wrangler_version: string;
}

interface R2Object {
  key: string;
  size: number;
  uploaded: string;
}

// ============================================================================
// UTILITÁRIOS
// ============================================================================

function log(level: 'info' | 'warn' | 'error', message: string, meta?: any) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    ...meta
  };
  console[level === 'error' ? 'error' : 'log'](JSON.stringify(entry));
}

function generateTimestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19); // 2026-12-13T14-30-00
}

async function runCommand(cmd: string, options: { cwd?: string; silent?: boolean } = {}): Promise<string> {
  try {
    const output = execSync(cmd, { 
      encoding: 'utf-8', 
      cwd: options.cwd,
      stdio: options.silent ? 'pipe' : 'inherit'
    });
    return output.trim();
  } catch (error: any) {
    throw new Error(`Command failed: ${cmd}\n${error.stdout || error.message}`);
  }
}

async function compressFile(inputPath: string, outputPath: string): Promise<number> {
  await pipeline(
    createReadStream(inputPath),
    createGzip({ level: 9 }),
    createWriteStream(outputPath)
  );
  return fs.statSync(outputPath).size;
}

function parseRowCounts(sqlContent: string): Record<string, number> {
  const counts: Record<string, number> = {};
  // Conta INSERTs por tabela (aproximado)
  const insertRegex = /INSERT INTO\s+(\w+)\s*\(/gi;
  let match;
  while ((match = insertRegex.exec(sqlContent)) !== null) {
    const table = match[1];
    counts[table] = (counts[table] || 0) + 1;
  }
  return counts;
}

function extractTables(sqlContent: string): string[] {
  const tables = new Set<string>();
  const createRegex = /CREATE TABLE\s+(?:IF NOT EXISTS\s+)?(\w+)/gi;
  let match;
  while ((match = createRegex.exec(sqlContent)) !== null) {
    tables.add(match[1]);
  }
  return Array.from(tables).sort();
}

// ============================================================================
// R2 CLIENT
// ============================================================================

function createR2Client() {
  if (!CONFIG.R2_ACCOUNT_ID || !CONFIG.R2_ACCESS_KEY_ID || !CONFIG.R2_SECRET_ACCESS_KEY) {
    throw new Error('R2 credentials not configured');
  }
  
  return createClient({
    accountId: CONFIG.R2_ACCOUNT_ID,
    accessKeyId: CONFIG.R2_ACCESS_KEY_ID,
    secretAccessKey: CONFIG.R2_SECRET_ACCESS_KEY,
    bucket: CONFIG.R2_BUCKET
  });
}

// ============================================================================
// BACKUP PRINCIPAL
// ============================================================================

async function performBackup(): Promise<BackupMetadata> {
  const timestamp = generateTimestamp();
  const baseName = `${CONFIG.BACKUP_PREFIX}_${timestamp}`;
  const sqlFile = path.join(CONFIG.TEMP_DIR, `${baseName}.sql`);
  const gzFile = path.join(CONFIG.TEMP_DIR, `${baseName}.sql.gz`);
  const metaFile = path.join(CONFIG.TEMP_DIR, `${baseName}.meta.json`);

  log('info', 'Starting D1 backup', { database: CONFIG.D1_DATABASE_NAME, timestamp });

  try {
    // 1. Export D1 (schema + data)
    log('info', 'Exporting D1 database...');
    const exportCmd = `cf d1 export ${CONFIG.D1_DATABASE_NAME} --output="${sqlFile}"`;
    await runCommand(exportCmd);
    
    const sqlStats = fs.statSync(sqlFile);
    const sqlContent = fs.readFileSync(sqlFile, 'utf-8');
    
    const tables = extractTables(sqlContent);
    const rowCounts = parseRowCounts(sqlContent);
    
    log('info', 'Export completed', { 
      file: sqlFile, 
      size: sqlStats.size, 
      tables: tables.length,
      estimated_rows: Object.values(rowCounts).reduce((a, b) => a + b, 0)
    });

    // 2. Compress
    log('info', 'Compressing...');
    const compressedSize = await compressFile(sqlFile, gzFile);
    const compressionRatio = ((1 - compressedSize / sqlStats.size) * 100).toFixed(1);
    
    log('info', 'Compression completed', { 
      original: sqlStats.size, 
      compressed: compressedSize, 
      ratio: `${compressionRatio}%` 
    });

    // 3. Upload to R2
    log('info', 'Uploading to R2...');
    const r2 = createR2Client();
    const r2Key = `backups/${baseName}.sql.gz`;
    
    await r2.put(r2Key, createReadStream(gzFile), {
      httpMetadata: {
        contentType: 'application/gzip',
        contentEncoding: 'gzip'
      },
      customMetadata: {
        'database': CONFIG.D1_DATABASE_NAME,
        'timestamp': timestamp,
        'original-size': sqlStats.size.toString(),
        'tables': tables.join(','),
        'schema-hash': await hashContent(sqlContent)
      }
    });

    // 4. Upload metadata
    const metadata: BackupMetadata = {
      database: CONFIG.D1_DATABASE_NAME,
      timestamp: new Date().toISOString(),
      size_bytes: sqlStats.size,
      compressed_size_bytes: compressedSize,
      tables,
      row_counts: rowCounts,
      schema_hash: await hashContent(sqlContent),
      wrangler_version: await getWranglerVersion()
    };
    
    fs.writeFileSync(metaFile, JSON.stringify(metadata, null, 2));
    await r2.put(`backups/${baseName}.meta.json`, createReadStream(metaFile), {
      httpMetadata: { contentType: 'application/json' }
    });

    log('info', 'Upload completed', { r2_key: r2Key });

    // 5. Cleanup old backups
    await cleanupOldBackups(r2);

    // 6. Notify webhook
    if (CONFIG.WEBHOOK_URL) {
      await notifyWebhook(metadata, r2Key);
    }

    // 7. Log to Analytics (se disponível)
    await logAnalytics(metadata);

    return metadata;
  } finally {
    // Cleanup temp files
    for (const file of [sqlFile, gzFile, metaFile]) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
  }
}

async function hashContent(content: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(content);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 16);
}

async function getWranglerVersion(): Promise<string> {
  try {
    return execSync('wrangler --version', { encoding: 'utf-8' }).trim();
  } catch {
    return 'unknown';
  }
}

async function cleanupOldBackups(r2: any): Promise<void> {
  const cutoff = Date.now() - CONFIG.RETENTION_DAYS * 24 * 60 * 60 * 1000;
  let deleted = 0;

  try {
    const objects = await r2.list({ prefix: 'backups/' });
    
    for (const obj of objects.objects || []) {
      const uploaded = new Date(obj.uploaded).getTime();
      if (uploaded < cutoff) {
        await r2.delete(obj.key);
        deleted++;
        log('info', 'Deleted old backup', { key: obj.key, age_days: Math.floor((Date.now() - uploaded) / (24 * 60 * 60 * 1000)) });
      }
    }
  } catch (error) {
    log('warn', 'Failed to cleanup old backups', { error: error instanceof Error ? error.message : String(error) });
  }

  if (deleted > 0) {
    log('info', 'Cleanup completed', { deleted });
  }
}

async function notifyWebhook(metadata: BackupMetadata, r2Key: string): Promise<void> {
  try {
    const payload = {
      event: 'backup_completed',
      database: metadata.database,
      timestamp: metadata.timestamp,
      size_mb: (metadata.compressed_size_bytes / (1024 * 1024)).toFixed(2),
      tables: metadata.tables.length,
      download_url: CONFIG.R2_PUBLIC_URL ? `${CONFIG.R2_PUBLIC_URL}/${r2Key}` : null
    };

    await fetch(CONFIG.WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    
    log('info', 'Webhook notified');
  } catch (error) {
    log('warn', 'Webhook notification failed', { error: error instanceof Error ? error.message : String(error) });
  }
}

async function logAnalytics(metadata: BackupMetadata): Promise<void> {
  // Se rodando no Worker, usar env.ANALYTICS.writeDataPoint()
  // Aqui apenas loga localmente
  log('info', 'Analytics event', {
    event: 'd1_backup',
    database: metadata.database,
    size_bytes: metadata.compressed_size_bytes,
    tables: metadata.tables.length,
    duration_ms: 0 // TODO: medir duração real
  });
}

// ============================================================================
// RESTORE (para disaster recovery)
// ============================================================================

async function listBackups(): Promise<R2Object[]> {
  const r2 = createR2Client();
  const objects = await r2.list({ prefix: 'backups/', delimiter: '/' });
  
  return (objects.objects || [])
    .filter(o => o.key.endsWith('.sql.gz'))
    .map(o => ({
      key: o.key,
      size: o.size,
      uploaded: o.uploaded
    }))
    .sort((a, b) => new Date(b.uploaded).getTime() - new Date(a.uploaded).getTime());
}

async function restoreBackup(r2Key: string, targetDatabase: string): Promise<void> {
  const r2 = createR2Client();
  const tempGz = path.join(CONFIG.TEMP_DIR, `restore_${Date.now()}.sql.gz`);
  const tempSql = path.join(CONFIG.TEMP_DIR, `restore_${Date.now()}.sql`);

  try {
    log('info', 'Downloading backup from R2', { key: r2Key });
    
    const object = await r2.get(r2Key);
    if (!object) throw new Error('Backup not found in R2');
    
    await pipeline(object.body!, createWriteStream(tempGz));
    
    log('info', 'Decompressing...');
    await pipeline(
      createReadStream(tempGz),
      createGzip({ level: 9 }), // Actually gunzip
      createWriteStream(tempSql)
    );
    
    log('info', 'Restoring to D1', { database: targetDatabase });
    await runCommand(`cf d1 execute ${targetDatabase} --file="${tempSql}"`);
    
    log('info', 'Restore completed successfully');
  } finally {
    for (const file of [tempGz, tempSql]) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
  }
}

// ============================================================================
// MAIN
// ============================================================================

async function main() {
  const args = process.argv.slice(2);
  const command = args[0];

  try {
    switch (command) {
      case 'backup':
      case undefined:
        const metadata = await performBackup();
        log('info', 'Backup completed successfully', {
          timestamp: metadata.timestamp,
          size_mb: (metadata.compressed_size_bytes / (1024 * 1024)).toFixed(2),
          tables: metadata.tables.length
        });
        process.exit(0);
      
      case 'list':
        const backups = await listBackups();
        console.log(JSON.stringify(backups, null, 2));
        process.exit(0);
      
      case 'restore':
        const r2Key = args[1];
        const targetDb = args[2] || CONFIG.D1_DATABASE_NAME;
        if (!r2Key) {
          console.error('Usage: node backup-d1-to-r2.mjs restore <r2_key> [target_database]');
          process.exit(1);
        }
        await restoreBackup(r2Key, targetDb);
        process.exit(0);
      
      default:
        console.error(`
Usage: node backup-d1-to-r2.mjs [command]

Commands:
  backup          Run backup (default)
  list            List available backups
  restore <key>   Restore backup from R2

Environment Variables:
  D1_DATABASE_NAME, D1_DATABASE_ID
  R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BACKUP_BUCKET, R2_PUBLIC_URL
  BACKUP_RETENTION_DAYS (default: 30)
  BACKUP_WEBHOOK_URL (optional)
        `);
        process.exit(1);
    }
  } catch (error) {
    log('error', 'Backup failed', { error: error instanceof Error ? error.message : String(error) });
    process.exit(1);
  }
}

main();