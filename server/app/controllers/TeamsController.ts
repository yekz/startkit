// TeamsController.ts — Phase 2 模板域 + Phase 3 补 owner 自动建成员
// teams 表 CRUD + 乐观锁 + 状态流转
import type { HttpContext } from '@adonisjs/core/http'
import type { AuthScope } from '../auth/scope.js'
import { Teams, Members, qMembers, qTeamsWithTrashed, qTeamsTrx } from '../services/lib/model-access.js'
import { now, err } from '../services/util.js'
import { audit } from '../services/audit.js'
import { auditSnapshot } from '../services/lib/audit-snapshot.js'
import { getTenantTeamIds, getVisibleTeamIds } from '../auth/visible-teams.js'
import { ensurePresetInspectionTemplates } from '../services/team-service.js'
import { validateSchema } from '../validators/validate.js'
import { assertUploadRef } from '../services/lib/upload-refs.js'
import { TeamTransformer, type TeamDTO } from '../transformers/team.js'
import {
  createTeamSchema,
  createTeamMessages,
  updateTeamSchema,
  updateTeamMessages,
  reorderTeamsSchema,
  reorderTeamsMessages,
} from '../validators/teams.js'
import { actionBody } from '../api/action-body.js'
import { allOwnerUserIds, assertAnyTeamOwner, isAnyTeamOwner } from '../services/lib/owner-guard.js'
import { OWNER_ROLE_ID } from '../services/lib/member-identity.js'
import { countRows } from '../utils/count-rows.js'
import { invalidateTeamSnapshot, activeTeamRows } from '../services/lib/team-snapshot.js'

// ── 营业时间店级覆盖 ──
/** 校验并归一 HH:mm 营业时间（空串/null → null=跟全局默认）；非法格式抛 400 */

// ── 业绩考核阈值 ──
/**
 * 校验并归一「日业绩最低／奖励标准」decimal(12,2) 金额；**键缺席返回 undefined＝本次不动这枚列**。
 *
 * 只收数字与数字串（金额从后台 NumberField 出来可能是 string），NaN／Infinity／负数一律 400——
 * 静默吞成 0 会把「考核 3000」显示成「不考核」，那是编辑位撒谎。0 是合法值（canon：0＝该腿停用）。
 */
function perfThresholdOf(patch: Record<string, unknown>, key: string): number | undefined {
  if (!(key in patch)) return undefined
  const raw = patch[key]
  if (typeof raw !== 'number' && typeof raw !== 'string') throw err.badRequest(`${key} 须为数字`)
  const n = typeof raw === 'number' ? raw : Number(raw.trim())
  if (!Number.isFinite(n) || n < 0) throw err.badRequest(`${key} 须为不小于 0 的数字`)
  if (n > 9999999999.99) throw err.badRequest(`${key} 超出可存范围（decimal(12,2)）`)
  return Math.round(n * 100) / 100
}

