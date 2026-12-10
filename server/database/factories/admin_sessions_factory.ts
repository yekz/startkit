// database/factories/admin_sessions_factory.ts — 后台会话 factory
// 文档：docs/方案/-测试数据全量重构方案.md
// NOT NULL：user_id, source（string NOT NULL default 'normal'，100_init_mysql_schema）
//
//   AdminController.ts:104-109）。测试调用方如需构造 Authorization header，
//   请自行生成 raw token 后比对 hash，不要回填明文列。
// TTL 7 天（SESSION_TTL_DAYS = 7，AuthController.ts:23 / AdminController.ts:35）。
// 持有者身份由 seeder 保证：admin.login 权限仅 owner + 区域主管（canon.d/data.rbac.yaml）。
import AdminSessions from '../../app/models/AdminSessions.js'
import factory from '@adonisjs/lucid/factories'
import crypto from 'node:crypto'

const DAY_MS = 24 * 60 * 60 * 1000

/** 东八区裸串 YYYY-MM-DD HH:mm:ss（对齐 normalizeDateTime 落库形态） */
const east8 = (offsetMs = 0): string =>
  new Date(Date.now() + offsetMs + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')

export const AdminSessionsFactory = factory.define(AdminSessions, () => {
  // 与 AuthController 同口径：crypto.randomBytes(24).toString('hex') → 48 hex 字符
  const rawToken = crypto.randomBytes(24).toString('hex')
  return {
    // —— NOT NULL / 外键（占位；由 seeder merge 注入）——
    user_id: 0,        // 占位；由 seeder merge 注入
    // —— 业务列：仅存 sha256 摘要 ——
    token_hash: crypto.createHash('sha256').update(rawToken).digest('hex'),
source: 'normal',  // 登录来源（116_add_session_source）：normal | invite（inviteLogin 显式覆盖）| web（后台登录）
    created_at: east8(),
    expires_at: east8(7 * DAY_MS),   // 7 天 TTL
  }
})
  // —— CUSTOM 业务状态（gen 不覆盖）——
  .state('expired', (row) => {
    // 已过期会话：isExpired() 判 expires_at < now（AdminSessions.ts 手写区）
    row.expires_at = east8(-1 * DAY_MS)
  })
  .state('expiringSoon', (row) => {
    // 临界态：1 小时后过期，用于续期/拦截类用例
    row.expires_at = east8(60 * 60 * 1000)
  })
  .build()
