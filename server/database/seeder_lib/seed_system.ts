// database/seeders/lib/seed_system.ts
// 系统 / 运维 / AI 域造数（多为低频轻量实体）
//
// 【权限约束】（权限点单源＝canon.d/data.rbac.yaml，本段只述归属，不抄字面量清单）
//   admin.login    仅 role_builtin_owner → admin_sessions / admin_login_qrs
//   backup.manage  仅 role_builtin_owner → backup_logs
//   R-AUTH-4       仅 role_builtin_owner 可发起 impersonation_sessions
import { fakerZH_CN as faker } from '@faker-js/faker'
import { CommentsFactory } from '../factories/comments_factory.js'
import { AuditLogsFactory } from '../factories/audit_logs_factory.js'
import { ErrorLogFactory } from '../factories/error_log_factory.js'
import { AdminLoginQrsFactory } from '../factories/admin_login_qrs_factory.js'
import { AdminSessionsFactory } from '../factories/admin_sessions_factory.js'
import { ImpersonationSessionsFactory } from '../factories/impersonation_sessions_factory.js'
import { UserPrefsFactory } from '../factories/user_prefs_factory.js'
import { SerialCountersFactory } from '../factories/serial_counters_factory.js'
import { GlobalConfigFactory } from '../factories/global_config_factory.js'
import { AiConversationsFactory } from '../factories/ai_conversations_factory.js'
import { AiMessagesFactory } from '../factories/ai_messages_factory.js'
import { BackupLogsFactory } from '../factories/backup_logs_factory.js'
import { addDays, dt, pick, randInt, ymd } from './baseline.js'
import type { SeedCtx } from './context.js'

