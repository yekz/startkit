import { DatabaseSync } from 'node:sqlite'
import { resolve } from 'node:path'
const db = new DatabaseSync(resolve(import.meta.dirname, '../tmp/dev.sqlite'))
console.log('=== ALL TABLES ===')
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()
for (const t of tables) console.log(t.name)
console.log(`\nTotal: ${tables.length}`)
console.log('\n=== test_users columns ===')
const cols = db.prepare('PRAGMA table_info(test_users)').all()
for (const c of cols) console.log(`  ${c.name} ${c.type}`)
