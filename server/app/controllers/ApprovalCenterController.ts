// ApprovalCenterController.ts — 审批中心
// 审批读写单源 approval_tasks；本控制器只聚合 approval_tasks（join 业务表补详情）。
// 返回 { items: ApprovalCenterItemDTO[], counts: {todo, all, initiated}, is_admin }
// 支持 kind 过滤 (leave/expense/swap) + scope (todo=待我审批/all=全店待办仅admin/initiated=我发起的)
import type { HttpContext } from '@adonisjs/core/http'
import { ApprovalTasks, FormSubmissions, qApprovalTasks, qFormSubmissions, qUsers } from '../services/lib/model-access.js'
import { sessionActorMemberRows } from '../services/lib/member-identity.js'
import { remindApproval, BUSINESS_TYPES, type BusinessType } from '../services/lib/ApprovalRemind.js'
import { transferApproval } from '../services/lib/ApprovalTransfer.js'
import { leftUsersByTeamIds, isLeftApplicantPending } from '../services/lib/LeftMemberShield.js'
import { ApprovalCenterItemTransformer } from '../transformers/index.js'
import { err, actorNameOf } from '../services/util.js'
import { normalizePagination } from '../utils/pagination.js'
// 读取面／出网面形状单源（巨型文件行数冻结 ⇒ 类型声明落新文件，见该文件头注）
import type { CenterCtx, CenterResponseData, DetailExtra, DetailHeader, DetailTaskRow, TaskPickRow, TimelineEntry } from './approval-center-shapes.js'

// ──────────────────────────────────────────────────
// 管理可见性（收口：列表 scope=all 与详情守卫共用同一谓词）
//
// 单一事实源 = canon.d/data.capabilities.yaml → domains.{kind}.admin_perms
//   → 生成物 APPROVAL_REGISTRY[kind].admin_perms（tools/gen_approval_registry.py）
// 语义：某 kind 的「全店可见」（管理视角，可看他人单据）所需权限点，任一命中即可；
//       owner 由 auth/rbac.effectivePermsForTeam 返回 ALL_PERMS ⇒ 恒可见，无需登记。
// 判定必须**按店**：per-team 解析有效权限点，杜绝「在 A 店是店长 → 可读 B 店单据」。
//
// 当前态护栏：管理可见性按店按 kind 判定；列表 scope=all 与详情守卫共用同一谓词，
//   避免「列表看得到、详情 403」与跨店越权。
// ──────────────────────────────────────────────────

/** PD-04-A：按店取一次有效权限点，供整轮 kind 判定复用（同店多 kind 不再各解一次 rbac）。 */
async function teamPermsOf(ctx: CenterCtx, teamId: number): Promise<string[]> {
  const { effectivePermsForTeam } = await import('../auth/rbac.js')
  return effectivePermsForTeam(ctx as never, teamId)
}

function kindAdminForPerms(need: readonly string[], perms: readonly string[]): boolean {
  if (!need.length) return false
  return need.some((p) => perms.includes(p))
}

/** 逐店解析「管理可见 kind 集合」（只含 visible_in_center 的类型） */
async function resolveAdminKindsByTeam(
  ctx: CenterCtx,
  teamIds: number[],
): Promise<Map<number, string[]>> {
  const out = new Map<number, string[]>()
  for (const sid of teamIds) {
    // 每店解一次权限，kind 侧只做集合比对，避免按 kind 重复解析。
    const perms = await teamPermsOf(ctx, sid)
    const kinds: string[] = []
    for (const k of VISIBLE_KINDS) {
      if (kindAdminForPerms(APPROVAL_REGISTRY[k]?.admin_perms ?? [], perms)) kinds.push(k)
    }
    out.set(sid, kinds)
  }
  return out
}

// ──────────────────────────────────────────────────
// 审批类型注册表（机器生成，禁止手改）
// 源：canon.d/data.capabilities.yaml → tools/gen_approval_registry.py
// 消费：APPROVAL_REGISTRY / REGISTRY_KINDS / REGISTRY_PUBLIC 三处 import
// 详细设计：docs/services/审批注册表与接入流程.md
// ──────────────────────────────────────────────────
import { APPROVAL_REGISTRY, REGISTRY_KINDS, REGISTRY_PUBLIC } from '../approval-registry.generated.js'
import { actionBody } from '../api/action-body.js'
import type { ActionBody } from '../api/action-body.js'

/** 审批中心可见 kind 白名单（visible_in_center=true；不聚合进中心列表/计数） */
const VISIBLE_KINDS: string[] = REGISTRY_PUBLIC.map((c) => c.kind)

