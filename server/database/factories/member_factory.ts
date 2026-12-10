// database/factories/member_factory.ts — 租户成员 factory（members 单表）
// 契约：canon.d/ RBAC 与 docs/data/ 集合文档
//
// 前身是 `team_member_factory.ts`（`team_members` 表，带 `user_id` + 字符串 `role` + `invite_code`）。
// `f35eb2917`（SaaS 阶段 2 身份腿）把成员身份收成 `members` 单表后该表与模型一并删除，
// 本文件是它的**新模型对应物**：身份键从 `user_id` 变成 `(openid, team_id)`，角色从字符串
// 变成 `role_id`（指向 roles.id，权限模板单源，换算走 `BUILTIN_ROLE_IDS`）。
//
// 三个与旧形态的硬差异（消费方别照旧写法 migrate）：
//   ① 没有 `user_id`：成员行靠 `openid` 认人，传 users.id 进来会写错列；
//   ② 没有 `invite_code`：未绑微信的占位身份走 `bind_code` / `bind_expire_at`，状态是 `pending`；
//   ③ `role` 字符串没了：一律 `role_id`，现成档位用下方 state（owner / manager / staff）。
import Members from '../../app/models/Members.js'
import factory from '@adonisjs/lucid/factories'
import { BUILTIN_ROLE_IDS } from '../../app/auth/builtin-role-ids.js'

export const MemberFactory = factory.define(Members, () => {
  const now = new Date().toISOString()
  return {
    // —— NOT NULL（factory 必须填）——
    // 唯一的 NOT NULL 列是 perf_review_enabled（见 100_init_mysql_schema 建表）；其余均可空，
    // 故本 factory 只给「一条语义完整的 active 成员行」该有的取值，其余留 null。
    perf_review_enabled: true,
    // —— 作用域（缺省占位，测试一律 merge 覆盖）——
    // team_id = 0 不指向真实租户，且 (openid, team_id) 唯一键在 openid 为 null 时不冲突
    // （MySQL 唯一索引视 NULL 互不相等），故裸 create() 也不会撞键。
    team_id: 0,
    openid: null,
    role_id: null,
    status: 'active',
    // —— nullable ——
    nickname: null,
    display_name: null,
    avatar_url: null,
    phone: null,
    theme: null,
    feishu_open_id: null,
    bind_code: null,
    bind_expire_at: null,
    invited_by: null,
    invited_at: null,
    joined_at: now,
    left_at: null,
    removed_at: null,
    last_login_at: null,
  }
})
  // —— CUSTOM 业务状态（gen 不覆盖）——
  .state('owner', (row) => { row.role_id = BUILTIN_ROLE_IDS.role_builtin_owner })
  .state('manager', (row) => { row.role_id = BUILTIN_ROLE_IDS.role_builtin_manager })
  .state('staff', (row) => { row.role_id = BUILTIN_ROLE_IDS.role_builtin_staff })
  // 平台档成员行（scope=platform 的角色）：只用于「同一 openid 既是平台又属租户」这类判定
  .state('platformAdmin', (row) => { row.role_id = BUILTIN_ROLE_IDS.role_builtin_platform_admin })
  // 未绑微信的占位身份：新模型的状态值是 pending（旧 team_members 的 invited 已并档）
  .state('pending', (row) => { row.status = 'pending' })
  .state('removed', (row) => { row.status = 'removed'; row.removed_at = new Date().toISOString() })
  .state('left', (row) => { row.status = 'left'; row.left_at = new Date().toISOString() })
  .build()
