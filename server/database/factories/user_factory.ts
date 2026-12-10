// database/factories/user_factory.ts — C 端顾客 factory
// 文档：docs/方案/-P2-17-测试数据基建方案.md
// 本表只承载 C 端身份；同事（B 端）身份在 members，按 (openid, team_id) 一行一身份，
//   主题／绑定码／飞书 open_id／业绩考核开关随身份腿一起落在 members。
import Users from '../../app/models/Users.js'
import factory from '@adonisjs/lucid/factories'
import { fakerZH_CN as faker } from '@faker-js/faker'
import { BUILTIN_ROLE_IDS } from '../../app/auth/builtin-role-ids.js'

export const UserFactory = factory.define(Users, () => {
  const now = new Date().toISOString()
  return {
    // —— NOT NULL（factory 必须填）——
    status: 'active',
    nickname: faker.person.firstName(),
    display_name: faker.person.fullName(),
    openid: `openid_${faker.string.alphanumeric(24)}`,   // 伪 openid，code2session 降级用
    created_at: now,
    updated_at: now,
    // 恒为 C 端内置档（scope=c）；后台准入读 scope，写错即越权，故取常量不写字面量
    role_id: BUILTIN_ROLE_IDS.role_builtin_end_user,
    // —— nullable ——
    avatar_url: null,
    phone: faker.helpers.maybe(() => faker.phone.number(), { probability: 0.5 }),
    last_login_at: null,
  }
})
  // —— CUSTOM 业务状态（gen 不覆盖）——
  .state('disabled', (row) => { row.status = 'disabled' })
  .build()
