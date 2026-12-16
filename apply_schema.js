const fs = require('fs');
const { execSync } = require('child_process');

const dbId = 'bcfc97c6-06f1-4281-9f29-e2add11b16bb';
const sql = fs.readFileSync('C:\\Users\\Usuario\\Pictures\\PDV\\PDV-MASTER\\backend\\database\\schema_d1.sql', 'utf8');
const statements = sql.split(/;\s*\n/).filter(s => s.trim() && !s.trim().startsWith('--'));

// Filter out statements that D1 doesn't support
const skipPatterns = [
  /^PRAGMA/i,
  /^CREATE VIRTUAL TABLE/i,  // FTS5 might need special handling
];

const filtered = statements.filter(stmt => {
  const trimmed = stmt.trim();
  return !skipPatterns.some(p => p.test(trimmed));
});

console.log(`Total statements: ${statements.length}`);
console.log(`After filtering: ${filtered.length}`);

for (let i = 0; i < filtered.length; i++) {
  const stmt = filtered[i].trim();
  if (!stmt) continue;
  
  try {
    console.log(`Executing ${i + 1}/${filtered.length}: ${stmt.substring(0, 80)}...`);
    execSync(`cf d1 query ${dbId} --sql "${stmt.replace(/"/g, '\\"')}"`, { 
      stdio: 'pipe',
      timeout: 30000 
    });
    console.log('  ✓');
  } catch (err) {
    console.error(`\n❌ Failed at statement ${i + 1}:`);
    console.error('Statement:', stmt);
    console.error('Error:', err.message);
    // Try to get stderr
    if (err.stdout) console.error('stdout:', err.stdout.toString());
    if (err.stderr) console.error('stderr:', err.stderr.toString());
    process.exit(1);
  }
}

console.log('\n✅ Schema applied successfully!');