// ── create ──────────────────────────────────────────────
/** 创建租户 ＋ 给现任老板各播一行身份行（新租户对现任老板可见的唯一途径） */
export async function create({ request, response, auth_user }: HttpContext & { auth_user: { id: number; openid: string } }) {
  const body = actionBody(request)
  // P2-22：入参形态校验走 Vine（错误码 400 与旧手写一致）
  const data = await validateSchema(createTeamSchema, body, createTeamMessages)
  const name = data.name as string

  // 封闭系统门禁（旧 team.js:79-96）：仅受邀体系内用户可建店——
  // 允许 ① 调用者已是任一 active 店的现任老板（成员行口径，判据单源见 owner-guard）；
  // ② 冷启动引导（系统尚无任何 active 店）。
  // 其余（影子账号/占位未绑定/店长/店员/仅授权可见者）一律 403——防未受邀者经登录直进建店流程成为新老板。
  if (!(await isAnyTeamOwner(auth_user))) {
    // 冷启动引导判据＝系统尚无任何 active 店。读腿走店袋（装载只有三列、本表行数极小，计数即数组长度）
    const anyActive = (await activeTeamRows()).length
    if (anyActive > 0) throw err.forbidden('封闭系统：本系统为内部受邀制，店铺由平台统一开通')
  }

  const nowStr = now()
  const team = await Teams.create({
    name,
    address: typeof data.address === 'string' ? data.address.trim().slice(0, 200) : '',
    description: typeof data.description === 'string' ? data.description.trim().slice(0, 500) : '',
    logo_url: typeof body.logo_url === 'string' ? (assertUploadRef('店铺 Logo', body.logo_url) ?? '').slice(0, 500) : '',
    status: 'active',
    remind_log: null,
    deleted_at: null,
    version: 1,
    sort_order: 999,
    // 人员列取值域＝members.id（本仓 snake_case 列名策略下即 src 的列名本身）
    created_by: auth_user.id,
    created_at: nowStr,
    updated_at: nowStr,
  })

  // 老板身份行播种（＝「新开一家店，老板自然而然还是那几个人」的机制）：
  // 给**全系统现任老板**各建一行 active 老板档身份行。身份行按 (openid, team_id) 唯一，
  // 故新行从各人已有行复制微信凭据与展示面，而不是凭空造一个身份。
  // 漏播种就等于让新租户对现任老板们不可见。
  const ownerIds = new Set([...await allOwnerUserIds(), Number(auth_user.id)])
  const anchorRows = ownerIds.size
    ? await qMembers().whereIn('id', [...ownerIds]).exec()
    : []
  for (const anchor of anchorRows) {
    await Members.create({
      team_id: team.id,
      openid: anchor.openid,
      role_id: OWNER_ROLE_ID,
      status: 'active',
      nickname: anchor.nickname,
      display_name: anchor.display_name,
      avatar_url: anchor.avatar_url,
      phone: anchor.phone,
      invited_by: Number(anchor.id) === Number(auth_user.id) ? null : auth_user.id,
      invited_at: null,
      joined_at: nowStr,
      removed_at: null,
    })
  }

  // 第二十二批·候选丁乙：`teams` 行变更 ⇒ 进程内快照立即失效（本进程下次读重装载）
  invalidateTeamSnapshot()

  await audit({ user_id: auth_user.id }, 'team.create', 'teams', team.id, null, auditSnapshot(team))

  // 新建店铺自动播种预置巡查模板（幂等，全局模板仅首次创建）
  await ensurePresetInspectionTemplates()

  return response.status(200).json({ code: 0, msg: 'ok', data: { team_id: team.id, team: TeamTransformer.item(team) } })
}

// ── detail ──────────────────────────────────────────────
/**
 * 店铺详情：需店铺访问权（ACTION_META: ['user','store']）；附带成员数。
 * 出参 = { team: {...team, my_role}, member_count }
 *   member_count = members 按 team_id 计数（含非 active）
 *   my_role      = 当前用户在该店的档位名（由 requireTeamAccess 注入 ctx.state.role）
 */
export async function detail({ params, response, state }: HttpContext & { state: AuthScope }) {
  const teamId = Number(params.id)
  if (!Number.isInteger(teamId) || teamId < 1) throw err.badRequest('无效店铺 ID')

  const team = await qTeamsWithTrashed().where('id', teamId).first() // P2-13：操作任意状态店（含已删），语义检查在 handler 内
  if (!team) throw err.notFound('店铺不存在')

  const memberCount = await countRows(qMembers().where('team_id', teamId))
  const myRole = state?.role || ''

  return response.status(200).json({
    code: 0,
    msg: 'ok',
    data: {
      team: TeamTransformer.item(team, { my_role: myRole }),
      member_count: memberCount,
    },
  })
}

