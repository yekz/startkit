// database/factories/audit_logs_factory.ts — 审计日志 factory
// 文档：docs/方案/-测试数据全量重构方案.md
// NOT NULL：无（全列可空）
//
// 只增不改。写入口径 app/services/audit.ts:44-60：
//   audit(ctx, action, targetType, targetId, before, after)
//   before = 变更前快照（**null 表示新建**）、after = 变更后快照（**null 表示删除**）。
// ⚠️ action / target_type 必须是代码里真实存在的值：全量 99 个 action 已从 app/**/*.ts 的
//   audit(...) 调用点提取；target_type 是**真实表名**（不是 action 的 `split('.')[0]` 前缀——
//   那样会得到 item / review / cron 等根本不存在的「表名」）。
// 另有一批 cron 动作（cron.report_cache / cron.backup / cron.backup_files）由定时任务写入。
//
// ⚠️ 外键：migration 100 建表时给 audit_logs 加了 team_id/user_id 两个 FK（:893-896），
//   但 migration 102（102_drop_audit_logs_fk.ts）已**全部移除**——审计日志是历史快照，
//   须在被引用 team/user 被删后仍保留（否则 ERR-1452 破坏 append-only 语义）。
import AuditLogs from '../../app/models/AuditLogs.js'
import factory from '@adonisjs/lucid/factories'
import { fakerZH_CN as faker } from '@faker-js/faker'