/** 审批单归一化为统一 item 结构（单键收敛：删 applicant/applicant_id/team 历史双键） */
interface NormItem {
  /** kind＝审批业务类型（随排班组删除，注册表现零业务类型；形状放宽为 string 以待新 kind 挂入） */
  kind: string
  id: number
  /** 业务主键 id（去重维度；与 business_id 相同） */
  business_id?: number
  /** 发起人 user_id（leave/expense 有；swap 由 from_user_id 发起，member_id=null） */
  member_id: number | null
  /** 发起人姓名（批量从 users 表查出；swap 无发起人姓名时为 null） */
  member_name: string | null
  team_id: number | null
  team_name: string | null
  status: string | null
  approver_id?: number | null
  title: string
  [k: string]: unknown
}

/** 批量补 remind_count（P0-3）：按 (kind, business_id) 取该单全部 task 的催办次数最大值。 */
async function enrichRemindCount(items: NormItem[]): Promise<void> {
  const byKind: Record<string, number[]> = {}
  for (const it of items) {
    const bid = Number(it.business_id ?? it.id)
    if (!Number.isFinite(bid)) continue
    ;(byKind[it.kind] ??= []).push(bid)
  }
  const kinds = Object.keys(byKind)
  if (!kinds.length) return

  const maxMap = new Map<string, number>()
  await Promise.all(kinds.map(async (k) => {
    const ids = [...new Set(byKind[k])]
    const rows = await qApprovalTasks()
      .where('business_type', k)
      .whereIn('business_id', ids)
      .select('business_id', 'remind_count')
      .exec()
    for (const r of rows) {
      const key = `${k}:${r.business_id}`
      const c = Number(r.remind_count ?? 0)
      if (c > (maxMap.get(key) ?? 0)) maxMap.set(key, c)
    }
  }))

  for (const it of items) {
    const bid = Number(it.business_id ?? it.id)
    it.remind_count = maxMap.get(`${it.kind}:${bid}`) ?? 0
  }
}

// ── enrichChainStatus：批量补链节点信息 ──

export interface ChainNodeDTO {
  node_seq: number
  node_name: string
  approver_id: number | null
  approver_name: string | null
  status: string
  comment: string | null
  review_at: string | null
}

/** 审批 kind → FormSubmission.slot / ref_type 映射 */
const KIND_TO_SLOT: Record<string, string> = {}
const KIND_TO_REF_TYPE: Record<string, string> = {}

/** 批量补链状态：查 approval_tasks 全链路（status 不限），组装 chain_nodes[] / current_node_seq / chain_total */
async function enrichChainStatus(items: NormItem[]): Promise<void> {
  if (!items.length) return

  // 收集所有 (kind, business_id)
  const bizKeys = new Map<string, { kind: string; id: number }>()
  for (const it of items) {
    const bid = Number(it.business_id ?? it.id)
    if (!Number.isFinite(bid)) continue
    bizKeys.set(`${it.kind}:${bid}`, { kind: it.kind, id: bid })
  }
  if (!bizKeys.size) return

  // 按 kind 分组查全链路 tasks
  const byKind = new Map<string, number[]>()
  for (const { kind, id } of bizKeys.values()) {
    const arr = byKind.get(kind) ?? []
    arr.push(id)
    byKind.set(kind, arr)
  }

  const allTasks: ApprovalTasks[] = []
  for (const [kind, ids] of byKind) {
    const rows = await qApprovalTasks()
      .where('business_type', kind)
      .whereIn('business_id', [...new Set(ids)])
      .select('id', 'business_type', 'business_id', 'node_seq', 'node_name', 'approver_id', 'status', 'comment', 'review_at')
      .orderBy('node_seq', 'asc')
    allTasks.push(...rows)
  }

  // 批量查 approver 姓名（approver_id 列型是 number|null，而 Lucid whereIn 的值域 StrictValues 不含 null ⇒ 用类型谓词写明已过滤）
  const approverIds = [...new Set(allTasks.map((t) => t.approver_id).filter((id): id is number => typeof id === 'number' && id > 0))]
  const userNameMap = new Map<number, string>()
  if (approverIds.length) {
    const users = await qUsers().whereIn('id', approverIds).select('id', 'nickname', 'display_name')
    for (const u of users) {
      const n = actorNameOf(u)
      userNameMap.set(Number(u.id), n)
    }
  }

  // 按 (business_type, business_id) 分组组装 chain_nodes
  const chainMap = new Map<string, ChainNodeDTO[]>()
  for (const t of allTasks) {
    const key = `${t.business_type}:${t.business_id}`
    const node: ChainNodeDTO = {
      node_seq: Number(t.node_seq),
      node_name: t.node_name ?? `n${t.node_seq}`,
      approver_id: t.approver_id ?? null,
      approver_name: t.approver_id ? (userNameMap.get(Number(t.approver_id)) ?? null) : null,
      status: t.status ?? 'pending',
      comment: t.comment ?? null,
      review_at: t.review_at ?? null,
    }
    const arr = chainMap.get(key) ?? []
    arr.push(node)
    chainMap.set(key, arr)
  }

  // 回填 item
  for (const it of items) {
    const bid = Number(it.business_id ?? it.id)
    const nodes = chainMap.get(`${it.kind}:${bid}`) ?? []
    if (!nodes.length) continue
    // 算 chain_total（最大 node_seq）和 current_node_seq（首个 pending 的 node_seq；无 pending 时=null）
    const chainTotal = Math.max(...nodes.map((n) => n.node_seq))
    const pendingNode = nodes.find((n) => n.status === 'pending')
    it.chain_nodes = nodes
    it.chain_total = chainTotal
    it.current_node_seq = pendingNode ? pendingNode.node_seq : null
  }
}

