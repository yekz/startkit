import mysql from 'mysql2/promise'
const c = await mysql.createConnection({ host: '127.0.0.1', port: 3306, user: 'root', database: 'app' })

// 逐表打印关键数据
const tables = [
  ['SELECT * FROM `regions`', 'regions'],
  ['SELECT id,name,owner_id,region_id FROM `teams` ORDER BY id', 'teams'],
  ['SELECT id,nickname,display_name,openid,primary_team_id FROM `users` ORDER BY id', 'users'],
  ['SELECT id,name,permissions FROM `roles` ORDER BY id', 'roles'],
  ['SELECT id,name,start_time,end_time,kind,day_type FROM `shift_templates` ORDER BY id', 'shift_templates'],
  ['SELECT team_id,user_id,role,status FROM `team_members` ORDER BY team_id,role', 'team_members'],
  ['SELECT * FROM `user_region_roles`', 'user_region_roles'],
  ['SELECT * FROM `user_role_teams`', 'user_role_teams'],
]
for (const [q, label] of tables) {
  const [rows] = await c.query(q)
  console.log(`\n=== ${label} (${rows.length}) ===`)
  rows.forEach((r) => console.log(JSON.stringify(r)))
}

await c.end()