/** 东八区裸串 YYYY-MM-DD HH:mm:ss（对齐 normalizeDateTime 落库形态） */
const east8 = (offsetMs = 0): string =>
  new Date(Date.now() + offsetMs + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')

/**
 * 真实 action → 真实 target_type 配对表
 * （逐条来自 app/ 下 audit(...) 调用点，target_type 一律为物理表名）
 */
const ACTION_TARGETS: Array<{ action: string; target_type: string }> = [
  // 物品域
  { action: 'item.create', target_type: 'items' },
  { action: 'item.update', target_type: 'items' },
  { action: 'item.consume', target_type: 'items' },
  { action: 'item.inventory', target_type: 'items' },
  { action: 'item.delete', target_type: 'items' },
  { action: 'item.export', target_type: 'items' },
  { action: 'item.batchMove', target_type: 'items' },
  // 店铺域
  { action: 'team.create', target_type: 'teams' },
  { action: 'team.update', target_type: 'teams' },
  // 成员域
  { action: 'member.invite', target_type: 'members' },
  { action: 'member.join', target_type: 'members' },
  { action: 'member.role', target_type: 'members' },
  { action: 'member.remove', target_type: 'members' },
  { action: 'member.setPrimary', target_type: 'users' },
  // 〔 #15 残骸清理〕`member.impersonate` 样本已摘：该 action 随 #7＋#8 批下线
  // （`registry.ts` 现查零注册、MP 侧零调用方），保留样本会让「审计样本＝真实事件」的头注失实。
  // 任务域
  { action: 'task_instance.create', target_type: 'task_instances' },
  { action: 'task_instance.complete', target_type: 'task_instances' },
  { action: 'task_instance.verify', target_type: 'task_instances' },
  { action: 'task.comment.add', target_type: 'comments' },
  // 换班域
  { action: 'swap.request', target_type: 'shift_swaps' },
  { action: 'swap.review', target_type: 'shift_swaps' },
  { action: 'swap.reject', target_type: 'shift_swaps' },
  // 排班域
  { action: 'schedule.publish', target_type: 'schedules' },
  { action: 'schedule.shiftCreate', target_type: 'schedules' },
  { action: 'schedule.swap.comment.add', target_type: 'comments' },
  // WiFi 域（白名单是全局单例，target 也记到 wifi_whitelist）
  { action: 'wifi.add', target_type: 'wifi_whitelist' },
  { action: 'wifi.remove', target_type: 'wifi_whitelist' },
  { action: 'wifi.review', target_type: 'wifi_requests' },
  // 角色 / 用户域
  { action: 'userRole.grant', target_type: 'members' },
  { action: 'userRole.revoke', target_type: 'members' },
  { action: 'role.create', target_type: 'roles' },
  { action: 'role.update', target_type: 'roles' },
  { action: 'user.bind', target_type: 'users' },
  // 搬家箱 / 借调 / 采购 / 库存原因
  { action: 'box.pack', target_type: 'boxes' },
  { action: 'box.seal', target_type: 'boxes' },
  { action: 'lending.lend', target_type: 'lendings' },
  { action: 'lending.return', target_type: 'lendings' },
  { action: 'shopping.done', target_type: 'shopping_list' },
  { action: 'stock.reason.upsert', target_type: 'stock_reason_rules' },
  // 后台 / 登录 / 定时任务
  { action: 'admin.importData', target_type: 'teams' },
  { action: 'admin.exportAll', target_type: 'teams' },
  { action: 'auth.login', target_type: 'users' },
  { action: 'admin.login', target_type: 'admin_sessions' },
  { action: 'cron.report_cache', target_type: 'report_cache' },
  { action: 'cron.backup', target_type: 'backup_logs' },
]

/** 按 target_type 造一份语义合理的字段快照 */
const snapshot = (targetType: string): Record<string, unknown> => {
  switch (targetType) {
    case 'items':
      return {
        name: faker.helpers.arrayElement(['灯泡', '插排', '螺丝刀']),
        quantity: faker.number.int({ min: 1, max: 60 }),
        unit: faker.helpers.arrayElement(['个', '件', '盒']),
      }
    case 'teams':
      return { name: '示例团队', status: 'active' }
    case 'members':
      return { role_id: faker.helpers.arrayElement([1, 2, 3]), status: 'active' }
    case 'users':
      return { nickname: faker.person.fullName() }
    case 'impersonation_sessions':
      return { team_id: null, expires_at: east8(12 * 60 * 60 * 1000) }
    case 'task_instances':
      return { status: faker.helpers.arrayElement(['pending', 'done', 'rejected']) }
    case 'comments':
      return { content: faker.lorem.sentence().slice(0, 60) }
    case 'shift_swaps':
      return { status: faker.helpers.arrayElement(['pending', 'approved', 'rejected']) }
    case 'schedules':
      return { date: east8().slice(0, 10), shift_id: null }
    case 'wifi_requests':
      return { status: faker.helpers.arrayElement(['pending', 'approved', 'rejected']), ssid: 'SYT-Team-5G' }
    case 'wifi_whitelist':
      return { entries: [{ ssid: 'SYT-Team-5G', bssid: 'A4:5E:60:1B:2C:3D' }] }
    case 'roles':
      return { name: '店长', permissions: ['team.view', 'item.manage'] }
    case 'boxes':
      return { status: faker.helpers.arrayElement(['open', 'packed', 'sealed']) }
    case 'lendings':
      return { status: faker.helpers.arrayElement(['lent', 'returned']) }
    case 'shopping_list':
      return { done: true }
    case 'stock_reason_rules':
      return { reason: '盘点差异' }
    case 'admin_sessions':
      return { expires_at: east8(7 * 24 * 60 * 60 * 1000) }
    case 'report_cache':
      return { period: east8().slice(0, 10) }
    case 'backup_logs':
      return { type: 'L2', status: 'success' }
    default:
      return {}
  }
}

export const AuditLogsFactory = factory.define(AuditLogs, () => {
  const { action, target_type: targetType } = faker.helpers.arrayElement(ACTION_TARGETS)
  // 语义：create → before=null（新建）；delete → after=null（删除）；其余两边都有快照
  const isCreate = action.endsWith('.create') || action.endsWith('.invite') || action.endsWith('.join') || action.endsWith('.add')
  const isDelete = action.endsWith('.delete') || action.endsWith('.remove') || action.endsWith('.revoke')

  return {
    // —— 外键（nullable：按全队裁决填 null，由 seeder merge 注入真实 ID）——
    team_id: null,   // nullable；由 seeder merge 注入
    user_id: null,    // nullable；由 seeder merge 注入
    // —— 业务列 ——
    action,
    target_type: targetType,
    // target_id 无物理外键，整数即可；cron 类动作在代码里会传 '*' 这类通配值，
    // 此处统一用整数 id 方便筛选展示。
    target_id: faker.number.int({ min: 1, max: 9999 }),
    before: isCreate ? null : JSON.stringify(snapshot(targetType)),
    after: isDelete ? null : JSON.stringify(snapshot(targetType)),
    created_at: east8(-faker.number.int({ min: 0, max: 30 * 24 * 60 * 60 * 1000 })),
  }
})
  // —— CUSTOM 业务状态（gen 不覆盖）——
  .state('create', (row) => { row.before = null })
  .state('delete', (row) => { row.after = null })
  .build()
