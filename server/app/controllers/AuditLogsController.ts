// AuditLogsController.ts
// 审计日志只读查询（写入由 audit() 服务完成，audit_logs 只增不改）
import type { HttpContext } from '@adonisjs/core/http'
import type { AuthCtx } from '../auth/scope.js'
import { AuditLogs, qAuditLogs } from '../services/lib/model-access.js'
import { applyOffset } from '../services/lib/pagination.js'
import { CAP } from '../services/lib/limits.js'
import { resolveTeamContext } from '../auth/visible-teams.js'
import { assertAnyTeamOwner } from '../services/lib/owner-guard.js'
import { normalizePagination } from '../utils/pagination.js'
import { err } from '../services/util.js'
import { actionBody } from '../api/action-body.js'
import { AuditLogTransformer } from '../transformers/audit-log.js'
import type { AggregateRow } from '../services/lib/query-rows.js'

/** list/export 共用的审计查询构建器（applyTeamScope 产出 → applyAuditFilters 消费） */
type AuditQuery = ReturnType<typeof AuditLogs.query>

/**
 * 审计读可见店围栏（list/export 共用）。
 * - 显式有效 team_id：不在可见店集合（成员店 ∪ 授权店 ∪ owned 店）→ 403；
 * - 缺省 / '__all__'：收敛到可见店集合，禁回退全平台；空集 → 空结果；
 * - team_id 为 NULL 的平台级留痕（team.create / user.bindCode 等）仅 is_admin
 *   （任一店老板 ∩ 跨店管理点）额外放行——字段级放宽，不放开他店行级数据。
 * 返回 { q } 包一层：Lucid 查询构建器是 thenable，async 函数直接 return 会被 Promise 解包执行成数组。
 */
async function applyTeamScope(ctx: AuthCtx, body: Record<string, unknown>) {
  const { team_ids: scopeIds, is_admin } = await resolveTeamContext(ctx)
  const q = qAuditLogs()
  const rawSid = Number(body.team_id)
  const requested = Number.isInteger(rawSid) && rawSid > 0 ? rawSid : null
  if (requested) {
    if (!scopeIds.includes(requested)) throw err.forbidden('无权访问该店铺')
    // 同下：链式重载把构建器拍宽成基座契约，断言收回具体形（纯类型层）
    return { q: q.where('team_id', requested) as AuditQuery }
  }
  if (!scopeIds.length && !is_admin) return { q: q.whereRaw('1 = 0') as AuditQuery }
  return {
    // where(回调) 的声明重载会把构建器拍宽成 ModelQueryBuilderContract<LucidModel, unknown>；
    // 运行期仍是同一 AuditLogs 查询构建器，断言收回具体形（纯类型层，零运行时改动）
    q: q.where((b) => {
      if (scopeIds.length) b.whereIn('team_id', scopeIds)
      if (is_admin) b.orWhereNull('team_id')
      else if (!scopeIds.length) b.whereRaw('1 = 0')
    }) as AuditQuery,
  }
}

// ── 公共筛选漏斗（list 与 export 共用同一份过滤，禁两处镜像）──
// 约束：两端入参键集一致，且服务端必须按这些键收敛行集，否则导出仍是全量。
// result 语义＝后台审计页下拉的五枚动作动词（approved/rejected/created/updated/deleted），
//   映射到 action 子串匹配；值集与 admin-web AuditView.vue::resultOptions 同源，禁这里私自扩容。
//   注意：CSV 的「成功/异常」列（toCsvRow 用 reject|delete|remove 判定）是另一套口径，
//   本处只按「结果」下拉筛选行集，不改写那列语义。
const RESULT_ACTION_MATCH: Record<string, string> = {
  approved: 'approve',
  rejected: 'reject',
  created: 'create',
  updated: 'update',
  deleted: 'delete',
}

