const fs = require('fs');
const { execSync } = require('child_process');

const dbId = 'bcfc97c6-06f1-4281-9f29-e2add11b16bb';
const sql = fs.readFileSync('C:\\Users\\Usuario\\Pictures\\PDV\\PDV-MASTER\\backend\\database\\schema_d1.sql', 'utf8');

// Split by semicolon, clean up
const rawStatements = sql.split(';')
  .map(s => s.trim())
  .filter(s => s && !s.startsWith('--') && !s.startsWith('/*'));

// Categorize statements
const tables = [];
const inserts = [];
const indexes = [];
const triggers = [];
const views = [];
const other = [];

for (const stmt of rawStatements) {
  const upper = stmt.toUpperCase();
  if (upper.startsWith('CREATE TABLE')) tables.push(stmt);
  else if (upper.startsWith('INSERT')) inserts.push(stmt);
  else if (upper.startsWith('CREATE INDEX')) indexes.push(stmt);
  else if (upper.startsWith('CREATE TRIGGER')) triggers.push(stmt);
  else if (upper.startsWith('CREATE VIEW')) views.push(stmt);
  else if (upper.startsWith('CREATE VIRTUAL TABLE')) indexes.push(stmt); // FTS5 virtual table
  else if (stmt.trim()) other.push(stmt);
}

console.log(`📊 Tables: ${tables.length}`);
console.log(`📊 Inserts: ${inserts.length}`);
console.log(`📊 Indexes/FTS: ${indexes.length}`);
console.log(`📊 Triggers: ${triggers.length}`);
console.log(`📊 Views: ${views.length}`);
console.log(`📊 Other: ${other.length}`);

const allBatches = [
  { name: 'CREATE TABLE', statements: tables },
  { name: 'INSERT (seeds)', statements: inserts },
  { name: 'CREATE INDEX/FTS', statements: indexes },
  { name: 'CREATE TRIGGER', statements: triggers },
  { name: 'CREATE VIEW', statements: views },
  { name: 'OTHER', statements: other }
];

let totalExecuted = 0;
let totalFailed = 0;

for (const batch of allBatches) {
  if (batch.statements.length === 0) continue;
  
  console.log(`\n🔄 ${batch.name} (${batch.statements.length} statements)...`);
  
  for (let i = 0; i < batch.statements.length; i++) {
    const stmt = batch.statements[i].trim();
    if (!stmt) continue;
    
    try {
      execSync(`cf d1 query bcfc97c6-06f1-4281-9f29-e2add11b16bb --sql "${stmt.replace(/"/g, '\\"')}"`, { 
        stdio: 'pipe',
        timeout: 30000 
      });
      totalExecuted++;
      if ((i + 1) % 10 === 0) console.log(`  ${i + 1}/${batch.statements.length} ✓`);
    } catch (err) {
      totalFailed++;
      console.error(`\n❌ ${batch.name} statement ${i + 1} failed:`);
      console.error('Statement:', stmt.substring(0, 200));
      console.error('Error:', err.message);
      if (err.stdout) console.error('stdout:', err.stdout.toString());
      if (err.stderr) console.error('stderr:', err.stderr.toString());
    }
  }
  console.log(`  ${batch.name} completed`);
}

console.log(`\n📈 Resumo:`);
console.log(`  ✅ Executados: ${totalExecuted}`);
console.log(`  ❌ Falharam: ${totalFailed}`);
console.log(`\n${totalFailed === 0 ? '🎉 SUCESSO!' : '⚠️  Alguns falharam - verifique acima'}`);