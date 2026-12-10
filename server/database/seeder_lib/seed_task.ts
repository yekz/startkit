// database/seeder_lib/seed_task.ts —— 任务域 + form_submissions 全量派生
// 重构：完全按产品新架构派生——
//   Phase A  origin='template'  —— 从既有 global 业务模板
//                                  + 各店 enabled team-scope 模板派生，走 cycle_days × 请假过滤
//   Phase D  form_submissions   —— 从 Phase A 产出的已提交/已验证任务，按 form_mounts 挂载派生表单内容
//
// 设计原则：
//   - 状态字段内全由 seed 端显式写（不依赖 factory state 随机化，避免 completed_by=[0] 占位）
//   - 严格模拟 cron 产出：task_gen（Phase A）
//   - 完全不造 team-scope 孤儿模板（旧 seed_task.ts 的 7 team 模板语义被 global 模板覆盖，移除）
import TaskInstances from '../../app/models/TaskInstances.js'
import TaskTemplates from '../../app/models/TaskTemplates.js'
import FormMounts from '../../app/models/FormMounts.js'
import FormSubmissions from '../../app/models/FormSubmissions.js'
import { addDays, ymd } from './baseline.js'
import type { SeedCtx } from './context.js'
// 轮子优先（R1-R13）：task_gen 已有的纯逻辑 helper 直接 import 复用
import { matchesCycle, dueAt } from '../../app/tasks/task-helpers.js'
import { now } from '../../app/services/util.js'

// ── Phase A 状态分布（每模板）：4 pending / 2 submitted / 2 verified / 1 rejected / 1 escalated ──
//   任务域有 AI 核验 / 会签 / 升级等完整状态机
const TEMPLATE_STATUS_DIST: string[] = [
  'pending', 'pending', 'pending', 'pending',
  'submitted', 'submitted',
  'verified', 'verified',
  'rejected', 'escalated',
]

// ── completed_by 占位 JSON ──
const EMPTY_JSON_LIST = '[]'

// ── 全局业务模板（scope=global / team_id 空）＝Phase A 的实例**唯一**来源 ──
//   为什么必须在本函数里造：`04_database_seeder.wipe()` 会把 `task_templates` 一并清空
//   （它不在 KEEP_TABLES），而 Phase A 是「模板 × 日历」派生——没有模板就没有实例。
//   ⇒ 本函数是全局模板的唯一产出口；缺它则播种产物恒为空壳
//   （`seed_integrity` 的 I0「防空壳」与 J8「枚举覆盖」直接红）。
//   口径三条：① 只造全局档（各店共有，不造孤儿）；② origin 取 canon `task_template_origin`
//   的唯一值 'template'（'preset' 不在 canon 值域内，写它会撞 J1 枚举守卫）；③ is_system=false
//   对齐 Phase A 的过滤条件。created_by / task_list_id 留空：它们都指店级行，全局档无此归属。
const GLOBAL_TEMPLATES: Array<{
  name: string
  type: string
  cycle_type: string
  cycle_days: number[]
  due_time: string
  target: string
  mode: number
  priority: string
}> = [
  { name: '店铺门口巡查', type: 'inspection', cycle_type: 'daily', cycle_days: [], due_time: '09:00', target: 'store', mode: 1, priority: 'P1' },
  { name: '货架巡查', type: 'inspection', cycle_type: 'daily', cycle_days: [], due_time: '14:00', target: 'fixed', mode: 2, priority: 'P2' },
  { name: '周度盘点', type: 'simple', cycle_type: 'weekly', cycle_days: [1, 4], due_time: '18:00', target: 'fixed', mode: 2, priority: 'P2' },
]

/**
 * 幂等播种全局业务模板：已存在任何启用中的全局非系统模板即跳过。
 * 返回本次新建枚数（0＝已存在）。单独成函数是为了 Phase A 的「模板从哪来」有唯一定义处。
 */