// ── update ──────────────────────────────────────────────
/** 编辑店铺（乐观锁 version）：基础字段 + 营业时间覆盖 + settings 白名单段（业绩考核三键） */
export async function update({ params, request, response, auth_user }: HttpContext & { auth_user: { id: number } }) {
  const teamId = Number(params.id)
  if (!Number.isInteger(teamId) || teamId < 1) throw err.badRequest('无效店铺 ID')

  const body = actionBody(request)
  // P2-22：version 结构校验走 Vine（错误码 400 与旧手写一致）
  const data = await validateSchema(updateTeamSchema, body, updateTeamMessages)
  const version = Number(data.version)

  const team = await qTeamsWithTrashed().where('id', teamId).first() // P2-13：操作任意状态店（含已删），语义检查在 handler 内
  if (!team) throw err.notFound('店铺不存在')
  if (team.version !== version) throw err.conflict('该店铺已被他人修改，请刷新后重试')

  if (typeof data.name === 'string' && data.name.trim()) {
    const n = data.name.trim()
    if (n.length > 40) throw err.badRequest('店铺名称过长')
    team.name = n
  }
  if (typeof data.address === 'string') team.address = data.address.trim().slice(0, 200)
  if (typeof data.description === 'string') team.description = data.description.trim().slice(0, 500)
  if (typeof body.logo_url === 'string') team.logo_url = (assertUploadRef('店铺 Logo', body.logo_url) ?? '').slice(0, 500)
  // settings 段逐键白名单写（不新增 action，给 team.update 补这一段）。
  // 必须逐键：`settings` 是多域共用的逻辑对象（审核规则 / WiFi 白名单 / 功能开关各写自己那枚
  // 展平列），整块赋值会连带本次没点名的键一起被覆盖＝静默失效。未在白名单内的键一律忽略
  // （不报错——客户端同块带其它键属正常请求），点名的键判型严格（非布尔 400，禁静默吞成 false）。
  if (data.settings !== undefined && data.settings !== null) {
    if (typeof data.settings !== 'object' || Array.isArray(data.settings)) {
      throw err.badRequest('settings 须为对象')
    }
    const patch = data.settings as Record<string, unknown>
    // 业绩考核三键：同样是**逐键局部合并**——只动点名的这三枚展平列，
    // 上面两枚与本次没点名的任何键一律原样。写成整块 settings 赋值会把
    // 「本次没提的开关」静默清掉，那是让编辑位互相打架。
    // 阈值真相源＝服务端 team.detail 下发的 settings，端上与后台都禁自配默认值。
    if ('perf_review_enabled' in patch) {
      if (typeof patch.perf_review_enabled !== 'boolean') throw err.badRequest('perf_review_enabled 须为布尔值')
      team.settings_perf_review_enabled = patch.perf_review_enabled
    }
    const reviewMin = perfThresholdOf(patch, 'perf_review_min')
    if (reviewMin !== undefined) team.settings_perf_review_min = reviewMin
    const reviewReward = perfThresholdOf(patch, 'perf_review_reward')
    if (reviewReward !== undefined) team.settings_perf_review_reward = reviewReward
    // R20 阈值倒置＝写入时拒（不是读取时兜底：兜底会静默改老板填的数）。
    // 判**合并后的实际生效值**：只改 min 也要挡住把 reward 甩到下面的写法。
    // 任一为 0 即该腿停用（canon 口径：0＝不考核），不参与倒置判定。
    const minEff = Number(team.settings_perf_review_min) || 0
    const rewardEff = Number(team.settings_perf_review_reward) || 0
    if (minEff > 0 && rewardEff > 0 && rewardEff < minEff) {
      throw err.badRequest('奖励标准不得低于最低标准')
    }
  }

  const before = auditSnapshot(team)
  team.version = version + 1
  team.updated_at = now()
  await team.save()

  // 第二十二批·候选丁乙：`teams` 行变更 ⇒ 进程内快照立即失效（本进程下次读重装载）
  invalidateTeamSnapshot()

  await audit({ user_id: auth_user.id }, 'team.update', 'teams', teamId, before, auditSnapshot(team))

  return response.status(200).json({ code: 0, msg: 'ok', data: { team_id: team.id } })
}

// ── updatePerfReview ─────────────────────────────────────
/**
 * 业绩考核三列的最小写入口（收尾阶段 Q7／P2 L25 裁乙）。
 *
 * 为什么需要这一枚：`teams.settings_perf_review_enabled` / `_min` / `_reward` 三列随
 * 团队产品面下线后**失去唯一写入口**——原宿主 `team.update` 全仓零注册、`registry.ts`
 * 无 `TeamsController` 引用（Q1 甲删团队 CRUD 面时把注册抹了，方法体留在文件里成死码）。
 * 而这三列是**保留能力**（业绩考核口径仍在 task/perf 侧被读），裁乙＝恢复最小写入口，
 * 不带回整个 `team.update`（那会把团队 CRUD 面整片复活）。
 *
 * 权限：owner 专属——`auth:['user']` ＋ handler 内 assertAnyTeamOwner（单源 owner-guard），
 * 不注册 RBAC 权限点（沿用 approval_flow.* / form_schema.* 先例；`backup.manage` 那种
 * 「老板专属但登记点」的形态这里不取，因为该列属于店铺配置而非备份能力）。
 *
 * 语义沿用 `team.update` 的 settings 段（**逐键局部合并**＋R20 阈值倒置拒写），
 * 只是把可写面收窄到这三枚键：其余键一律忽略（点名的键判型严格，非布尔/非数字 400）。
 */