// ── enrichFormContent：批量补动态表单内容 ──

/** 批量补 form_content（从 form_submissions 表按 slot+ref_type+ref_id 回查） */
async function enrichFormContent(items: NormItem[]): Promise<void> {
  if (!items.length) return

  // 收集需要查 form_submissions 的条件
  const queries: Array<{ slot: string; ref_type: string; ref_ids: number[] }> = []
  for (const it of items) {
    const bid = Number(it.business_id ?? it.id)
    if (!Number.isFinite(bid)) continue
    const slot = KIND_TO_SLOT[it.kind]
    const refType = KIND_TO_REF_TYPE[it.kind]
    if (!slot || !refType) continue
    // 合并同 slot+ref_type 的 ref_ids
    let q = queries.find((q) => q.slot === slot && q.ref_type === refType)
    if (!q) {
      q = { slot, ref_type: refType, ref_ids: [] }
      queries.push(q)
    }
    q.ref_ids.push(bid)
  }

  if (!queries.length) return

  // 批量查所有 form_submissions
  const fsMap = new Map<string, FormSubmissions>()
  for (const q of queries) {
    const subs = await qFormSubmissions()
      .where('slot', q.slot)
      .where('ref_type', q.ref_type)
      .whereIn('ref_id', [...new Set(q.ref_ids)])
      .select('ref_id', 'content')
    for (const s of subs) {
      fsMap.set(`${q.ref_type}:${s.ref_id}`, s)
    }
  }

  // 回填 item（按 kind → ref_type 映射）
  for (const it of items) {
    const bid = Number(it.business_id ?? it.id)
    const refType = KIND_TO_REF_TYPE[it.kind]
    const sub = fsMap.get(`${refType}:${bid}`)
    if (sub) {
      try {
        it.form_content = typeof sub.content === 'string' ? JSON.parse(sub.content) : sub.content
      } catch {
        it.form_content = null
      }
    }
  }
}

// ── 聚合（审批中心唯一数据源：approval_tasks；join 业务表补 title/member）──

/** 店级管理可见性作用域：该店 + 该店允许出现在「全店」列表的 kind 集合 */
interface AdminScope {
  teamId: number
  /** 仅 scope='all'（管理视角）消费；scope='todo' 是「待我审批」，天然只含我，不受此限 */
  kinds: string[]
}

/** 任务选取：管理可见性过滤（scope=all）+ 多节点去重（同业务单只成一行）。
 *  去重保留优先级：pending 节点 > 非 pending；同级取 node_seq 大者（最新节点）。 */
function pickTasks<T extends TaskPickRow>(
  tasks: T[],
  opts: { scope: 'todo' | 'all'; kindAllow?: Map<number, Set<string>> },
): T[] {
  const rank = (t: T) => (t.status === 'pending' ? 1 : 0)
  const dedup = new Map<string, T>()
  for (const t of tasks) {
    if (t.business_id == null) continue
    // 管理可见性（仅 scope=all）：无该 kind 全店权限的店，其该类单据不入「全店待办」
    if (opts.scope === 'all') {
      const allow = opts.kindAllow?.get(Number(t.team_id))
      if (!allow || !allow.has(String(t.business_type))) continue
    }
    const key = `${t.business_type}:${t.business_id}`
    const prev = dedup.get(key)
    if (!prev) { dedup.set(key, t); continue }
    const [r, pr] = [rank(t), rank(prev)]
    if (r > pr || (r === pr && Number(t.node_seq) > Number(prev.node_seq))) dedup.set(key, t)
  }
  return [...dedup.values()]
}

/** 按 approval_tasks 聚合（todo/all scope），join 业务表拿详情。
 *  仅取可见任务（默认 pending；statusFilter=done 取已通过，all 取全量）。
 *  approval_id = approval_tasks.id —— 前端直接透传给 leave.approve / expense.approve 等接口。
 * 入参 = AdminScope[]（管理可见性按店 + 按 kind 收口）；
 *              同一业务单的多节点链在此去重，保证 items 与 counts 同口径。 */