export async function ensureGlobalTaskTemplates(ctx: SeedCtx): Promise<number> {
  const existing = await TaskTemplates.query()
    .where('scope', 'global').where('enabled', true).where('is_system', false).first()
  if (existing) return 0

  const ts = now()
  let created = 0
  for (const spec of GLOBAL_TEMPLATES) {
    await TaskTemplates.create({
      team_id: null,
      code: null,
      is_system: false,
      allow_early: false,
      name: spec.name,
      type: spec.type,
      cycle_type: spec.cycle_type,
      cycle_days: spec.cycle_days,
      due_time: spec.due_time,
      assignee_ids: null,
      target: spec.target,
      role_id: null,
      scope: 'global',
      available_time: null,
      deadline_hours: 4,
      advance_days: 0,
      remark: null,
      enabled: true,
      task_list_id: null,
      mode: spec.mode,
      priority: spec.priority,
      origin: 'template',
      created_by: null,
      created_at: ts,
      updated_at: ts,
      description: `${spec.name}（全局预置模板）`,
    } as any)
    created++
  }
  ctx.log(`  ✓ task_templates[global·预置]: ${created}`)
  return created
}

export async function seedTask(ctx: SeedCtx) {
  const { base, rnd } = ctx

  // ═══════════════════════════════════════════════════════════════════
  // Phase 0：全局业务模板（Phase A 的实例来源，见 GLOBAL_TEMPLATES 头注）
  // ═══════════════════════════════════════════════════════════════════
  await ensureGlobalTaskTemplates(ctx)

  // ═══════════════════════════════════════════════════════════════════
  // Phase 0：预加载模板（global team-scope 分开；已 enabled 且非 system）
  // ═══════════════════════════════════════════════════════════════════
  const globalTemplates = await TaskTemplates.query()
    .where('scope', 'global').where('enabled', true).where('is_system', false)
  const teamTemplatesAll = await TaskTemplates.query()
    .where('scope', 'store').where('enabled', true)
  const teamTemplatesByTeam = new Map<number, typeof globalTemplates>()
  for (const tpl of teamTemplatesAll) {
    const sid = Number(tpl.team_id)
    if (!sid) continue
    const bucket = teamTemplatesByTeam.get(sid) ?? []
    bucket.push(tpl)
    teamTemplatesByTeam.set(sid, bucket)
  }

  // form_mounts（task_instance 级挂载后续按实例模板 code 匹配；template 级挂载直接用）
  const mounts = await FormMounts.query().where('enabled', true)
  const mountsByTplId = new Map<number, typeof mounts>()
  for (const m of mounts) {
    if (m.ref_type !== 'task_template' || !m.ref_id) continue
    const tid = Number(m.ref_id)
    const bucket = mountsByTplId.get(tid) ?? []
    bucket.push(m)
    mountsByTplId.set(tid, bucket)
  }
  // ═══════════════════════════════════════════════════════════════════
  // Phase A：origin='template' 业务任务实例（task_gen cron 模拟）
  // ═══════════════════════════════════════════════════════════════════
  let aCount = 0

  const allTeamIds = base.teamIds.slice()
  // 预计算各店 active 成员（含 owner），role=店长（role_id=2）成员列表
  const teamMembersByTeam = new Map<number, number[]>()
  const role2MembersByTeam = new Map<number, number[]>()
  for (const sid of allTeamIds) {
    const all = base.memberIdsByTeam.get(sid) ?? []
    teamMembersByTeam.set(sid, all)
    role2MembersByTeam.set(sid, base.managersByTeam.get(sid) ?? [])
  }

  // 时间窗：pastStart → futureEnd（约 45 天）
  const pastDays = Math.round((ctx.today.getTime() - ctx.pastStart.getTime()) / 86400000) + 1
  const futureDays = Math.round((ctx.futureEnd.getTime() - ctx.today.getTime()) / 86400000) + 1

  for (const teamId of allTeamIds) {
    const local = teamTemplatesByTeam.get(teamId) ?? []
    const tpls = [...local, ...globalTemplates]
    const members = teamMembersByTeam.get(teamId) ?? []
    const role2Members = role2MembersByTeam.get(teamId) ?? []
    const shopMembers = (base.applicantsByTeam.get(teamId) ?? []).map((a) => a.userId)

    for (const tpl of tpls) {
      const target = tpl.target || 'fixed'
      const tplCreator = base.ownersByTeam.get(teamId)?.[0] ?? base.userIds[0] ?? 0

      // 遍历过去 30 天 + 未来 14 天，逐个匹配 cycle
      for (let dayOffset = -pastDays; dayOffset <= futureDays; dayOffset++) {
        const d = addDays(ctx.today, dayOffset)
        const dateStr = ymd(d)
        if (!matchesCycle({ cycle_type: tpl.cycle_type, cycle_days: tpl.cycle_days }, dateStr)) continue

        // origin='template' 业务任务全部 pending（task_gen 生成就是 pending；
        // 历史日期的实例也保持 pending——task_gen 不会补历史，历史已完成实例由 Phase A2 单独派发生命周期）
        // 为了让测试能复现 verified/rejected/escalated 全状态机，Phase A2 单独给过去 14 天的
        // 实例叠加生命周期

        if (target === 'role') {
          // 角色模板：role_id=null 或 role_id=2（店长）→ 本店所有该角色成员
          const roleId = Number(tpl.role_id)
          const roleUsers = roleId === 2 ? role2Members : shopMembers
          for (const uid of roleUsers) {
            if (!members.includes(uid)) continue
            await createTemplateInstance(
              ctx, teamId, tpl.id, tpl.name, uid, null, dateStr, tpl.due_time,
              tpl.priority ?? 'P2', tpl.mode ?? 2,
              tpl.target as any, roleId || null, tplCreator,
              'pending',
            )
            aCount++
          }
        } else if (target === 'store') {
          // 店铺级：一条实例 assignee_ids=[]
          if (members.length === 0) continue
          await createTemplateInstance(
            ctx, teamId, tpl.id, tpl.name, null, null, dateStr, tpl.due_time,
            tpl.priority ?? 'P2', tpl.mode ?? 1,
            'store', null, tplCreator,
            'pending',
          )
          aCount++
        } else {
          // fixed：assignee_ids 里第一个本店 active 成员；候选池限「非 owner」
          let ids: number[]
          try {
            const raw = tpl.assignee_ids ? JSON.parse(tpl.assignee_ids) : null
            ids = Array.isArray(raw) ? raw.filter((x) => typeof x === 'number' || typeof x === 'string').map(Number) : []
          } catch { ids = [] }
          // 责任人只能从**非 owner** 池里取（`applicantsByTeam` 的定义就是「active 且非 owner」）：
          // 老板只做审批/协调，绝不站在当事人侧（seed_integrity I2 的硬判据）。
          // 原实现回退到 `members[0]`（含 owner 的全体池）⇒ 模板 assignee_ids 一为空，
          // 责任人立刻落成老板。
          const assignee = ids.find((uid) => shopMembers.includes(uid)) ?? shopMembers[0]
          if (!assignee) continue
          await createTemplateInstance(
            ctx, teamId, tpl.id, tpl.name, assignee, null, dateStr, tpl.due_time,
            tpl.priority ?? 'P2', tpl.mode ?? 2,
            'fixed', null, tplCreator,
            'pending',
          )
          aCount++
        }
      }
    }
  }
  ctx.log(`  ✓ task_instances[template·初始 pending]: ${aCount}`)

  // ── Phase A2：给过去 14 天的 template 实例叠加生命周期 ──
  //   把一部分 pending 改成 submitted/verified/rejected/escalated（严格状态自洽）
  const pastThreshold = ymd(addDays(ctx.today, -14))
  let a2Count = 0
  const allTemplateInstances = await TaskInstances.query().where('origin', 'template').whereRaw('due_at < ?', [`${pastThreshold} 23:59:59`])
  for (const inst of allTemplateInstances) {
    if (inst.deleted_at) continue
    if (rnd() > 0.7) continue // 30% 的历史实例保持 pending（模拟"生成了但没完成"的堆积）
    const status = TEMPLATE_STATUS_DIST[Math.floor(rnd() * TEMPLATE_STATUS_DIST.length)]
    if (!status) continue
    await applyStatusLifecycle(inst, status, ctx, rnd)
    a2Count++
  }
  ctx.log(`  ✓ task_instances[template·状态生命周期]: ${a2Count}`)


  // ═══════════════════════════════════════════════════════════════════
  // Phase D：form_submissions 表单内容挂载
  //   来源：Phase A 产出的 status ∈ {submitted, verified} 且模板有 form_mount 的实例
  //   注：form_submissions schema 不含 status / business_type / business_id（P2 单独修）
  // ═══════════════════════════════════════════════════════════════════
  let dCount = 0
  // 预查已存在 form_submissions（避免重复造数）
  const existingSubs = await FormSubmissions.query()
  const existingSet = new Set<string>(existingSubs.map((s) => `${s.ref_type}:${s.ref_id}:${s.slot}`))
  const slotMount = new Map<string, (typeof mounts)[number]>()
  for (const m of mounts) {
    if (!slotMount.has(m.slot)) slotMount.set(m.slot, m)
  }

  function createFormSub(spec: {
    teamId: number; refType: string; refId: number;
    slot: string; content: unknown;
    submittedBy: number | null;
  }) {
    const m = slotMount.get(spec.slot)
    const schemaId = m ? Number(m.schema_id) : 1
    const schemaVersion = m?.version ?? 1
    return FormSubmissions.create({
      team_id: spec.teamId,
      ref_type: spec.refType,
      ref_id: spec.refId,
      slot: spec.slot,
      schema_id: schemaId,
      schema_version: schemaVersion,
      content: JSON.stringify(spec.content),
      ai_result: null,
      ai_status: null,
      submitted_by: spec.submittedBy,
      submitted_at: now(),
      created_at: now(),
      updated_at: now(),
    } as any)
  }

  // D: origin='template' 的 submitted/verified + 模板有 task_complete 挂载
  const verifiedOrSubmittedBusiness = await TaskInstances.query()
    .where('origin', 'template').whereIn('status', ['submitted', 'verified'])
  for (const inst of verifiedOrSubmittedBusiness) {
    const tplMounts = mountsByTplId.get(Number(inst.template_id)) ?? []
    for (const m of tplMounts) {
      const key = `task_instance:${inst.id}:${m.slot}`
      if (existingSet.has(key)) continue
      if (m.slot === 'task_complete') {
        await createFormSub({
          teamId: inst.team_id, refType: 'task_instance', refId: inst.id, slot: m.slot,
          content: { field_1: `https://cdn.example.com/duizhang/${inst.id}.jpg` },
          submittedBy: Number(inst.assignee_id) || null,
        })
        existingSet.add(key)
        dCount++
      }
    }
  }
  ctx.log(`  ✓ form_submissions: ${dCount}`)

  ctx.log(`  ✓ task_instances[total]: ${ctx.taskInstances.length}`)
}