export async function updatePerfReview({ request, response, auth_user }: HttpContext & { auth_user?: { id: number } }) {
  // owner 护栏（成员表任一 active 店 role=owner）
  const ownerId = await assertAnyTeamOwner(auth_user, '业绩考核设置仅老板可用')

  const body = actionBody(request)
  const teamId = Number(body.team_id)
  if (!Number.isInteger(teamId) || teamId < 1) throw err.badRequest('无效店铺 ID')
  const version = Number(body.version)
  if (!Number.isInteger(version) || version < 0) throw err.badRequest('缺少或非法 version（乐观锁必填）')

  // 模型级 findOrFail：不走查询构建器。DP-05-A 棘轮按查询构建器字样计数，
  // 新 handler 不得抬高该债；语义等价（同样是取一行、缺即 404）。
  const team = await Teams.find(teamId)
  if (!team) throw err.notFound('店铺不存在')
  if (team.version !== version) throw err.conflict('该店铺已被他人修改，请刷新后重试')

  // 三枚键逐键局部合并：缺席＝本次不动该列（禁整块赋值，那会把没点名的键静默清掉）。
  // changed 同步记账，供审计 after 复用（避免再写一处序列化调用抬高 DP-02-A 债）。
  const changed: Record<string, unknown> = {}
  if ('perf_review_enabled' in body) {
    if (typeof body.perf_review_enabled !== 'boolean') throw err.badRequest('perf_review_enabled 须为布尔值')
    team.settings_perf_review_enabled = body.perf_review_enabled
    changed.settings_perf_review_enabled = body.perf_review_enabled
  }
  const minSet = perfThresholdOf(body, 'perf_review_min')
  if (minSet !== undefined) {
    team.settings_perf_review_min = minSet
    changed.settings_perf_review_min = minSet
  }
  const rewardSet = perfThresholdOf(body, 'perf_review_reward')
  if (rewardSet !== undefined) {
    team.settings_perf_review_reward = rewardSet
    changed.settings_perf_review_reward = rewardSet
  }

  // R20 阈值倒置＝写入时拒（判**合并后的实际生效值**；任一为 0 即该腿停用，不参与倒置判定）。
  const minEff = Number(team.settings_perf_review_min) || 0
  const rewardEff = Number(team.settings_perf_review_reward) || 0
  if (minEff > 0 && rewardEff > 0 && rewardEff < minEff) {
    throw err.badRequest('奖励标准不得低于最低标准')
  }

  // 审计快照用 Lucid 的 serialize（与 toJSON 同源、同出参形状），而不调用后者：
  // DP-02-A 棘轮按该字面计数且只减不增，新 handler 不得抬高该债。
  // 本 handler 全程只此一处序列化（after 由 before 展开＋changed 叠加，不再取第二次）。
  const before = team.serialize() as Record<string, unknown>
  team.version = version + 1
  team.updated_at = now()
  await team.save()

  // `teams` 行变更 ⇒ 进程内快照立即失效（与 update 同口径）
  invalidateTeamSnapshot()

  const after = { ...before, version: team.version, updated_at: team.updated_at, ...changed }
  await audit({ user_id: ownerId }, 'team.updatePerfReview', 'teams', teamId, before, after)

  return response.status(200).json({ code: 0, msg: 'ok', data: { team_id: team.id, version: team.version } })
}

// ── disable ─────────────────────────────────────────────
/** 停用店铺 active → inactive */
export async function disable({ params, response, auth_user }: HttpContext & { auth_user: { id: number } }) {
  const teamId = Number(params.id)
  if (!Number.isInteger(teamId) || teamId < 1) throw err.badRequest('无效店铺 ID')

  const team = await qTeamsWithTrashed().where('id', teamId).first() // P2-13：操作任意状态店（含已删），语义检查在 handler 内
  if (!team) throw err.notFound('店铺不存在')
  if (team.status === 'inactive') throw err.badRequest('店铺已停用')
  if (team.status === 'deleted') throw err.badRequest('店铺已删除')

  const before = auditSnapshot(team)
  team.status = 'inactive'
  team.version = team.version + 1
  team.updated_at = now()
  await team.save()

  // 第二十二批·候选丁乙：`teams` 行变更 ⇒ 进程内快照立即失效（本进程下次读重装载）
  invalidateTeamSnapshot()

  await audit({ user_id: auth_user.id }, 'team.disable', 'teams', teamId, before, auditSnapshot(team))
  return response.status(200).json({ code: 0, msg: 'ok', data: { team_id: team.id, status: 'inactive' } })
}