function applyAuditFilters(q: AuditQuery, body: Record<string, unknown>) {
  // 注意：Lucid whereLike 在 MySQL 上会加 COLLATE utf8_bin，与 utf8mb4 不兼容 → 用 whereRaw
  if (typeof body.action === 'string' && body.action.trim()) {
    q = q.whereRaw('`action` LIKE ?', [`%${body.action.trim()}%`])
  }
  const userId = body.user_id !== undefined && body.user_id !== null ? Number(body.user_id) : null
  if (userId !== null && Number.isInteger(userId)) q = q.where('user_id', userId)
  if (typeof body.target_type === 'string' && body.target_type.trim()) q = q.where('target_type', body.target_type.trim())
  // B5：模拟态真实发起人筛选（on_behalf_of 非空精确匹配；显式传 0 表示仅查非模拟记录）
  const ob = body.on_behalf_of !== undefined && body.on_behalf_of !== null ? Number(body.on_behalf_of) : null
  if (ob !== null && Number.isInteger(ob) && ob > 0) q = q.where('on_behalf_of', ob)
  else if (ob === 0) q = q.whereNull('on_behalf_of')
  // 时间范围（含边界，created_at 为东八区 datetime 串，取 DATE() 比日期）
  const df = typeof body.date_from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date_from) ? body.date_from : null
  const dt = typeof body.date_to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date_to) ? body.date_to : null
  if (df) q = q.whereRaw('DATE(`created_at`) >= ?', [df])
  if (dt) q = q.whereRaw('DATE(`created_at`) <= ?', [dt])
  // 结果下拉 → action 子串
  const rm = RESULT_ACTION_MATCH[String(body.result)]
  if (rm) q = q.whereRaw('`action` LIKE ?', [`%${rm}%`])
  return q
}

// ── list ────────────────────────────────────────────────
/** 审计日志列表（多维筛选 + 分页） */
export async function list(ctx: HttpContext & { auth_user?: { id: number } }) {
  const { request, response } = ctx
  // 本 action 无独立权限点，权限门由 handler 内店主护栏承担（成员表任一 active 店 role=owner，单源 owner-guard）。
  await assertAnyTeamOwner(ctx.auth_user, '审计日志仅老板可查看')
  const body = actionBody(request)

  let { q } = await applyTeamScope(ctx as AuthCtx, body)
  q = applyAuditFilters(q, body)

  const { page, pageSize, skip, limit } = normalizePagination(body.page, body.page_size, { default: 50, min: 10, max: 200 })
  const total = await q.clone().count('* as total')
  // count 返回 plain object [{ total: N }]（MySQL/knex）；$extras 兜底系 SQLite 期 model instance 形态遗留
  const countNum = Array.isArray(total) && total.length > 0
    ? ((total[0] as unknown as AggregateRow).$extras?.total ?? (total[0] as unknown as AggregateRow).total ?? 0)
    : 0
  // AuditQuery 系泛型静态 query() 的 ReturnType，Result 被拍成 unknown；运行期仍是 AuditLogs 行数组，断言收回＝纯类型层
  const logs = await applyOffset(q.orderBy('id', 'desc'), skip).limit(limit) as AuditLogs[]

  return response.status(200).json({
    code: 0, msg: 'ok',
    // 批L-8 收口：logs 由裸模型数组改走 audit-log.ts 显式白名单（9 键，剔 on_behalf_of）
    data: { logs: AuditLogTransformer.collection(logs), total: countNum, page, page_size: pageSize },
  })
}

// ── exportItems ─────────────────────────────────────────
/** 审计日志导出 CSV（同筛选条件，上限 5000 条） */
const CSV_HEADERS = ['时间', '操作', '操作人', '真实发起人（模拟）', '店铺', '对象类型', '对象ID', '结果']

function toCsvRow(l: AuditLogs): string {
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const result = /reject|delete|remove/.test(String(l.action || '')) ? '异常' : '成功'
  return [l.created_at, l.action, l.user_id, l.on_behalf_of, l.team_id, l.target_type, l.target_id, result]
    .map(esc)
    .join(',')
}

export async function exportItems(ctx: HttpContext & { auth_user?: { id: number } }) {
  const { request, response } = ctx
  // 同上：owner 护栏在 handler 内（report.view 摘除后无权限点可挂）。
  await assertAnyTeamOwner(ctx.auth_user, '审计日志导出仅老板可用')
  const body = actionBody(request)

  let { q } = await applyTeamScope(ctx as AuthCtx, body)
  // 批L-11 乙裁：导出走与 list 同一漏斗 ⇒ UI 的时间范围/结果筛选在 CSV 上同样生效（旧态服务端从不读这三枚键）
  q = applyAuditFilters(q, body)

  // 同 list：Result 被 ReturnType 泛型静态拍成 unknown，断言收回 AuditLogs[]（纯类型层）
  const logs = await q.orderBy('id', 'desc').limit(CAP.BULK_SCAN) as AuditLogs[]

  const csv = `\uFEFF${CSV_HEADERS.join(',')}\n${logs.map(toCsvRow).join('\n')}`
  return response.status(200).json({ code: 0, msg: 'ok', data: { count: logs.length, csv } })
}

// ── scheduleFlow ─────────────────────────────────────────────