async function collectFromTasks(
  scopes: AdminScope[],
  opts: { scope: 'todo' | 'all'; approverIds?: number[]; kind?: string; statusFilter?: 'pending' | 'done' | 'all'; cap?: number },
): Promise<NormItem[]> {
  const teamIds = scopes.map((s) => s.teamId)
  if (!teamIds.length) return []
  // statusFilter → approval_tasks.status 映射：
  //   pending = where status = 'pending'（默认，和旧行为对齐）
  //   done    = where status != 'pending'（非待审批 = 已完成，覆盖 approved/rejected/withdrawn/cancelled/done 全部终态）
  //   all     = 不加 status where
  const filter = opts.statusFilter ?? 'pending'
  let q = qApprovalTasks().whereIn('team_id', teamIds)
  if (filter === 'pending') q = q.where('status', 'pending')
  else if (filter === 'done') q = q.whereNot('status', 'pending')
  // else: all，不加 status where
  if (opts.scope === 'todo' && opts.approverIds?.length) q = q.whereIn('approver_id', opts.approverIds)
  // kind 缺省 → 只聚合注册表可见类型（visible_in_center=true）
  if (opts.kind) q = q.where('business_type', opts.kind)
  else q = q.whereIn('business_type', VISIBLE_KINDS)
  const rawTasks = await q.orderBy('id', 'desc').limit(opts.cap ?? 500)
  if (!rawTasks.length) return []
  const kindAllow = new Map(scopes.map((s) => [s.teamId, new Set(s.kinds)]))
  const tasks = pickTasks(rawTasks, { scope: opts.scope, kindAllow })
  if (!tasks.length) return []

  const byType: Record<string, number[]> = {}
  for (const t of tasks) {
    if (t.business_id != null) (byType[t.business_type] ??= []).push(t.business_id)
  }
  // 业务类型按注册表驱动：中心列表条目直接由 approval_tasks 行投影；
  // 新 kind 挂入时在此按 `APPROVAL_REGISTRY[kind]` 补业务侧详情腿。
  const items: NormItem[] = []
  for (const t of tasks) {
    const bid = t.business_id
    if (bid == null) continue
    items.push({
      kind: t.business_type,
      id: bid,
      business_id: bid,
      member_id: t.approver_id ?? null,
      member_name: null,
      team_id: t.team_id ?? null,
      team_name: null,
      status: t.status ?? null,
      approver_id: t.approver_id ?? null,
      approval_id: t.id,
      title: `${t.business_type} #${bid}`,
      created_at: t.created_at ?? null,
      fields: [],
    })
  }

  // ── G-3 读时屏蔽（批F·裁-14，读时屏蔽、不改别人已提交的单据数据）──
  // 发起人已在该店 left 的在途（pending）项不入审批中心列表；counts.todo/all 由本函数
  // 返回值长度派生（同口径原则），列表与计数自动同步收窄，无需另改计数。
  // 单据行与 approval_tasks 一律不写不改——发起人复职后原条目自动恢复可见（可逆）。
  // 四类统一按「发起人维度」屏蔽判据（判据单源 LeftMemberShield）；其中 leave/swap 类
  // 离职时已被写侧级联取消，此屏蔽对其为幂等兜底。
  const leftMap = await leftUsersByTeamIds(
    [...new Set(items.map((it) => it.team_id).filter((s): s is number => s != null))],
  )
  return items.filter((it) => !(it.status === 'pending' && isLeftApplicantPending(leftMap, it.team_id, it.member_id)))
}

// ── initiated（我发起的）──
// 「我发起的」按注册表驱动：新 kind 挂入时在此补对应收集器。

// counts.todo / counts.all 直接复用 collectFromTasks(statusFilter='pending') 的长度：
//   同一份「管理可见性 + 多节点去重 + 业务表存在性」谓词 ⇒ 计数与列表永不口径分叉。
//   禁止各自查 approval_tasks 计数：必须共用同一谓词，否则出现「counts.all 有值但 items 空」
//   与「店长 counts.all 含他人单据」的口径分叉。

/** 我发起的 pending 计数（业务单表不在册，恒 0）。 */
async function countInitiated(_teamIds: number[], _myId: number, _kind?: string): Promise<number> {
  return 0
}