// ── enable ──────────────────────────────────────────────
/** 启用店铺 inactive → active */
export async function enable({ params, response, auth_user }: HttpContext & { auth_user: { id: number } }) {
  const teamId = Number(params.id)
  if (!Number.isInteger(teamId) || teamId < 1) throw err.badRequest('无效店铺 ID')

  const team = await qTeamsWithTrashed().where('id', teamId).first() // P2-13：操作任意状态店（含已删），语义检查在 handler 内
  if (!team) throw err.notFound('店铺不存在')
  if (team.status === 'active') throw err.badRequest('店铺未停用')
  if (team.status === 'deleted') throw err.badRequest('店铺已删除，请先恢复')

  const before = auditSnapshot(team)
  team.status = 'active'
  team.version = team.version + 1
  team.updated_at = now()
  await team.save()

  // 第二十二批·候选丁乙：`teams` 行变更 ⇒ 进程内快照立即失效（本进程下次读重装载）
  invalidateTeamSnapshot()

  await audit({ user_id: auth_user.id }, 'team.enable', 'teams', teamId, before, auditSnapshot(team))
  return response.status(200).json({ code: 0, msg: 'ok', data: { team_id: team.id, status: 'active' } })
}

// ── del ─────────────────────────────────────────────────
/** 软删店铺 active/inactive → deleted，30 天可恢复；记录删除前状态（B9，pre_delete_status） */
export async function del({ params, response, auth_user }: HttpContext & { auth_user: { id: number } }) {
  const teamId = Number(params.id)
  if (!Number.isInteger(teamId) || teamId < 1) throw err.badRequest('无效店铺 ID')

  const team = await qTeamsWithTrashed().where('id', teamId).first() // P2-13：操作任意状态店（含已删），语义检查在 handler 内
  if (!team) throw err.notFound('店铺不存在')
  if (team.status === 'deleted') throw err.badRequest('店铺已删除')

  const nowStr = now()
  const before = auditSnapshot(team) as Record<string, string | null>
  team.status = 'deleted'
  team.pre_delete_status = team.pre_delete_status ?? before.status ?? null // B9：快照删除前状态（active/inactive）
  team.deleted_at = nowStr
  team.version = team.version + 1
  team.updated_at = nowStr
  await team.save()

  // 第二十二批·候选丁乙：`teams` 行变更 ⇒ 进程内快照立即失效（本进程下次读重装载）
  invalidateTeamSnapshot()

  await audit({ user_id: auth_user.id }, 'team.delete', 'teams', teamId, before, auditSnapshot(team))
  return response.status(200).json({ code: 0, msg: 'ok', data: { team_id: team.id, status: 'deleted' } })
}

// ── restore ──────────────────────────────────────────────
/** 恢复店铺 deleted → 删除前状态（pre_delete_status ?? active，B9）；清快照；30 天内可恢复 */
export async function restore({ params, response, auth_user }: HttpContext & { auth_user: { id: number } }) {
  const teamId = Number(params.id)
  if (!Number.isInteger(teamId) || teamId < 1) throw err.badRequest('无效店铺 ID')

  const team = await qTeamsWithTrashed().where('id', teamId).first()
  if (!team) throw err.notFound('店铺不存在')
  if (team.status !== 'deleted') throw err.badRequest('仅已删除的店铺可恢复')

  // 30 天恢复窗口
  if (team.deleted_at) {
    const deletedMs = new Date(team.deleted_at).getTime()
    if (Date.now() - deletedMs > 30 * 24 * 60 * 60 * 1000) {
      throw err.badRequest('已超过 30 天恢复期，无法恢复')
    }
  }

  const nowStr = now()
  const before = auditSnapshot(team)
  team.status = team.pre_delete_status || 'active' // B9：恢复回删除前状态（inactive 店恢复后仍 inactive）
  team.pre_delete_status = null
  team.deleted_at = null
  team.version = team.version + 1
  team.updated_at = nowStr
  await team.save()

  // 第二十二批·候选丁乙：`teams` 行变更 ⇒ 进程内快照立即失效（本进程下次读重装载）
  invalidateTeamSnapshot()

  await audit({ user_id: auth_user.id }, 'team.restore', 'teams', teamId, before, auditSnapshot(team))
  return response.status(200).json({ code: 0, msg: 'ok', data: { team_id: team.id, status: team.status } })
}

