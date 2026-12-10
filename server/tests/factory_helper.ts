// tests/factory_helper.ts — 让 Japa spec 进程也能使用 Lucid Factory
//
// 问题背景：Japa spec 进程里只有 bootstrap.ts spawn 的 server 子进程 boot 了
// Ignitor（注册 Lucid database_provider），spec 主进程直接 import Factory 会
// 抛 E_UNMANAGED_DB_CONNECTION。本 helper 在 spec 进程内补 boot 一次，让
// Factory.create() 正常落库（同 DB_FILE，server 子进程能读到）。
//
// 关键发现：ace.handle() 执行完命令后会 terminate app，但 testRunner().run()
// 只 boot app 不 terminate（node 进程存活期间一直可用）。
import 'reflect-metadata'
import { Ignitor } from '@adonisjs/core'

// ── boot Ignitor（让 @adonisjs/lucid/database_provider 注册 connection）──
const appRoot = new URL('../', import.meta.url)
const ignitor = new Ignitor(appRoot)

await ignitor.testRunner().run(async () => {
})

// ── 动态 import 全部 Factory（必须在 boot 之后）──
const [
  { AdminLoginQrsFactory },
  { AdminSessionsFactory },
  { AiConversationsFactory },
  { AiMessagesFactory },
  { ApprovalFlowsFactory },
  { ApprovalTasksFactory },
  { AuditLogsFactory },
  { BackupLogsFactory },
  { CommentsFactory },
  { ErrorLogFactory },
  { FormMountsFactory },
  { FormSchemaVersionsFactory },
  { FormSchemasFactory },
  { GlobalConfigFactory },
  { ImpersonationSessionsFactory },
  { SerialCountersFactory },
  { TeamFactory },
  { MemberFactory },
  { TaskInstancesFactory },
  { TaskListsFactory },
  { TaskTemplatesFactory },
  { UserFactory },
  { UserPrefsFactory },
  { NotificationsFactory },
] = await Promise.all([
  import('../database/factories/admin_login_qrs_factory.js'),
  import('../database/factories/admin_sessions_factory.js'),
  import('../database/factories/ai_conversations_factory.js'),
  import('../database/factories/ai_messages_factory.js'),
  import('../database/factories/approval_flows_factory.js'),
  import('../database/factories/approval_tasks_factory.js'),
  import('../database/factories/audit_logs_factory.js'),
  import('../database/factories/backup_logs_factory.js'),
  import('../database/factories/comments_factory.js'),
  import('../database/factories/error_log_factory.js'),
  import('../database/factories/form_mounts_factory.js'),
  import('../database/factories/form_schema_versions_factory.js'),
  import('../database/factories/form_schemas_factory.js'),
  import('../database/factories/global_config_factory.js'),
  import('../database/factories/impersonation_sessions_factory.js'),
  import('../database/factories/serial_counters_factory.js'),
  import('../database/factories/team_factory.js'),
  import('../database/factories/member_factory.js'),
  import('../database/factories/task_instances_factory.js'),
  import('../database/factories/task_lists_factory.js'),
  import('../database/factories/task_templates_factory.js'),
  import('../database/factories/user_factory.js'),
  import('../database/factories/user_prefs_factory.js'),
  import('../database/factories/notifications_factory.js'),
])

export {
  AdminLoginQrsFactory,
  AdminSessionsFactory,
  AiConversationsFactory,
  AiMessagesFactory,
  ApprovalFlowsFactory,
  ApprovalTasksFactory,
  AuditLogsFactory,
  BackupLogsFactory,
  CommentsFactory,
  ErrorLogFactory,
  FormMountsFactory,
  FormSchemaVersionsFactory,
  FormSchemasFactory,
  GlobalConfigFactory,
  ImpersonationSessionsFactory,
  SerialCountersFactory,
  TeamFactory,
  MemberFactory,
  TaskInstancesFactory,
  TaskListsFactory,
  TaskTemplatesFactory,
  UserFactory,
  UserPrefsFactory,
  NotificationsFactory,
}

// ── 占位用户 helper（FK 补建后测试造数须引用真实 users 行）──────────────
// 背景：测试库克隆后补建了生产全部外键（template_schema.syncForeignKeys），
// spec 里硬编码的用户 ID 若无对应 users 行，写 teams/team_members/tasks 等表会被 FK 硬拒。本 helper 以指定 ID 幂等落占位 users 行，
// 让既有「固定 ID 引用」的造数模式继续可用（下游引用不需改动）。
export async function ensureStubUsers(ids: number[]): Promise<void> {
  const db = (await import('@adonisjs/lucid/services/db')).default
  const ts = new Date().toISOString()
  for (const id of ids) {
    await db.rawQuery(
      `INSERT INTO users (id, openid, nickname, display_name, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'active', ?, ?)
       ON DUPLICATE KEY UPDATE id = id`,
      [id, `stub_${id}`, `占位${id}`, `占位${id}`, ts, ts],
    )
  }
}
