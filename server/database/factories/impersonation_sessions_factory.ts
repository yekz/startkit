// database/factories/impersonation_sessions_factory.ts — 模拟登录会话 factory
// 文档：docs/方案/-测试数据全量重构方案.md
// NOT NULL：team_id、revoked
// R-AUTH-4：仅 owner 可发起（impersonator_id 指向 owner）；7 天 TTL
import ImpersonationSessions from '../../app/models/ImpersonationSessions.js'
import factory from '@adonisjs/lucid/factories'
import { fakerZH_CN as faker } from '@faker-js/faker'

export const ImpersonationSessionsFactory = factory.define(ImpersonationSessions, () => {
  const now = new Date()
  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000) // 7 天 TTL
  return {
    // —— NOT NULL / 外键（占位；由 seeder merge 注入）——
    team_id: 0,              // 占位；由 seeder merge 注入
    revoked: false,
    impersonator_id: null,       // 占位；由 seeder merge 注入（必须是 owner）
    user_id: null,               // 占位；由 seeder merge 注入（被模拟的成员）
    // —— 业务列 ——
    token: faker.string.alphanumeric(32),   // 唯一索引，必须随机
    created_at: now.toISOString(),
    expires_at: expiresAt.toISOString(),
  }
})
  // —— CUSTOM 业务状态（gen 不覆盖）——
  .state('revoked', (row) => { row.revoked = true })
  .state('expired', (row) => {
    const d = new Date(); d.setDate(d.getDate() - 1)
    row.expires_at = d.toISOString()
  })
  .build()