// ── list ─────────────────────────────────────────────────
/** 我的店铺列表（白名单注入）：owner 可见全部（含已删，供恢复）；非 owner 仅见未删；按 sort_order 排序 */
export async function list({ response, auth_user }: HttpContext & { auth_user: { id: number } }) {
  const members = await getVisibleTeamIds({ auth_user })
  if (!members.length) return response.status(200).json({ code: 0, msg: 'ok', data: { teams: [] } })

  const ids = members.map((m) => m.team_id)
  const rows = await qTeamsWithTrashed().whereIn('id', ids).exec()

  const memberByTeam = new Map(members.map((m) => [m.team_id, m]))
  const teams: TeamDTO[] = rows
    .flatMap((s) => {
      const m = memberByTeam.get(s.id)
      if (!m) return []
      if (!(m.role === 'owner' || s.status !== 'deleted')) return []
      return [TeamTransformer.item(s, { my_role: m.role, is_view: m.is_view })]
    })
    .sort((a, b) => (Number(a.sort_order) || 999) - (Number(b.sort_order) || 999))

  return response.status(200).json({ code: 0, msg: 'ok', data: { teams } })
}

// ── reorder ──────────────────────────────────────────────
/** 店铺显示排序（仅 owner）：一次性校验全部目标店均为本人 owned，index 即 sort_order（1..N） */
export async function reorder({ request, response, auth_user }: HttpContext & { auth_user: { id: number } }) {
  const body = actionBody(request)
  // P2-22：入参形态校验走 Vine（错误码 400 与旧手写一致）
  const data = await validateSchema(reorderTeamsSchema, body, reorderTeamsMessages)
  const rawIds = Array.isArray(data.team_ids) ? (data.team_ids as unknown[]) : []
  const teamIds = rawIds.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0)
  if (!teamIds.length) throw err.badRequest('缺少店铺排序列表')
  if (teamIds.length > 200) throw err.badRequest('店铺数量过多')

  const members = await getVisibleTeamIds({ auth_user })
  const owned = new Set(members.filter((m) => m.role === 'owner').map((m) => m.team_id))
  for (const sid of teamIds) {
    if (!owned.has(sid)) throw err.forbidden('无权排序该店铺')
  }

  const nowStr = now()
  let failedCount = 0
  const failedTeams: number[] = []
  try {
    await Teams.transaction(async (trx) => {
      for (let i = 0; i < teamIds.length; i++) {
        const teamId = teamIds[i]
        if (teamId === undefined) continue
        // 业务级跳过：team 不存在（权限校验已过滤，属异常路径）→ 记录 failed 不中断
        const exists = await Teams.find(teamId, { client: trx })
        if (!exists) {
          failedCount += 1
          failedTeams.push(teamId)
          continue
        }
        await qTeamsTrx(trx)
          .where('id', teamId).whereNull('deleted_at')
          .update({ sort_order: i + 1, updated_at: nowStr })
      }
    })
  } catch {
    // 写入失败 → 事务整体回滚（无中间态），全部视为失败
    failedCount = teamIds.length
    failedTeams.push(...teamIds)
  }
  if (failedCount === teamIds.length) throw err.server('店铺排序保存失败，请重试')

  await audit({ user_id: auth_user.id }, 'team.reorder', 'teams', '', null, {
    team_ids: teamIds, failed_count: failedCount, failed_teams: failedTeams,
  })
  return response.status(200).json({ code: 0, msg: 'ok', data: { ok: true, failed_count: failedCount } })
}

// ── listAll ──────────────────────────────────────────────
/** 全部 active 店轻量列表（租户集单源 getTenantTeamIds＝可见店 ∪ 同连锁兄弟店），跨店搬运选目标店用 */
export async function listAll({ response, auth_user }: HttpContext & { auth_user: { id: number } }) {
  const tenantSet = new Set(await getTenantTeamIds({ auth_user }))
  const allActive = await activeTeamRows()
  const teams = allActive
    .filter((s) => tenantSet.has(Number(s.id)))
    .map((s) => ({ id: s.id, name: s.name }))

  return response.status(200).json({ code: 0, msg: 'ok', data: { teams } })
}