export async function seedSystem(ctx: SeedCtx) {
  const { base, rnd } = ctx
  const ownerId = base.ownersByTeam.get(base.teamIds[0] ?? 0)?.[0] ?? base.userIds[0]
  const owners = [...new Set(base.teamIds.flatMap((s) => base.ownersByTeam.get(s) ?? []))]

  let commentCount = 0
  const morphTargets: { module: string; rows: { id: number; teamId: number; userId: number }[] }[] = [
    { module: 'task', rows: ctx.taskInstances.map((t) => {
      // target='store' 的店铺级实例 assignee_ids=[]，兜底到该店第一个成员
      const owner = base.applicantsByTeam.get(t.teamId)?.[0]?.userId
        ?? base.memberIdsByTeam.get(t.teamId)?.[0] ?? 1
      return { id: t.id, teamId: t.teamId, userId: t.assigneeIds[0] ?? owner }
    }) },
  ]
  for (let i = 0; i < 40; i++) {
    const target = morphTargets[i % morphTargets.length]
    if (!target || !target.rows.length) continue
    const row = pick(target.rows, rnd)
    // ownersByTeam 可能为空数组（该店无 owner）；pick([]) 会返回 undefined → user_id NOT NULL 违规
    const teamOwners = base.ownersByTeam.get(row.teamId) ?? []
    const commenter = i % 3 === 0 ? pick(teamOwners.length ? teamOwners : base.userIds, rnd) : row.userId
    await CommentsFactory.merge({
      team_id: row.teamId,
      module_type: target.module,
      module_id: row.id,
      user_id: commenter,
      content: pick(['已收到，尽快处理', '麻烦补充说明', '照片已重新上传', '同意', '请核对数量', '已安排'], rnd),
      created_at: dt(addDays(ctx.today, -randInt(0, 25, rnd))),
    }).create()
    commentCount++
  }
  ctx.log(`  ✓ comments: ${commentCount}`)

  // ── audit_logs ──
  const auditTargets: { type: string; rows: { id: number; teamId: number }[] }[] = [
    { type: 'task_instance', rows: ctx.taskInstances.map((t) => ({ id: t.id, teamId: t.teamId })) },
  ]
  let auditCount = 0
  for (let i = 0; i < 80; i++) {
    const t = auditTargets[i % auditTargets.length]
    if (!t || !t.rows.length) continue
    const row = pick(t.rows, rnd)
    const action = pick(['create', 'update', 'approve', 'reject', 'delete'], rnd)
    await AuditLogsFactory.merge({
      team_id: row.teamId,
      user_id: pick(base.userIds, rnd),
      action: `${t.type}.${action}`,
      target_type: t.type,
      target_id: row.id,
      before: JSON.stringify({ quantity: randInt(1, 50, rnd) }),
      after: JSON.stringify({ quantity: randInt(1, 50, rnd) }),
      created_at: dt(addDays(ctx.today, -randInt(0, 30, rnd))),
    }).create()
    auditCount++
  }
  ctx.log(`  ✓ audit_logs: ${auditCount}`)

  // ── error_log ──
  let errorCount = 0
  for (let i = 0; i < 10; i++) {
    const teamId = pick(base.teamIds, rnd)
    await ErrorLogFactory.apply(i % 2 === 0 ? 'client' : 'server').merge({
      team_id: teamId,
      user_id: pick(base.userIds, rnd),
      openid: null,
      action: pick(['item.list', 'schedule.matrix', 'leave.submit', 'upload.image'], rnd),
      message: pick(['网络超时', '参数校验失败', '图片上传失败', '权限不足'], rnd),
      stack: 'Error: 播种数据\n    at seed',
      source: i % 2 === 0 ? 'client' : 'server',
      client_source: 'miniprogram',
      kind: 'runtime',
      client_type: 'mp',
      page: pick(['pages/item/index', 'pages/schedule/index', 'pages/leave/index'], rnd),
      created_at: dt(addDays(ctx.today, -randInt(0, 20, rnd))),
    }).create()
    errorCount++
  }
  ctx.log(`  ✓ error_log: ${errorCount}`)

  const adminUserIds = [...new Set(owners)]
  let qrCount = 0
  const qrStatuses = ['pending', 'confirmed', 'confirmed', 'rejected', 'expired', 'confirmed', 'pending', 'expired']
  for (let i = 0; i < 8; i++) {
    const st = qrStatuses[i]
    const createdAt = addDays(ctx.today, -randInt(0, 10, rnd))
    await AdminLoginQrsFactory.apply(st as any).merge({
      code: faker.string.alphanumeric(16).toUpperCase(),
      status: st,
      user_id: st === 'pending' ? null : pick(adminUserIds, rnd),
      expires_at: dt(addDays(createdAt, st === 'expired' ? -1 : 1)),
      device_id: faker.string.alphanumeric(12),
      created_at: dt(createdAt),
      consumed_at: st === 'confirmed' ? dt(addDays(createdAt, 0)) : null,
    }).create()
    qrCount++
  }
  ctx.log(`  ✓ admin_login_qrs: ${qrCount}`)

  let sessCount = 0
  for (const uid of adminUserIds.slice(0, 3)) {
    await AdminSessionsFactory.merge({
      user_id: uid,
      created_at: dt(addDays(ctx.today, -1)),
      expires_at: dt(addDays(ctx.today, 7)), // 7 天 TTL
    }).create()
    sessCount++
  }
  ctx.log(`  ✓ admin_sessions: ${sessCount}`)

  // ── impersonation_sessions（R-AUTH-4 仅 owner 发起，7 天 TTL）──
  let impCount = 0
  for (let i = 0; i < 3; i++) {
    const teamId = pick(base.teamIds, rnd)
    const members = base.applicantsByTeam.get(teamId) ?? []
    if (!members.length) continue
    const target = pick(members, rnd)
    await ImpersonationSessionsFactory.merge({
      team_id: teamId,
      impersonator_id: ownerId,
      user_id: target.userId,
      token: faker.string.alphanumeric(32),
      created_at: dt(addDays(ctx.today, -randInt(0, 5, rnd))),
      expires_at: dt(addDays(ctx.today, 7)),
      revoked: false,
    }).create()
    impCount++
  }
  ctx.log(`  ✓ impersonation_sessions: ${impCount}`)


  // ── user_prefs（每用户 1 条）──
  let prefCount = 0
  for (const uid of base.userIds) {
    await UserPrefsFactory.merge({
      user_id: uid,
      prefs: JSON.stringify({ theme: 'signal-ink', notify: true, expiryAlertDays: 7 }),
      updated_at: dt(addDays(ctx.today, -randInt(0, 20, rnd))),
    }).create()
    prefCount++
  }
  ctx.log(`  ✓ user_prefs: ${prefCount}`)

  // ── serial_counters（每店 2 条）──
  let serialCount = 0
  for (const teamId of base.teamIds) {
    for (let i = 0; i < 2; i++) {
      await SerialCountersFactory.merge({
        team_id: teamId,
        day: ymd(addDays(ctx.today, -i)).replace(/-/g, ''),
        seq: randInt(1, 20, rnd),
        updated_at: dt(addDays(ctx.today, -i)),
      }).create()
      serialCount++
    }
  }
  ctx.log(`  ✓ serial_counters: ${serialCount}`)


  // ── global_config ──
  await GlobalConfigFactory.merge({ key: 'expiry_alert_days', value: JSON.stringify(7), updated_by: ownerId }).create()
  await GlobalConfigFactory.merge({ key: 'task_deadline_hours', value: JSON.stringify(4), updated_by: ownerId }).create()
  ctx.log('  ✓ global_config: 2')


  // ── ai_conversations / ai_messages ──
  let convCount = 0
  let msgCount = 0
  const convIds: number[] = []
  for (let i = 0; i < 10; i++) {
    const teamId = pick(base.teamIds, rnd)
    // ⚠️ applicantsByTeam 的元素是 Actor 对象 { userId, nickname, role }，直接落进 user_id
    //    会把对象写进 int unsigned 列（MySQL 转 0 → 撞 users 外键；NOT NULL 亦可能报错）。
    //    人员 id 一律取 userId 版本 applicantIdsByTeam；空数组时 pick() 返回 undefined，故回退全量。
    const applicantIds = base.applicantIdsByTeam.get(teamId) ?? []
    const c = await AiConversationsFactory.merge({
      team_id: teamId,
      user_id: pick(applicantIds.length ? applicantIds : base.userIds, rnd),
      title: pick(['库存查询', '临期提醒', '补货建议', '盘点问答'], rnd),
      created_at: dt(addDays(ctx.today, -randInt(0, 15, rnd))),
    }).create()
    convIds.push(c.id)
    convCount++
  }
  for (let i = 0; i < 40; i++) {
    const convId = convIds[i % convIds.length]
    const role = i % 2 === 0 ? 'user' : 'assistant'
    await AiMessagesFactory.apply(role as any).merge({
      conversation_id: convId,
      team_id: pick(base.teamIds, rnd),
      user_id: pick(base.userIds, rnd),
      role,
      content: role === 'user' ? pick(['还有多少咖啡豆？', '哪些快过期了？', '帮我生成补货清单'], rnd) : '根据当前库存，咖啡豆剩余 24 袋。',
      entities: JSON.stringify({}),
      created_at: dt(addDays(ctx.today, -randInt(0, 15, rnd))),
    }).create()
    msgCount++
  }
  ctx.log(`  ✓ ai_conversations: ${convCount} / ai_messages: ${msgCount}`)

  // ── backup_logs（backup.manage 仅 owner；勿用已清理的 L1 / manual）──
  let backupCount = 0
  const backupPlan: { type: string; status: string }[] = [
    { type: 'L2', status: 'success' },
    { type: 'L2', status: 'success' },
    { type: 'L2', status: 'failed' },
    { type: 'L2-files', status: 'success' },
    { type: 'L2-files', status: 'success' },
    { type: 'L3', status: 'success' },
    { type: 'L3', status: 'success' },
    { type: 'L3-pre', status: 'success' },
    { type: 'L2', status: 'missing' },
    { type: 'L2', status: 'success' },
  ]
  for (const [i, p] of backupPlan.entries()) {
    await BackupLogsFactory.apply(p.status as any).merge({
      type: p.type,
      file: `backup-${p.type}-${ymd(addDays(ctx.today, -i)).replace(/-/g, '')}.json`,
      size: randInt(1024, 8_000_000, rnd),
      doc_count: randInt(50, 3000, rnd),
      checksum: faker.string.hexadecimal({ length: 32 }).replace('0x', ''),
      status: p.status,
      file_id: p.status === 'success' ? `https://cdn.example.com/seed/${faker.string.alphanumeric(16)}` : null,
      error: p.status === 'failed' ? '上传中断' : null,
      count: randInt(50, 3000, rnd),
      total: randInt(50, 3000, rnd),
      missing: p.status === 'missing' ? randInt(1, 10, rnd) : 0,
      created_at: dt(addDays(ctx.today, -i)),
    }).create()
    backupCount++
  }
  ctx.log(`  ✓ backup_logs: ${backupCount}`)
}