// ═══════════════════════════════════════════════════════════════════
// Helper 1: 创建业务任务实例（Phase A）
// ═══════════════════════════════════════════════════════════════════
async function createTemplateInstance(
  ctx: SeedCtx,
  teamId: number,
  templateId: number,
  tplName: string,
  assigneeId: number | null,
  assigneeIds: number[] | null,
  dateStr: string,
  dueTime: string | null,
  priority: string,
  mode: number,
  target: 'fixed' | 'role' | 'store',
  roleId: number | null,
  creatorId: number,
  status: string,
) {
  const dueAtIso = dueAt(dateStr, dueTime)
  const creatorAt = now()
  const id = await TaskInstances.create({
    team_id: teamId,
    template_id: templateId,
    name: tplName,
    rule_text: null,
    threshold: null,
    description: null,
    assignee_id: assigneeId,
    assignee_ids: JSON.stringify(assigneeIds ?? (assigneeId ? [assigneeId] : [])),
    available_at: null,
    due_at: dueAtIso,
    status,
    reject_count: 0,
    notified: false,
    completed_at: null,
    completed_by: EMPTY_JSON_LIST,
    task_list_id: null,
    parent_id: null,
    mode,
    priority,
    origin: 'template',
    business_type: null,
    business_id: null,
    target,
    role_id: roleId,
    checkpoint_photos: JSON.stringify([]),
    client_token: null,
    photo_file_id: null,
    image_url: null,
    ai_result: null,
    verify_history: JSON.stringify([]),
    escalated_at: null,
    note: null,
    creator_id: creatorId,
    created_at: creatorAt,
    updated_at: creatorAt,
  } as any)
  ctx.taskInstances.push({
    id: id.id, teamId, status,
    dueAt: new Date(dueAtIso),
    assigneeIds: assigneeIds ?? (assigneeId ? [assigneeId] : []),
  })
}

