const fs = require('fs');
const { execSync } = require('child_process');

const dbId = 'bcfc97c6-06f1-4281-9f29-e2add11b16bb';
const sql = fs.readFileSync('C:\\Users\\Usuario\\Pictures\\PDV\\PDV-MASTER\\backend\\database\\schema_d1.sql', 'utf8');

/**
 * Parse SQL preserving multi-line statements
 * Splits by semicolon only when it ends a statement (not in strings/comments)
 */
function parseSQLStatements(sql) {
  const statements = [];
  let current = '';
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inBlockComment = false;
  let inLineComment = false;
  
  for (let i = 0; i < sql.length; i++) {
    const char = sql[i];
    const next = sql[i + 1];
    
    // Handle block comments /* */
    if (!inSingleQuote && !inDoubleQuote && !inLineComment) {
      if (char === '/' && next === '*') {
        inBlockComment = true;
        current += '/*';
        i++;
        continue;
      }
      if (inBlockComment && char === '*' && next === '/') {
        inBlockComment = false;
        current += '*/';
        i++;
        continue;
      }
    }
    
    // Handle line comments --
    if (!inSingleQuote && !inDoubleQuote && !inBlockComment) {
      if (char === '-' && next === '-') {
        inLineComment = true;
        current += '--';
        i++;
        continue;
      }
      if (inLineComment && char === '\n') {
        inLineComment = false;
      }
    }
    
    // Handle quotes
    if (!inBlockComment && !inLineComment) {
      if (char === "'" && !inDoubleQuote) {
        inSingleQuote = !inSingleQuote;
      } else if (char === '"' && !inSingleQuote) {
        inDoubleQuote = !inDoubleQuote;
      }
    }
    
    current += char;
    
    // Split on semicolon when not in quotes/comments
    if (char === ';' && !inSingleQuote && !inDoubleQuote && !inBlockComment && !inLineComment) {
      const stmt = current.trim();
      if (stmt && !stmt.startsWith('--')) {
        statements.push(stmt);
      }
      current = '';
    }
  }
  
  // Add any remaining
  const stmt = current.trim();
  if (stmt && !stmt.startsWith('--')) {
    statements.push(stmt);
  }
  
  return statements;
}

const statements = parseSQLStatements(sql);
console.log(`Total statements parsed: ${statements.length}`);

// Categorize
const tables = [];
const inserts = [];
const indexes = [];
const triggers = [];
const views = [];
const other = [];

for (const stmt of statements) {
  const upper = stmt.toUpperCase().trim();
  if (upper.startsWith('CREATE TABLE')) tables.push(stmt);
  else if (upper.startsWith('INSERT')) inserts.push(stmt);
  else if (upper.startsWith('CREATE INDEX') || upper.startsWith('CREATE UNIQUE INDEX')) indexes.push(stmt);
  else if (upper.startsWith('CREATE TRIGGER')) triggers.push(stmt);
  else if (upper.startsWith('CREATE VIEW')) views.push(stmt);
  else if (upper.startsWith('CREATE VIRTUAL TABLE')) indexes.push(stmt); // FTS5
  else if (stmt.trim()) other.push(stmt);
}

console.log(`Tables: ${tables.length}`);
console.log(`Inserts: ${inserts.length}`);
console.log(`Indexes/FTS: ${indexes.length}`);
console.log(`Triggers: ${triggers.length}`);
console.log(`Views: ${views.length}`);
console.log(`Other: ${other.length}`);

// Create batch JSON for cf d1 query --batch
const allBatches = [
  ...tables,
  ...inserts,
  ...indexes,
  ...triggers,
  ...views,
  ...other
];

// Write batch JSON file
const batchJson = allBatches.map(sql => ({ sql: sql + ';' }));
fs.writeFileSync('batch.json', JSON.stringify(batchJson, null, 2));
console.log(`\nBatch JSON written with ${batchJson.length} statements`);

// Execute in chunks of 20 (D1 limit: 1000 queries per worker, but let's be safe)
const CHUNK_SIZE = 20;
let executed = 0;
let failed = 0;

for (let i = 0; i < batchJson.length; i += CHUNK_SIZE) {
  const chunk = batchJson.slice(i, i + CHUNK_SIZE);
  const chunkFile = `batch_chunk_${i}.json`;
  fs.writeFileSync(chunkFile, JSON.stringify(chunk, null, 2));
  
  try {
    console.log(`\nExecuting chunk ${i/CHUNK_SIZE + 1} (${chunk.length} statements)...`);
    execSync(`cf d1 query bcfc97c6-06f1-4281-9f29-e2add11b16bb --batch "${JSON.stringify(chunk).replace(/"/g, '\\"')}"`, { 
      stdio: 'inherit',
      timeout: 60000 
    });
    executed += chunk.length;
  } catch (err) {
    console.error(`Chunk ${i/CHUNK_SIZE + 1} failed:`, err.message);
    failed += chunk.length;
    // Try individual statements in this chunk
    for (const item of chunk) {
      try {
        execSync(`cf d1 query bcfc97c6-06f1-4281-9f29-e2add11b16bb --sql "${item.sql.replace(/"/g, '\\"')}"`, { 
          stdio: 'pipe',
          timeout: 30000 
        });
        executed++;
      } catch (e) {
        failed++;
        console.error(`  Failed: ${item.sql.substring(0, 80)}...`);
        console.error(`  Error: ${e.message}`);
      }
    }
  }
}

console.log(`\n📈 Resumo:`);
console.log(`  ✅ Executados: ${executed}`);
console.log(`  ❌ Falharam: ${failed}`);
if (failed === 0) console.log(`\n🎉 SUCESSO!`);