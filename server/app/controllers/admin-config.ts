// admin-config.ts — 配置中心 + 错误日志 + 成员列表域（从 AdminController.ts 拆分）
import type { HttpContext } from '@adonisjs/core/http'

import { Members, qErrorLog, qUsers, qMembers } from '../services/lib/model-access.js'
import { applyOffset } from '../services/lib/pagination.js'

import { err, Actor } from '../services/util.js'
import { audit } from '../services/audit.js'
import { normalizePagination } from '../utils/pagination.js'
import { configCategories, configListWithValues, configSet, configDelete as configReset } from '../services/ConfigService.js'
import { getMessage } from '../services/lib/safe-error.js'
import { ErrorLogTransformer } from '../transformers/error-log.js'
import { AdminUserListTransformer } from '../transformers/admin-user-list.js'
import { actionBody } from '../api/action-body.js'
import { isAnyTeamOwner } from '../services/lib/owner-guard.js'
import { teamRowsByIds } from '../services/lib/team-snapshot.js'
import type { AggregateRow } from '../services/lib/query-rows.js'
import { ERROR_LOG_KIND, ERROR_LOG_SOURCE } from '../canon-enums.generated.js'

// ── 常量 ────────────────────────────────────────────────
// error_log 筛选词表（读取侧）＝canon 生成枚举，不再手抄字面量数组
// （OD-04-A，「kind/status 读写两侧引用 canon 生成枚举」）。
// 单一事实源 = canon.d/data.enums.yaml 的 error_log_kind／error_log_source
//   → 改取值：改 canon → 跑 python tools/canon_orchestrator.py --all（admin-web 下拉同源于此，不再各自手抄）。
// 写入侧同源：app/services/lib/error-log-record.ts 落 source='server'／kind='exception'，
//   app/controllers/ClientController.ts 落 source='client'／kind='js'（两处字面量由生成枚举的字面量联合型约束）；
// 读写漂移由 tests/test_error_log_kind_alignment.py 机器守卫拦截。
const ERROR_LOG_KIND_FILTERS: readonly string[] = ERROR_LOG_KIND
const ERROR_LOG_SOURCE_FILTERS: readonly string[] = ERROR_LOG_SOURCE

// ── 辅助函数 ────────────────────────────────────────────

/**
 * 当前请求的租户 ID：平台会话恒为 null（只读平台层），租户会话取成员所在 team。
 * 配置三层读写都用它决定落到平台层还是 tenant_configs。
 */
function currentTenantId(ctx: HttpContext): number | null {
  const slot = ctx as unknown as {
    admin_session?: { source?: string; teamId?: number | null } | null
    auth_user?: { team_id?: number | string | null } | null
  }
  if (slot.admin_session?.source === 'platform') return null
  const raw = Number(slot.auth_user?.team_id ?? slot.admin_session?.teamId ?? 0)
  return Number.isFinite(raw) && raw > 0 ? raw : null
}