// ═══════════════════════════════════════════════════════════════════
// Helper 2: 为历史 template 实例叠加生命周期（Phase A2）
//   严格自洽：verified→completed_at/completed_by；rejected→reject_count≥1+verify_history；
//             escalated→reject_count=3 或 due_at+4h 超时 + escalated_at>due_at
// ═══════════════════════════════════════════════════════════════════
async function applyStatusLifecycle(
  inst: TaskInstances,
  status: string,
  ctx: SeedCtx,
  rnd: () => number,
) {
  const assignee = Number(inst.assignee_id) || null
  const assigneeList = (() => {
    try {
      const raw = inst.assignee_ids ? JSON.parse(inst.assignee_ids) : null
      return Array.isArray(raw) ? raw : []
    } catch { return [] }
  })()
  const actorId = assignee || assigneeList[0] || ctx.base.ownersByTeam.get(inst.team_id)?.[0] || ctx.base.userIds[0]

  const due = inst.due_at ? new Date(inst.due_at).getTime() : Date.now()
  let completedAt: string | null = null
  let escalatedAt: string | null = null
  let rejectCount = 0
  const verifyHistory: Array<{ by: number; action: string; at: string; note?: string }> = []

  if (status === 'verified') {
    // completed_at = due_at + 1~6h（合理"到点后完成"）
    const completeMs = due + (1 + Math.floor(rnd() * 5)) * 3600_000
    completedAt = new Date(completeMs).toISOString()
    verifyHistory.push({ by: actorId, action: 'verify', at: completedAt })
  } else if (status === 'rejected') {
    rejectCount = 1 + Math.floor(rnd() * 2) // 1~2 次驳回
    for (let k = 0; k < rejectCount; k++) {
      const at = new Date(due + (k + 1) * 3600_000).toISOString()
      verifyHistory.push({ by: actorId, action: 'reject', at, note: '照片不清晰' })
    }
  } else if (status === 'escalated') {
    if (rnd() < 0.5) {
      // 连续 3 次不通过 → 升级
      rejectCount = 3
      for (let k = 0; k < 3; k++) {
        const at = new Date(due + (k + 1) * 3600_000).toISOString()
        verifyHistory.push({ by: actorId, action: 'reject', at, note: `第${k + 1}次核验不通过` })
      }
    } else {
      // 超时（due_at + 4h deadline_hours）→ 升级
      rejectCount = 0
      const overdueAt = new Date(due + 5 * 3600_000).toISOString()
      verifyHistory.push({ by: actorId, action: 'escalated', at: overdueAt, note: '超时未完成' })
    }
    escalatedAt = new Date(due + 5 * 3600_000).toISOString()
  } else if (status === 'submitted') {
    // ai_result 占位（"待核验"）
  }

  await inst.merge({
    status,
    reject_count: rejectCount,
    completed_at: completedAt,
    completed_by: status === 'verified' ? JSON.stringify([actorId]) : EMPTY_JSON_LIST,
    escalated_at: escalatedAt,
    verify_history: JSON.stringify(verifyHistory),
    notified: status !== 'pending',
    updated_at: now(),
  } as any).save()
}


// 工具
// ═══════════════════════════════════════════════════════════════════