// ── center ──────────────────────────────────────────────
// action: 'approval.center'  auth: ['user']
export async function center(httpCtx: CenterCtx) {
  const { request, response, auth_user } = httpCtx
  const body = actionBody(request)
  // 2026-11-09 收口：approval_tasks.approver_id 是 members.id 域，会话 actor 是 users.id 域。
  // 禁止再把 auth_user.id 裸当 members.id 用（撞号即跨人越权）。先按 openid 锚出本人在各店
  // 的席位行，之后一律用席位 id 过滤与判等。
  const seatRows = await sessionActorMemberRows(auth_user)
  const memberIds = seatRows.map((m) => Number(m.id)).filter((id) => Number.isFinite(id) && id > 0)
  const kind = typeof body.kind === 'string' ? body.kind : ''
  const status = typeof body.status === 'string' ? body.status : ''
  const scope: 'todo' | 'all' | 'initiated' =
    body.scope === 'all' ? 'all' : body.scope === 'initiated' ? 'initiated' : 'todo'
  // 分页 opt-in（分页下推收口）：传 page 才切页并回 total/page/page_size；
  // 不传保持旧行为（全量 items 直出）。聚合链跨 4 类业务表 + 多节点去重，SQL 级真分页
  // 需要 union 重写，收益不匹配 → 先做聚合后切片：total = 聚合全量条数，enrich 只对页内执行。
  const hasPage = body.page !== undefined && body.page !== null && body.page !== ''
  const pg = hasPage ? normalizePagination(body.page, body.page_size) : undefined
  // 聚合 cap：分页请求放宽（total/counts 需覆盖更深的页；非分页请求保持 500）
  const aggCap = pg ? 1000 : 500

  // 店铺范围 + 归属校验：显式 team_id 必须落在「我的可见店」白名单内，
  // 否则按空处理，防止「在 A 店是店长即可读 B 店全部审批单」的跨店越权。
  const { resolveVisibleTeamIds } = await import('../auth/visible-teams.js')
  const visibleIds = await resolveVisibleTeamIds(httpCtx as never)
  const rawTeamId = Number(body.team_id)
  let teamIds: number[]
  if (rawTeamId > 0) {
    teamIds = visibleIds.includes(rawTeamId) ? [rawTeamId] : []
  } else {
    // 跨店聚合：缺省 = 我作为 active 成员的店 ∩ 可见店白名单（原范围不变，只收窄越权面）
    const memberRecs = seatRows
    teamIds = memberRecs
      .filter((m) => m.status === 'active')
      .map((m) => Number(m.team_id))
      .filter((s) => Number.isFinite(s) && visibleIds.includes(s))
  }

  // 逐店解析管理可见 kind（per-team：owner 恒全部，其余按该店有效权限点 ∩ canon admin_perms）
  const adminByTeam = teamIds.length
    ? await resolveAdminKindsByTeam(httpCtx, teamIds)
    : new Map<number, string[]>()
  const adminKinds = [...new Set([...adminByTeam.values()].flat())]
  const isAdmin = adminKinds.length > 0
  const scopes: AdminScope[] = teamIds.map((sid) => ({ teamId: sid, kinds: adminByTeam.get(sid) ?? [] }))

  /** 空响应：admin_kinds 始终如实回传（前端据此决定「全店」tab 与类型筛选） */
  const empty = () => response.status(200).json({
    code: 0, msg: 'ok',
    data: {
      items: [], counts: { todo: 0, all: 0, initiated: 0 }, is_admin: isAdmin, admin_kinds: adminKinds,
      ...(pg ? { total: 0, page: pg.page, page_size: pg.pageSize } : {}),
    },
  })

  // 无可见店 / scope=all 但无任何管理可见 kind / 指定 kind 不在管理可见集 → 空
  if (!teamIds.length) return empty()
  if (scope === 'all' && (!isAdmin || (kind && !adminKinds.includes(kind)))) return empty()

  let items: NormItem[]

  // 前端 status → 后端过滤器映射（三个 scope 各自不同语义）：
  //   scope=all（approval_tasks 维度）：pending/done/all 直接转 approval_tasks.status
  //   scope=initiated（业务表维度）：done=非 pending，pending 原样；collectInitiated* 额外传 excludePending
  //   scope=todo（approval_tasks 维度，approver_id=我）：pending=待我审批 / done=我已处理(非pending) / all=全部
  const feStatus = status === 'done' || status === 'all' ? status : 'pending'

  if (scope === 'all') {
    // 全店待办（管理视角）：approval_tasks 维度，按各店管理可见 kind 收口
    items = await collectFromTasks(scopes, { scope: 'all', kind, statusFilter: feStatus, cap: aggCap })
  } else if (scope === 'initiated') {
    // 我发起的：业务表维度。 随排班组删除——collectInitiatedLeaves／Expenses／Swaps
    // 三枚收集器随 leaves／expenses／shift_swaps 三表退役，本分支恒空（feStatus 不参与判定）。
    items = []
  } else {
    // todo（待我审批）：按前端 status 过滤（pending=待我审批 / done=我已处理 / all=全部）
    items = await collectFromTasks(scopes, { scope: 'todo', approverIds: memberIds, kind, statusFilter: feStatus, cap: aggCap })
  }

  // ── counts：与 items 同谓词（statusFilter 固定 pending），不同 scope 复用已查结果省一次往返
  const todoCountPromise = (scope === 'todo' && feStatus === 'pending' && !kind)
    ? Promise.resolve(items.length)
    : collectFromTasks(scopes, { scope: 'todo', approverIds: memberIds, kind, statusFilter: 'pending', cap: aggCap }).then((r) => r.length)
  const allCountPromise = !isAdmin
    ? Promise.resolve(0)
    : (scope === 'all' && feStatus === 'pending' && !kind)
      ? Promise.resolve(items.length)
      : collectFromTasks(scopes, { scope: 'all', kind, statusFilter: 'pending', cap: aggCap }).then((r) => r.length)
  const [todoCount, allCount, initiatedCount] = await Promise.all([
    todoCountPromise, allCountPromise, countInitiated(teamIds, memberIds[0] ?? 0, kind),
  ])
  const counts = { todo: todoCount, all: allCount, initiated: initiatedCount }

  // 聚合后切片：total 为筛选命中全量；仅对页内条目 enrich（省往返）
  let pageItems = items
  if (pg) {
    // initiated scope 四路拼接无全局序 → 切片前按 created_at desc 统一排序（todo/all 已同序，幂等）
    items.sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))
    const start = (pg.page - 1) * pg.pageSize
    pageItems = items.slice(start, start + pg.pageSize)
  }

  // 催办次数（P0-3）：审批人/发起人均需看到「已催办 N 次」，故三个 scope 统一 enrich
  await enrichRemindCount(pageItems)
  // 链状态 + 表单内容：三个 scope 统一 enrich（发起态也应能看到完整审批链进度）
  await enrichChainStatus(pageItems)
  await enrichFormContent(pageItems)

  // ── Transformer 统一输出：NormItem[] → ApprovalCenterItemDTO[] ──
  const dtoItems = ApprovalCenterItemTransformer.collection(pageItems)

  const data: CenterResponseData = { items: dtoItems, counts, is_admin: isAdmin, admin_kinds: adminKinds }
  if (pg) {
    data.total = items.length
    data.page = pg.page
    data.page_size = pg.pageSize
  }
  return response.status(200).json({ code: 0, msg: 'ok', data })
}
// ── remind（催办）────────────────────────────────────────
// action: 'approval.remind'  auth: ['user']
// P0-3：统一催办入口，覆盖 leave/expense/swap 三类业务。
// 实现下沉到 services/lib/ApprovalRemind.ts（只写 approval_tasks.reminded_at/remind_count，1h 限流）。
export async function remind({ request, response, auth_user }: CenterCtx) {
  const body = actionBody(request)
  const businessType = String(body.business_type || '')
  const businessId = Number(body.business_id)
  const teamId = Number(body.team_id)
  // BUSINESS_TYPES 是字面量只读元组 ⇒ 元素型对齐走 BusinessType（与 ApprovalRemind.ts 内同一谓词的既有写法，禁宽化转达）
  if (!BUSINESS_TYPES.includes(businessType as BusinessType) || !businessId || !teamId) {
    return response.json({ code: 400, msg: 'business_type / business_id / team_id 必填' })
  }
  const r = await remindApproval(businessType, businessId, teamId, auth_user)
  return response.json({ code: 0, msg: 'ok', data: r })
}