// ── 6. errorLogList（owner 专属）─────────────────────────
export async function errorLogList({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  if (!(await isAnyTeamOwner(auth_user))) throw err.forbidden('仅老板可查看错误日志')

  const body = actionBody(request)
  const { page, pageSize, skip, limit } = normalizePagination(body.page, body.page_size)

  const q = qErrorLog()

  if (ERROR_LOG_SOURCE_FILTERS.includes(String(body.source || ''))) q.where('source', body.source as string)
  if (ERROR_LOG_KIND_FILTERS.includes(String(body.kind || ''))) q.where('kind', body.kind as string)
  if (typeof body.action === 'string' && body.action) q.whereRaw('`action` LIKE ?', [`${body.action}%`])

  const dateOk = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  if (dateOk(body.date_from)) q.where('created_at', '>=', `${body.date_from}T00:00:00`)
  if (dateOk(body.date_to)) q.where('created_at', '<=', `${body.date_to}T23:59:59`)

  const totalRes = await q.clone().count('* as total')
  const totalN = Number((totalRes as unknown as AggregateRow[])[0]?.$extras?.total ?? 0)

  const logs = await applyOffset(q.orderBy('created_at', 'desc'), skip).limit(limit).preload('team').exec()

  response.status(200).json({ code: 0, msg: 'ok', data: { logs: ErrorLogTransformer.collection(logs), total: totalN, page, page_size: pageSize } })
}

// ── 6b. userList（老板专属·全量用户审计）────────────────
export async function userList({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  if (!(await isAnyTeamOwner(auth_user))) throw err.forbidden('仅老板可查看用户列表')

  const body = actionBody(request)
  const { page, pageSize, skip, limit } = normalizePagination(body.page, body.page_size)

  const totalRes = await qUsers().count('* as total')
  const totalN = Number((totalRes as unknown as AggregateRow[])[0]?.total ?? 0)

  const users = await applyOffset(qUsers()
    .orderBy('created_at', 'asc'), skip)
    .limit(limit)
    .exec()

  // 身份行按 openid 关联到注册行（一次批量读，禁逐行查）；租户名走店袋。
  const openids = [...new Set(users.map((u) => u.openid).filter((x): x is string => !!x))]
  const memberRows = openids.length
    ? await qMembers().whereIn('openid', openids).orderBy('id', 'asc').exec()
    : []
  const memberRowsByOpenid = new Map<string, Members[]>()
  for (const r of memberRows) {
    if (!r.openid) continue
    const bucket = memberRowsByOpenid.get(r.openid)
    if (bucket) bucket.push(r)
    else memberRowsByOpenid.set(r.openid, [r])
  }
  const teamIds = [...new Set(memberRows.map((r) => Number(r.team_id)).filter((n) => Number.isFinite(n) && n > 0))]
  const teamNames = new Map<number, string>((await teamRowsByIds(teamIds)).map((s) => [Number(s.id), s.name]))

  response.status(200).json({
    code: 0,
    msg: 'ok',
    data: {
      users: AdminUserListTransformer.collection(users, { memberRowsByOpenid, teamNames }),
      total: totalN,
      page,
      page_size: pageSize,
    },
  })
}

// ── configList — 获取全部系统配置（注册表 + DB 当前值 + 默认值）──

/**
 * 敏感值掩码。
 * 长度 ≤ 16 一律全掩（短凭据如邀请口令，露出「前 4 + 后 4」会只留个位数未知位，
 *   10^4 量级即可暴力枚举）；更长的（AppSecret 32 位 / openid 28 位）保留前 4 后 4，
 *   供运维肉眼确认「配的是哪一把」。
 * 注：掩码是纵深防御的第二层——第一层是 admin.configList 的鉴权已收紧到 backup.manage
 *   （老板专属，见 registry.ts），故掩码只对老板可见。
 */
const MASK_FULL_MAX_LEN = 16
function maskValue(v: unknown): unknown {
  if (typeof v !== 'string' || !v) return v
  if (v.length <= MASK_FULL_MAX_LEN) return '***'
  return v.slice(0, 4) + '***' + v.slice(-4)
}

export async function configList(ctx: HttpContext) {
  const { response } = ctx
  // 租户会话读「本租户生效值 + 平台继承值」；平台会话恒读平台层。
  const configs = await configListWithValues(currentTenantId(ctx))
  // 敏感判定 = canon.d/config.yaml 的 `sensitive: true`（唯一 SSOT，经生成物透传）。
  // 敏感判定必须走 canon.d/config.yaml 的 `sensitive: true` 显式标记，禁按 key 名正则猜：
  // 正则会漏掉 system.invite_code（邀请口令，可换取店主登录态）与 approval.finance_openid（个人标识）。
  // current 与 default 一并脱敏，禁止只脱 current（default 含凭据会原样外泄）。
  const sanitized = configs.map((c) => {
    const sensitive = c.sensitive === true
    return {
      ...c,
      is_sensitive: sensitive,
      current: sensitive ? maskValue(c.current) : c.current,
      default: sensitive ? maskValue(c.default) : c.default,
      platform_value: sensitive ? maskValue(c.platform_value) : c.platform_value,
      tenant_value: sensitive ? maskValue(c.tenant_value) : c.tenant_value,
    }
  })
  response.status(200).json({
    code: 0, msg: 'ok',
    // admin-web 分组标题以此为准——前端禁再写第二份映射（铁律 2.6； 收归）
    data: { configs: sanitized, total: sanitized.length, categories: configCategories() },
  })
}

// ── configUpdate — 更新单个配置值（写入 DB，清缓存）──
export async function configUpdate(ctx: HttpContext & { auth_user: Actor }) {
  const { request, response, auth_user } = ctx
  const body = actionBody(request)
  const key = String(body.key || '').trim()
  const value = body.value
  if (!key) throw err.badRequest('缺少配置 key')
  if (value === undefined || value === null) throw err.badRequest('缺少配置 value')

  // 租户级键在租户会话下写 tenant_configs（覆盖平台值）；平台会话写 global_config。
  const teamId = currentTenantId(ctx)
  try {
    await configSet(key, String(value), auth_user?.id ?? null, teamId)
  } catch (e: unknown) {
    throw err.badRequest(getMessage(e) || '配置更新失败')
  }
  await audit(
    { user_id: auth_user.id },
    'admin.configUpdate', teamId ? 'tenant_configs' : 'global_config', key, null, { value, team_id: teamId },
  )
  response.status(200).json({
    code: 0, msg: 'ok',
    data: { ok: true, key, team_id: teamId },
  })
}

// ── configDelete — 删除 DB 中的配置覆盖（恢复 canonical 默认值）──
export async function configDelete(ctx: HttpContext & { auth_user: Actor }) {
  const { request, response, auth_user } = ctx
  const body = actionBody(request)
  const key = String(body.key || '').trim()
  if (!key) throw err.badRequest('缺少配置 key')

  // 租户会话删的是「本租户覆盖」→ 恢复继承平台值；平台会话删的是平台层 DB 值 → 回落 canon 默认。
  const teamId = currentTenantId(ctx)
  try {
    await configReset(key, auth_user?.id ?? null, teamId)
  } catch (e: unknown) {
    throw err.badRequest(getMessage(e) || '配置重置失败')
  }
  await audit(
    { user_id: auth_user.id },
    'admin.configDelete', teamId ? 'tenant_configs' : 'global_config', key, null, { team_id: teamId },
  )
  response.status(200).json({
    code: 0, msg: 'ok',
    data: { ok: true, key, team_id: teamId },
  })
}
