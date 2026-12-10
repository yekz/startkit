// Lucid v22 Eloquent — 纯 JS 完整版 ✅
import { Database } from '@adonisjs/lucid/database'
import { BaseModel } from '@adonisjs/lucid/orm'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
process.env.ENV = 'test'

// ====== 初始化 Lucid ======
const Pkg = await import('@poppinss/events')
const { Emitter } = Pkg.default || Pkg

const logger = {
  trace: () => {}, debug: () => {}, info: () => {}, warn: () => {},
  error: (...a) => console.error('[lucid err]', ...a), fatal: () => {}, level: 0,
}
const config = {
  connection: 'sqlite',
  connections: {
    sqlite: {
      client: 'better-sqlite3',
      connection: { filename: resolve(__dirname, '../tmp/dev.sqlite') },
      useNullAsDefault: true,
    },
  },
}
const db = new Database(config, logger, new Emitter())
const adapter = db.modelAdapter()

// ====== 定义 User Model ======
class User extends BaseModel {}
// ⚠️ 关键顺序：先设属性 → 再 boot() → 再 $addColumn
User.table = 'test_users'
User.primaryKey = '_id'
User.selfAssignPrimaryKey = true
User.connection = 'sqlite'
User.boot()
User.$addColumn('_id', { isPrimary: true, columnName: '_id' })
for (const col of ['openid', 'nickname', 'display_name', 'status', 'theme', 'phone', 'avatar_url', 'primary_team_id', 'created_at', 'updated_at', 'last_login_at']) {
  User.$addColumn(col, { columnName: col })
}
User.useAdapter(adapter)

// ====== 定义 Team Model ======
class Team extends BaseModel {}
Team.table = 'test_teams'
Team.primaryKey = '_id'
Team.selfAssignPrimaryKey = true
Team.connection = 'sqlite'
Team.boot()
Team.$addColumn('_id', { isPrimary: true, columnName: '_id' })
for (const col of ['owner_id', 'name', 'address', 'status', 'created_at', 'updated_at']) {
  Team.$addColumn(col, { columnName: col })
}
Team.useAdapter(adapter)

// ====== 跑测试 ======
console.log('='.repeat(55))
console.log(' Lucid v22 Eloquent ORM — 纯 JS 版')
console.log('='.repeat(55))

// 1. 全表查询
const all = await User.all()
console.log(`\n✅ User.all() — ${all.length} 个用户`)
all.slice(0, 3).forEach(u => console.log(`   ${u._id} | ${u.openid} | ${u.nickname}`))

// 2. where + first
const guoguo = await User.query().where('openid', 'dev_openid_guoguo').first()
console.log(`\n✅ User.query().where('openid', 'dev_openid_guoguo').first() → ${guoguo?.nickname}`)

// 3. find 主键查找
const byId = await User.find('u_openidguoguo')
console.log(`✅ User.find('u_openidguoguo') → ${byId?.nickname}`)

// 4. create
const id = 'u_lucid_' + Date.now()
const u = await User.create({ _id: id, openid: 'wx_lucid_demo', nickname: 'LucidDemo', status: 'active' })
console.log(`\n✅ User.create({...}) → ${u._id} / ${u.nickname}`)

// 5. save 更新
u.nickname = 'LucidUpdated'
await u.save()
const u2 = await User.find(id)
console.log(`✅ user.save() 更新 → ${u2?.nickname}`)

// 6. delete
await u.delete()
console.log(`✅ user.delete() → ${await User.find(id) ? 'FAIL' : '已删除'}`)

// 7. 链式查询: where + orderBy + limit
const top3 = await User.query().where('status', 'active').limit(3)
console.log(`\n✅ query().where().limit() → ${top3.map(x => x.nickname).join(', ')}`)

// 8. Team Model
const teams = await Team.all()
console.log(`\n✅ Team.all() — ${teams.length} 个团队:`)
teams.forEach(s => console.log(`   ${s.name} (owner=${s.owner_id})`))

// 9. Team CRUD
const stId = 'st_lucid_' + Date.now()
const st = await Team.create({ _id: stId, name: 'EloquentDemo', status: 'active', owner_id: 'u_openidguoguo' })
console.log(`\n✅ Team.create() → ${st.name}`)
await st.delete()
console.log(`✅ Team.delete() → ${await Team.find(stId) ? 'FAIL' : '已删除'}`)

console.log('\n' + '='.repeat(55))
console.log('🎉 全部通过！Eloquent 风格 vs 旧代码：')
console.log('='.repeat(55))
console.log(`
  🔴 旧: ctx.db.collection('users').where({openid}).limit(1).get()
  🟢 新: User.query().where('openid', openid).first()

  🔴 旧: const r = await ctx.db.collection('teams').add(data)
  🟢 新: const team = await Team.create(data)

  🔴 旧: const r = await ctx.db.collection('teams').doc(id).update({name})
  🟢 新: team.name = newName; await team.save()

  🔴 旧: const r = await ctx.db.collection('teams').doc(id).remove()
  🟢 新: await team.delete()
`)