// ── transfer（转交）────────────────────────────────────────
// action: 'approval.transfer'  auth: ['user']
// P1-1：统一转交入口（leave/expense/swap），实现见 services/lib/ApprovalTransfer.ts。
export async function transfer({ request, response, auth_user }: CenterCtx) {
  const body = actionBody(request)
  const businessType = String(body.business_type || '')
  const businessId = Number(body.business_id)
  const teamId = Number(body.team_id)
  const targetUserId = Number(body.target_user_id)
  if (!BUSINESS_TYPES.includes(businessType as BusinessType) || !businessId || !teamId || !targetUserId) {
    return response.json({ code: 400, msg: 'business_type / business_id / team_id / target_user_id 必填' })
  }
  const r = await transferApproval(businessType, businessId, teamId, targetUserId, auth_user)
  return response.json({ code: 0, msg: 'ok', data: r })
}

// ── 统一审批详情入口（：leave/expense/swap 三域聚合） ────────

type ApprovalKind = (typeof REGISTRY_KINDS)[number]
/** detail() 入口 kind 校验白名单 = REGISTRY_KINDS（注册表驱动） */
const VALID_KINDS: ApprovalKind[] = REGISTRY_KINDS as ApprovalKind[]
//  timeline 由各 kind 的原生 timeline 提供。
export async function detail(httpCtx: CenterCtx) {
  const { params, request, response, auth_user } = httpCtx
  const body = actionBody(request)
  const teamId = Number(body.team_id || body.teamId) || Number(params.team_id)
  const id = Number(params.id) || Number(body.id || body.business_id)
  const kind = String(body.kind || body.business_type || params.kind || '') as ApprovalKind

  if (!VALID_KINDS.includes(kind)) {
    return response.json({ code: 400, msg: `kind 必填（${VALID_KINDS.join('/')}）` })
  }
  if (!teamId) return response.json({ code: 400, msg: 'team_id 必填' })
  if (!id) return response.json({ code: 400, msg: 'id 必填' })

  // 店铺归属校验：team_id 必须落在「我的可见店」白名单内，否则 404。
  // 防跨店越权：无白名单校验时传任意 team_id 即可读该店任意审批单详情（含 swap 无 actor 守卫）。
  const { resolveVisibleTeamIds } = await import('../auth/visible-teams.js')
  const visibleIds = await resolveVisibleTeamIds(httpCtx as never, { team_id: teamId })
  if (!visibleIds.includes(teamId)) throw err.notFound('审批单不存在')

  //  详情装配按注册表驱动：新 kind 挂入时在此补域侧装配。
  const header: DetailHeader = {}
  const tasks: DetailTaskRow[] = []
  const timeline: TimelineEntry[] = []
  const formContent: Record<string, unknown> | null = null
  const extra: DetailExtra = {}
  const memberId: number | null = null
  // approval_tasks.approver_id 属 members.id 域。会话 actor 是 users.id 域，撞号即误判「我的待办」。
  const myMemberIds = new Set((await sessionActorMemberRows(auth_user)).map((m) => Number(m.id)))
  const isMine = memberId != null && myMemberIds.has(memberId)
  const currentTask = tasks.find(t => t.status === 'pending' && myMemberIds.has(Number(t.approver_id)))
  const status = header.status
  /** 当前 kind 在注册表中的能力配置；找不到则全 false（兜底） */
  const cap = APPROVAL_REGISTRY[kind]?.capabilities ?? { approve: false, reject: false, rollback: false, cancel: false, withdraw: false, resubmit: false, remind: false, comment: false, transfer: false }
  const actions = {
    canApprove: cap.approve && !!currentTask,
    canReject: cap.reject && !!currentTask,
    canRollback: cap.rollback && !!currentTask && currentTask.node_seq > 1,
    canCancel: cap.cancel && isMine && status === 'pending',
    canRemind: cap.remind && isMine && status === 'pending',
    // [批E·裁-13 W-22] 撤销（withdraw）后端仅对 approved 态生效（LeaveService.withdrawApprovedLeave
    // 对 pending 恒 409）；pending 的出口是「取消」（canCancel），故本旗标只在 approved 亮，
    // 杜绝点必败按钮、两按钮同屏。
    canWithdraw: cap.withdraw && isMine && status === 'approved',
    canResubmit: cap.resubmit && isMine && status === 'rejected',
  }

  return response.json({
    code: 0, msg: 'ok',
    data: { kind, header, tasks, timeline, formContent, extra, actions },
  })
}

