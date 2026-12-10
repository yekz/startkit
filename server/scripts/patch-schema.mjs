import { DatabaseSync } from 'node:sqlite'
import { resolve } from 'node:path'
const db = new DatabaseSync(resolve(import.meta.dirname, '../tmp/dev.sqlite'))

// 补 schema 里缺失但业务代码里实际使用的列
const patches = [
  ['test_users', 'openid TEXT'],       // auth.login 写 openid，schema 漏了
  ['test_users', 'display_name TEXT DEFAULT \'\''], // auth.me 返回 display_name
  ['test_users', 'theme TEXT DEFAULT \'\''],  // setTheme 写 theme
  ['test_users', 'active INTEGER DEFAULT 1'], // 某些查询用 status='active'
]

for (const [table, colDef] of patches) {
  const colName = colDef.split(' ')[0]
  try {
    db.exec(`ALTER TABLE "${table}" ADD COLUMN ${colDef}`)
    console.log(`  ✅ ${table}.${colName}`)
  } catch (e) {
    if (String(e.message).includes('duplicate column')) {
      console.log(`  ⏭  ${table}.${colName} already exists`)
    } else {
      console.log(`  ❌ ${table}.${colName}: ${e.message}`)
    }
  }
}
console.log('\nDone.')