// ── 统一审批操作入口（：approval.* 聚合路由） ────────
// 注册表单一真相源：新审批类型 = 在 APPROVAL_REGISTRY 加 kind 配置 + OP_DISPATCH 加 handler
// 各域 controller 签名零变动，dispatch 层只做 ctx→参数转换

/** 操作参数校验（kind 白名单由 REGISTRY_KINDS 驱动）；入参 = actionBody() 的 ActionBody（键任意、值 unknown，读取点已逐个 Number()/String() 显式转形） */
function validateOpParams(body: ActionBody, needApprovalId = false): string | null {
  const bt = String(body.business_type || '')
  const bid = Number(body.business_id)
  const sid = Number(body.team_id)
  if (!REGISTRY_KINDS.includes(bt)) return `business_type 必填（${REGISTRY_KINDS.join('/')}）`
  if (!bid) return 'business_id 必填'
  if (!sid) return 'team_id 必填'
  if (needApprovalId && !Number(body.approval_id)) return 'approval_id 必填'
  return null
}


/** 审批操作 → (kind → handler) 映射表（注册表能力检查在 buildActions 已做，这里只处理域差异）；ctx/body 用 CenterCtx／ActionBody，handler 返回值原样交回出网 */
//  派发表按注册表驱动：新 kind 挂入时在此补该 kind 的 handler。
// 新 kind 挂入姿势＝① `canon.d/data.capabilities.yaml` 加 domains.{kind}；② 本表加该 kind 的 handler；
// ③ `python tools/canon_orchestrator.py --all` 重出注册表（判据：`validateOpParams` 以 REGISTRY_KINDS
// 为白名单，未注册 kind 的审批操作一律 400）。
const OP_DISPATCH: Record<string, Record<string, (ctx: CenterCtx, body: ActionBody) => unknown>> = {}

/** 操作 key → 中文 label（用于 400 fallback 消息） */
const OP_LABEL: Record<string, string> = { approve: '审批通过', reject: '驳回', rollback: '退回', cancel: '撤回', withdraw: '撤销', resubmit: '重新提交', commentAdd: '添加评论', commentList: '评论列表' }

/** 审批人专属操作（申请人侧操作 cancel/withdraw/resubmit/remind/comment 不适用） */
const APPROVER_OPS: ReadonlySet<string> = new Set(['approve', 'reject', 'rollback', 'transfer'])

/**
 * 审批人操作的目标域权限校验（权限审计 AUD-P4）。
 *
 * 为什么需要：approval.* 聚合入口若仅 auth:['user']，即可绕开各域专用 action 的门槛，
 * 形成「同一动作两条入口、一严一松」的绕过路径。
 *
 * 单一事实源 = canon.d/data.capabilities.yaml → domains.{kind}.admin_perms
 * （生成物 APPROVAL_REGISTRY[kind].admin_perms），任一命中即可；owner 由
 * effectivePermsForTeam 返回 ALL_PERMS ⇒ 恒通过。
 *  随团队组＋排班组删除：注册表现零业务类型，本函数在挂新 kind 前恒早退。
 */
async function assertApproverPerm(
  ctx: CenterCtx,
  kind: string,
  teamId: number,
): Promise<void> {
  const adminPerms = APPROVAL_REGISTRY?.[kind]?.admin_perms
  if (!adminPerms || !adminPerms.length) return
  const { requireTeamAccess } = await import('../auth/team-access.js')
  const { perms } = await requireTeamAccess(ctx as never, teamId)
  if (!adminPerms.some((p) => perms.includes(p))) {
    throw err.forbidden(`无权限执行该审批操作（需 ${adminPerms.join(' 或 ')}）`)
  }
}

/** 通用 dispatch helper：统一做 validateOpParams + params.id 注入 + body_ mutate + handler 调用；返回型 unknown（本文件的 400 响应或被转调域 controller 的原样返回，由调用方直接 return 给分发层，不在此伪造形状） */
async function dispatchOp(ctx: CenterCtx, opKey: string, opts: { needApprovalId?: boolean; bodyMutate?: (body: ActionBody) => void } = {}): Promise<unknown> {
  const body = actionBody(ctx.request)
  const err = validateOpParams(body, !!opts.needApprovalId)
  if (err) return ctx.response.json({ code: 400, msg: err })
  const kind = String(body.business_type)
  // AUD-P4：审批人专属操作先过目标域权限点（申请人侧操作不适用）
  if (APPROVER_OPS.has(opKey)) {
    await assertApproverPerm(ctx, kind, Number(body.team_id))
  }
  // params 由路由层定型（本 action 走 POST /api、路径上没有 :id），这里把 business_id 注入成各域
  // controller 按 :id 读取的形状 ⇒ 边界处双段转达（运行期仍是同一个 ctx.params 对象）
  ;(ctx.params as unknown as { id: number }).id = Number(body.business_id)
  // 清理通用字段 + 注入操作参数（如 approve/reject 的 body_ 需要 approve: true/false）
  if (opts.bodyMutate) opts.bodyMutate(body)
  const handler = OP_DISPATCH[opKey]?.[kind]
  if (!handler) {
    const reg = APPROVAL_REGISTRY[kind]
    return ctx.response.json({ code: 400, msg: `${reg?.label || kind} 暂不支持${OP_LABEL[opKey] || opKey}` })
  }
  return handler(ctx, body)
}

/** 审批通过（leave/swap 需在 body_ 注入 approve: true） */
export async function approve(ctx: CenterCtx) {
  return dispatchOp(ctx, 'approve', { needApprovalId: true, bodyMutate: (b) => { b.approve = true; delete b.business_type; delete b.business_id } })
}

/** 驳回（leave/swap 需在 body_ 注入 approve: false） */
export async function reject(ctx: CenterCtx) {
  return dispatchOp(ctx, 'reject', { needApprovalId: true, bodyMutate: (b) => { b.approve = false; delete b.business_type; delete b.business_id } })
}

/** 退回（rollback） */
export async function rollback(ctx: CenterCtx) {
  return dispatchOp(ctx, 'rollback')
}

/** 撤回（cancel，申请人操作） */
export async function cancel(ctx: CenterCtx) {
  return dispatchOp(ctx, 'cancel')
}

/** 评论添加 */
export async function commentAdd(ctx: CenterCtx) {
  return dispatchOp(ctx, 'commentAdd')
}

/** 评论列表 */
export async function commentList(ctx: CenterCtx) {
  return dispatchOp(ctx, 'commentList')
}

/** 撤销（withdraw，已通过审批单的撤销） */
export async function withdraw(ctx: CenterCtx) {
  return dispatchOp(ctx, 'withdraw')
}

/** 重新提交（resubmit，驳回后重新发起） */
export async function resubmit(ctx: CenterCtx) {
  return dispatchOp(ctx, 'resubmit')
}

/** 审批类型注册表（客户端取列表筛选 tab + detail 操作按钮可见性） */
export async function registry({ response }: HttpContext) {
  return response.json({ code: 0, msg: 'ok', data: REGISTRY_PUBLIC })
}
