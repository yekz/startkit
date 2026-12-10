// server/app/services/lib/FlowEngine.ts
// Phase B5：统一审批引擎 · 核心流程引擎
// 替代 4 个 Service 里硬编码的审批链构建 / 推进 / 重建逻辑
// Phase 3：审批人解析（resolveByRole/supervisor）统一调 member-resolution 公共服务
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import ApprovalTasks from '../../models/ApprovalTasks.js'
import { configGetFor } from '../ConfigService.js'
import { resolveRoleApprovers } from '../member-resolution.js'
import { isTeamOwner } from './owner-guard.js'
import { now as east8Now } from '../util.js'

export type Actor = { id: number; openid: string }

/** 事务客户端（全仓惯用别名 = db.transaction 回调参数形态，见 ApprovalFlowService / schedule-write 同名先例） */
type DbTrx = Awaited<ReturnType<typeof db.transaction>>

/** FlowEngine 裸 SQL 所需的最小连接形状：`db` 全局连接与事务客户端均提供同签名 rawQuery，
 *  以事务客户端契约的 rawQuery 为收敛形状（await 后为 mysql2 驱动元组 [rows, meta]，库侧泛型默认宽松） */
type RawQueryConn = Pick<TransactionClientContract, 'rawQuery'>

// ── 共享 Flow Definition interface（与 ApprovalFlowService 校验常量对齐）──
/** 条件表达式操作符白名单（引擎实际支持的 8 种） */
export const CONDITION_OPS = ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'in', 'regex'] as const
export type FlowOp = typeof CONDITION_OPS[number]

/** 审批人类型白名单 */
export const APPROVER_TYPES = ['role', 'user', 'self_select', 'supervisor', 'form_field', 'initiator', 'env_config'] as const
export type ApproverType = typeof APPROVER_TYPES[number]

/** 需要 approver_value 的审批人类型 */
export const VALUE_TYPES = ['role', 'user', 'form_field', 'env_config'] as const

/** 条件表达式（evaluateCondition 入参） */
export interface FlowCondition {
  field: string        // 支持点号路径：'instance.quantity'
  op: FlowOp
  value?: unknown      // eq/ne/gt/lt/gte/lte/in 的比较值
  value_from?: string  // 从 instance 字段取值（env_config 分支用）
}

/** 自触发审批条件（auto_approve_when） */
export interface AutoApproveCondition {
  field: string
  op: FlowOp
  value?: unknown
  value_from?: string
}

/** 审批节点（resolveNodes 返回值 + ApprovalFlowService.validateNode 白名单） */
export interface FlowNode {
  key: string                // 节点内部标识，如 'n1'/'n2'
  name: string               // 展示名，如 '店长审批'
  approver_type: ApproverType
  approver_value?: unknown   // role_id / user_id / form_field_name / env_key
  fallback_chain?: string[]  // supervisor / role 多级 fallback
  auto_approve_when?: AutoApproveCondition
  skip_when_no_approver?: boolean
}

/** 条件分支（命中时 branch_nodes 替换主链 nodes） */
export interface FlowBranch {
  condition: FlowCondition
  branch_nodes: FlowNode[]
}

/** 完整流程定义（ApprovalFlows.definition TEXT 列 JSON.parse 产物） */
export interface FlowDefinition {
  nodes: FlowNode[]
  cc_nodes?: FlowNode[]
  branches?: FlowBranch[]
}

// ── 1. Flow Definition 查询 ──────────────────────────────

export async function resolveFlow(
  businessType: string,
  teamId?: number,
  trx?: DbTrx,
): Promise<{ id: number; teamId: number | null; definition: FlowDefinition } | null> {
  // 与 buildApprovalTasks 同口径：在事务内调用时必须复用事务连接（trx ?? db）。
  // 传裸 db 会在事务持有连接的同时再要一条新连接——并发 ≥ 连接池上限时池被打满，
  // 各事务互相等待 60s（acquireTimeoutMillis）后以 500 失败。
  const conn = (trx ?? db) as RawQueryConn
  // 先查店铺自定义
  if (teamId != null) {
    const custom = await conn.rawQuery(
      'SELECT id, team_id, definition FROM approval_flows WHERE business_type = ? AND team_id = ? AND is_active = 1 LIMIT 1',
      [businessType, teamId],
    )
    const rows = custom[0] as Record<string, unknown>[]
    const row = rows[0]
    if (row) return { id: Number(row.id), teamId: row.team_id as number | null, definition: JSON.parse(String(row.definition)) }
  }
  // 兜底全局默认
  const global = await conn.rawQuery(
    'SELECT id, team_id, definition FROM approval_flows WHERE business_type = ? AND team_id IS NULL AND is_active = 1 LIMIT 1',
    [businessType],
  )
  const rows = global[0] as Record<string, unknown>[]
  const row = rows[0]
  if (!row) return null
  return { id: Number(row.id), teamId: row.team_id as number | null, definition: JSON.parse(String(row.definition)) }
}

// ── 2. 条件分支评估 ──────────────────────────────────────

/** 入口同型归一：仅「number ↔ 可数值化字符串」跨型时转 number，其余保持原样走严格比较 */
function normalizePair(fieldVal: unknown, target: unknown): [unknown, unknown] {
  if (typeof target === 'number' && typeof fieldVal === 'string' && fieldVal.trim() !== '' && Number.isFinite(Number(fieldVal))) {
    return [Number(fieldVal), target]
  }
  if (typeof fieldVal === 'number' && typeof target === 'string' && target.trim() !== '' && Number.isFinite(Number(target))) {
    return [fieldVal, Number(target)]
  }
  return [fieldVal, target]
}

/** 点号路径取值：中间层缺失/为 null 不短路，尽头统一为 undefined 交由消费方判定 */
export function readInstanceField(instance: Record<string, unknown>, field: string): unknown {
  let cur: unknown = instance
  for (const key of String(field).split('.')) {
    cur = cur == null ? undefined : (cur as Record<string, unknown>)[key]
  }
  return cur
}

export function evaluateCondition(expr: FlowCondition, instance: Record<string, unknown>): boolean {
  const cur = readInstanceField(instance, expr.field)
  const [fv, ev] = normalizePair(cur, expr.value)
  switch (expr.op) {
    case 'eq': return fv === ev
    case 'ne': return fv !== ev
    case 'gt': return Number(fv) > Number(ev)
    case 'lt': return Number(fv) < Number(ev)
    case 'gte': return Number(fv) >= Number(ev)
    case 'lte': return Number(fv) <= Number(ev)
    case 'in': return cur !== undefined && Array.isArray(expr.value) && expr.value.includes(fv)
    case 'regex': return cur !== undefined && cur !== null && typeof expr.value === 'string' && new RegExp(expr.value).test(String(cur))
    default: return false
  }
}

export function resolveNodes(definition: FlowDefinition, instance: Record<string, unknown>): FlowNode[] {
  if (definition.branches?.length) {
    for (const rule of definition.branches) {
      if (evaluateCondition(rule.condition, instance)) return rule.branch_nodes
    }
  }
  return definition.nodes
}

// ── 3. 审批人解析 ────────────────────────────────────────

/**
 * 按 roleName 解析审批人 → 统一调 member-resolution 公共服务。
 * manager / owner / supervisor（leave_supervise/swap_supervise）全走 resolveRoleApprovers。
 * trx 透传：FlowEngine 事务内建单时，member-resolution 查询须走同一连接。
 */
async function resolveByRole(roleName: string, teamId: number, trx?: unknown): Promise<number[] | null> {
  const result = await resolveRoleApprovers(teamId, roleName, { trx })
  return result.length ? result : null
}

/** `SELECT id FROM users` 裸行形状（rawQuery 元组 rows 侧为 unknown[]，消费处按查询断言） */
type IdRow = { id: number }

/** env_config 分支：从配置取 openid → 查 users.id；fallback_chain 里的 role 走 resolveByRole。 */
async function resolveByEnvConfig(envKey: string, teamId: number, fallbackChain: string[] | null, trx?: unknown): Promise<number[] | null> {
  // trx 自 resolveApprover 的 opts.trx（unknown 边界）流入：真实值只会是事务客户端或 db 全局连接，断言收敛形状
  const conn: RawQueryConn = (trx ?? db) as RawQueryConn
  const envVal = process.env[envKey]
  if (envVal && !envVal.includes('REPLACE_WITH')) {
    const [rows] = await conn.rawQuery('SELECT id FROM users WHERE openid = ? LIMIT 1', [envVal.trim()])
    const ids = rows as IdRow[]
    const first = ids[0]
    if (first) return [first.id]
  }
  if (fallbackChain) {
    for (const fb of fallbackChain) {
      if (fb.startsWith('global_config:')) {
        // 配置层统一入口（configGetFor）：走 canon 注册表 + 租户覆盖（tenant_configs）+ 5 分钟进程缓存。
        // 不得裸 `SELECT value FROM global_config`：会绕过注册表、租户覆盖与缓存。
        // 未注册 key / 无值 / 空串 ⇒ 不命中，继续下一条 fallback。
        // trx：configGetFor 不接受事务客户端（读默认连接，已提交态）。配置写入走 ConfigService
        // 独立连接且不在业务流程事务内，故此处不引入「同事务未提交配置」可见性回归；
        // 下面的 users 查询仍走调用点传入的 conn（事务内可见）。
        const cfgKey = fb.slice('global_config:'.length)
        const cfgVal = await configGetFor(cfgKey, teamId)
        const openid = cfgVal == null ? '' : String(cfgVal).trim()
        if (openid) {
          const [u] = await conn.rawQuery('SELECT id FROM users WHERE openid = ? LIMIT 1', [openid])
          const ids = u as IdRow[]
          const first = ids[0]
          if (first) return [first.id]
        }
      } else {
        const result = await resolveByRole(fb, teamId, trx)
        if (result?.length) return result
      }
    }
  }
  return null
}

/**
 * supervisor 分支（修复本体 bug）：
 * 1. 优先查 role:`${businessType}_supervise` 权限持有人（leave_supervise / swap_supervise）
 * 2. 没找到再 fallback fallback_chain 里的 role（owner / manager）
 *
  * 只走 fallback_chain 会跳过 supervisor 权限持有人查询，
  * 导致 approver_type='supervisor' 永远解析成 owner fallback。
  * 两种写法（supervisor 节点与 'role:xxx_supervise'）都须能正确解析。
 */
async function resolveBySupervisor(
  teamId: number, fallbackChain: string[] | null,
  trx?: unknown, businessType?: string,
): Promise<number[] | null> {
  // Step 1: 查 supervisor 权限持有人
  if (businessType) {
    const supervisorRole = `${businessType}_supervise`
    const result = await resolveByRole(supervisorRole, teamId, trx)
    if (result?.length) return result
  }
  // Step 2: fallback
  if (fallbackChain?.length) {
    for (const fb of fallbackChain) {
      const result = await resolveByRole(fb, teamId, trx)
      if (result?.length) return result
    }
  }
  return null
}

export interface ApproverResult { userId: number | null; autoApprove: boolean; resolvedBy: string }

export async function resolveApprover(
  node: FlowNode, instance: Record<string, unknown>, teamId: number, _actor: Actor,
  opts?: { selfSelectUserId?: number; skipAutoApprove?: boolean; trx?: unknown; businessType?: string },
): Promise<ApproverResult> {
  const trx = opts?.trx
  const businessType = opts?.businessType
  let result: number[] | null = null
  let resolvedBy = ''
  const t: string = node.approver_type

  if (t === 'role') { result = await resolveByRole(String(node.approver_value), teamId, trx); resolvedBy = `role:${node.approver_value}` }
  else if (t === 'env_config') { result = await resolveByEnvConfig(String(node.approver_value), teamId, node.fallback_chain ?? null, trx); resolvedBy = `env_config:${node.approver_value}` }
  else if (t === 'supervisor') { result = await resolveBySupervisor(teamId, node.fallback_chain ?? null, trx, businessType); resolvedBy = businessType ? `supervisor:${businessType}_supervise` : 'supervisor' }
  else if (t === 'form_field') { const fv = instance[node.approver_value as string]; result = fv ? [Number(fv)] : null; resolvedBy = `form_field:${node.approver_value}` }
  else if (t === 'user') { result = node.approver_value ? [Number(node.approver_value)] : null; resolvedBy = `user:${node.approver_value}` }
  else if (t === 'initiator') { result = instance.member_id ? [Number(instance.member_id)] : null; resolvedBy = 'initiator' }
  else if (t === 'self_select') { result = opts?.selfSelectUserId ? [opts.selfSelectUserId] : null; resolvedBy = 'self_select' }

  // fallback_chain 兜底
  if ((result == null || result.length === 0) && node.fallback_chain?.length) {
    for (const fb of node.fallback_chain) {
      if (fb.startsWith('global_config:')) continue
      if (['owner', 'manager', 'leave_supervise', 'swap_supervise'].includes(fb)) {
        const fbResult = await resolveByRole(fb, teamId, trx)
        if (fbResult?.length) { result = fbResult; resolvedBy += ` → fallback:${fb}`; break }
      }
    }
  }

  const userId = result && result.length > 0 ? (result[0] ?? null) : null

  // 自动通过（value_from 支持：team.owner_id=本店现任老板 / approver_id=当前节点审批人）
  // skipAutoApprove=true 时强制返回 false（退回重建用：退回=重走不跳级）
  let autoApprove = false
  if (!opts?.skipAutoApprove && node.auto_approve_when && userId != null) {
    const rule = node.auto_approve_when
    if (rule.value_from === 'team.owner_id') {
      // 判据单源＝成员表 active owner 行。多老板现实下「与单人建档人列做 eq」已不成立，
      // 该关键字语义归一为「field 指向的人是本店现任老板之一」。
      const candidate = Number(readInstanceField(instance, rule.field))
      autoApprove = Number.isFinite(candidate) ? await isTeamOwner(teamId, candidate, { trx }) : false
    } else {
      const expectedVal = rule.value_from === 'approver_id' ? userId : rule.value
      autoApprove = evaluateCondition({ field: rule.field, op: rule.op, value: expectedVal }, instance)
    }
  }

  return { userId, autoApprove, resolvedBy }
}

// ── 4. 构建审批任务 payload ──────────────────────────────

export async function buildApprovalTasks(
  definition: FlowDefinition, instance: Record<string, unknown>, teamId: number,
  opts?: { selfSelectUserId?: number; skipAutoApprove?: boolean; trx?: unknown; businessType?: string },
) {
  const nodes = resolveNodes(definition, instance)
  const results = await Promise.all(nodes.map((n: FlowNode) => resolveApprover(n, instance, teamId, { id: 0, openid: '' }, opts)))
  return nodes.map((node: FlowNode, idx: number) => {
    // results 由 Promise.all(nodes.map) 产出，与 nodes 等长且保序；异常缺项按「无审批人」兜底
    const r: ApproverResult = results[idx] ?? { userId: null, autoApprove: false, resolvedBy: '' }
    let status: string
    if (r.autoApprove) status = 'approved'
    else if (r.userId == null && node.skip_when_no_approver) status = 'skipped'
    else status = 'pending'
    return { nodeSeq: idx + 1, nodeKey: node.key, nodeName: node.name, approverId: r.userId, status }
  })
}

// ── 4.1 抄送节点（P2-3 ）────────────────────────
// 设计：definition 顶层新增可选 `cc_nodes`（与主链节点同构的子集，无审批流转语义）：
//   [ { key, name, approver_type, approver_value, fallback_chain } ]
// 建单时由各域在建完审批任务后调用 attachCcTasks 落库 approval_tasks（kind='cc'，
// status='cc'，nodeSeq 排在主链之后），审批中心查询只取 status='pending' 天然隔离抄送行。
// 解析失败（抄送人无法解析）静默跳过——抄送非必经，不应阻塞建单。
interface CcTask { nodeSeq: number; nodeKey: string; nodeName: string; approverId: number | null; status: string; kind: string }

export async function resolveCcTasks(
  definition: FlowDefinition, instance: Record<string, unknown>, teamId: number,
  opts?: { selfSelectUserId?: number; businessType?: string },
): Promise<CcTask[]> {
  const ccNodes = Array.isArray(definition?.cc_nodes) ? definition.cc_nodes : []
  if (!ccNodes.length) return []
  const baseSeq = Array.isArray(definition?.nodes) ? definition.nodes.length : 0
  const results = await Promise.all(ccNodes.map((n: FlowNode) =>
    resolveApprover(n, instance, teamId, { id: 0, openid: '' }, opts).catch(() => ({ userId: null, autoApprove: false, resolvedBy: '' })),
  ))
  const tasks: CcTask[] = []
  ccNodes.forEach((node: FlowNode, idx: number) => {
    // results 由 Promise.all(ccNodes.map) 产出，与 ccNodes 等长且保序
    const r = results[idx]
    if (!r || r.userId == null) return // 抄送人无法解析（或异常缺项）→ 跳过（不阻塞建单）
    tasks.push({
      nodeSeq: baseSeq + idx + 1,
      nodeKey: `cc:${node.key || idx + 1}`,
      nodeName: `📋 ${node.name || '抄送'}`,
      approverId: r.userId,
      status: 'cc',
      kind: 'cc',
    })
  })
  return tasks
}

/** 四域建单后统一挂载抄送任务（ApprovalTasks.create）。
 *  载荷必须 snake_case——ApprovalTasks 为自动生成 Model（属性名 = 列名 = snake_case）。 */
export async function attachCcTasks(params: {
  definition: FlowDefinition; instance: Record<string, unknown>; teamId: number;
  businessType: string; businessId: number;
  create: (payload: Record<string, unknown>, opts?: unknown) => Promise<unknown>;
  opts?: { selfSelectUserId?: number };
}): Promise<CcTask[]> {
  const ccTasks = await resolveCcTasks(params.definition, params.instance, params.teamId, params.opts)
  for (const t of ccTasks) {
    await params.create({
      team_id: params.teamId,
      business_type: params.businessType,
      business_id: params.businessId,
      node_seq: t.nodeSeq, node_key: t.nodeKey, node_name: t.nodeName,
      approver_id: t.approverId, status: t.status,
      comment: null, review_at: null, transferred_to: null, kind: t.kind,
    })
  }
  return ccTasks
}

/** 四域建单接线（P2-3）：按 businessType+teamId 读真实流程定义，若有 cc_nodes 则落库抄送任务。
 *  抄送是增值能力——解析/落库任何异常都静默返回 []，绝不阻塞建单主流程。 */
export async function attachCcTasksByBusiness(params: {
  businessType: string; teamId: number; businessId: number;
  instance: Record<string, unknown>;
  create: (payload: Record<string, unknown>, opts?: unknown) => Promise<unknown>;
}): Promise<CcTask[]> {
  try {
    const flow = await resolveFlow(params.businessType, params.teamId)
    if (!flow || !Array.isArray(flow.definition?.cc_nodes) || flow.definition.cc_nodes.length === 0) return []
    return await attachCcTasks({
      definition: flow.definition,
      instance: params.instance,
      teamId: params.teamId,
      businessType: params.businessType,
      businessId: params.businessId,
      create: params.create,
    })
  } catch {
    return []
  }
}

// ── 4.2 主链一键建单（Phase 统一）────────────────
/** 主链审批节点一键建单：resolveFlow → buildApprovalTasks → 落库 approval_tasks。
 *  事务外调用（不传 trx）或事务内调用（传 trx）均支持——rebuildApprovalChainTrx 场景复用。
 *  ⚠️ 主链是必经环节，异常会向上传播触发事务回滚（与 attachCcTasksByBusiness 的"失败静默"不同）。
 *  唯一静默情况：null 流程定义（未配置）或 nodes 为空 → 返回 []（零审批节点也合法）。 */
export async function attachApprovalChainByBusiness(params: {
  businessType: string; teamId: number; businessId: number;
  instance: Record<string, unknown>;
  create: (payload: Record<string, unknown>, opts?: unknown) => Promise<unknown>;
  trx?: DbTrx;
  opts?: { selfSelectUserId?: number; skipAutoApprove?: boolean };
}): Promise<ApprovalTasks[]> {
  const flow = await resolveFlow(params.businessType, params.teamId, params.trx)
  if (!flow || !Array.isArray(flow.definition?.nodes) || flow.definition.nodes.length === 0) return []
  const built = await buildApprovalTasks(flow.definition, params.instance, params.teamId, { ...params.opts, trx: params.trx, businessType: params.businessType })
  const created: ApprovalTasks[] = []
  for (const t of built) {
    const payload = {
      team_id: params.teamId,
      business_type: params.businessType,
      business_id: params.businessId,
      node_seq: t.nodeSeq,
      node_key: t.nodeKey,
      node_name: t.nodeName,
      approver_id: t.approverId,
      status: t.status,
      comment: null,
      review_at: null,
      transferred_to: null,
      kind: 'approval' as const,
    }
    const opts = params.trx ? { client: params.trx } : undefined
    // create 回调在声明处收敛为 unknown；仓内全部调用点均绑 ApprovalTasks.create，消费处收窄为模型形状
    const createdRow = (await params.create(payload, opts)) as ApprovalTasks
    created.push(createdRow)
  }
  return created
}

// ── 5. 推进审批链（update approval_tasks） ────────────────

/** 审批推进返回值。调用方（各域 DomainService）据此决定后续领域后处理。 */
export interface AdvanceChainResult {
  /** 链是否终态——是则 DomainService 执行 onApprovalCompleted */
  allDone: boolean
  /** 当前处理的节点 node_seq */
  currentSeq: number | null
  /** 下一个 pending 节点 node_seq（若未结束）；null=已终态 */
  nextSeq: number | null
  /** 链终态（仅 allDone=true 时有效）：approved / rejected */
  finalStatus: 'approved' | 'rejected' | null
  /** 是否触发了 siblings 收敛（同 node_seq 或签场景） */
  siblingsDone: number
}

/** 推进审批链核心函数：更新当前 pending 节点 + 收敛同节点 siblings + 判链终止 + 推进下一个节点。
 *  事务内调用（传 trx）或事务外调用均支持——DomainService 负责决定事务边界。
 *
 *  ⚠️ 本函数不做权限校验——调用方必须先查 task（校验 approver_id / status / current_node_id 匹配）。
 *  用法：调用方 → 查 task + 校验 → advanceChain(trx) → 根据返回值做 DomainService.onApprovalCompleted/onApprovalAdvanced。
 */
export async function advanceChain(params: {
  businessType: string; businessId: number; teamId: number;
  taskId: number;
  approve: boolean;
  comment?: string;
  trx?: DbTrx;
}): Promise<AdvanceChainResult> {
  const q = params.trx ? ApprovalTasks.query({ client: params.trx }) : ApprovalTasks.query()
  // review_at 经 query builder 直写 datetime 列（不经 Lucid prepare 归一化）。
  // 禁传 Date 对象：mysql2 按进程本地时区序列化，TZ≠+8 的环境会静默偏移 8 小时——
  // 一律用 util.now() 东八区字符串（PITFALLS  全量扫描，报告 §3）
  const now = east8Now()

  // 读链：事务内必须 FOR UPDATE 行锁。无锁时并发双审批两侧都读到 pending 旧快照，
  // 调用方的抢占守卫（allDone && !finalStatus）与终态 status 谓词全部被穿透，
  // 表现为「已通过单被静默翻转」「假期额度双扣」（审计 N-04/N-07）。
  // 锁读返回最新已提交版本，后到者阻塞至前者提交后看到非 pending → 守卫生效。
  const chainRead = q
    .where('business_type', params.businessType)
    .where('business_id', params.businessId)
    .where('team_id', params.teamId)
    .orderBy('node_seq', 'asc')
  const tasks = await (params.trx ? chainRead.forUpdate() : chainRead)
  const current = tasks.find((t) => t.id === params.taskId)
  if (!current || current.status !== 'pending') {
    return { allDone: true, currentSeq: null, nextSeq: null, finalStatus: null, siblingsDone: 0 }
  }

  const currentStatus = params.approve ? 'approved' as const : 'rejected' as const
  const updatePayload = { status: currentStatus, comment: params.comment ?? null, review_at: now }

  // 1. 更新当前节点
  await (params.trx ? ApprovalTasks.query({ client: params.trx }) : ApprovalTasks.query())
    .where('id', current.id).update(updatePayload)

  let siblingsDone = 0
  if (params.approve) {
    // 2. 同 node_seq 其余 pending 收敛为 done（或签：一人通过即全节点通过）
    const siblings = tasks.filter(
      (t) => t.node_seq === current.node_seq && t.status === 'pending' && t.id !== current.id,
    )
    if (siblings.length) {
      const ids = siblings.map((s) => s.id)
      await (params.trx ? ApprovalTasks.query({ client: params.trx }) : ApprovalTasks.query())
        .whereIn('id', ids).update({ status: 'done' })
      siblingsDone = siblings.length
    }
  } else {
    // 驳回：整条链终止——剩余 pending 也置 rejected
    const restPending = tasks.filter((t) => t.status === 'pending' && t.id !== current.id)
    if (restPending.length) {
      const ids = restPending.map((s) => s.id)
      await (params.trx ? ApprovalTasks.query({ client: params.trx }) : ApprovalTasks.query())
        .whereIn('id', ids).update({ status: 'rejected', comment: params.comment ?? null, review_at: now })
    }
    return {
      allDone: true, currentSeq: current.node_seq, nextSeq: null,
      finalStatus: 'rejected', siblingsDone: 0,
    }
  }

  // 3. 通过：找下一个 pending
  let nextTask: ApprovalTasks | null = null
  for (const t of tasks) {
    if (t.node_seq <= current.node_seq) continue
    if (t.status === 'pending') { nextTask = t; break }
  }

  return {
    allDone: !nextTask,
    currentSeq: current.node_seq,
    nextSeq: nextTask?.node_seq ?? null,
    finalStatus: !nextTask ? 'approved' : null,
    siblingsDone,
  }
}

// ── 6. 重建审批链（退回/撤回后） ─────────────────────────

/** 清链 + 重建。支持事务内调用。
 *  参数：businessType + businessId + teamId + definition(resolveFlow 返回) + instance + 可选 trx
 *  流程：现有 approval task 置 done（cc/withdraw 行不动）→ buildApprovalTasks → 批量 CREATE 新节点
 */
export async function rebuildApprovalChain(params: {
  businessType: string; businessId: number; teamId: number;
  definition: FlowDefinition; instance: Record<string, unknown>;
  opts?: { selfSelectUserId?: number; skipAutoApprove?: boolean };
  trx?: DbTrx;
}): Promise<ApprovalTasks[]> {
  const { businessType, businessId, teamId, definition, instance, opts, trx } = params

  // 无外层事务时自建事务：清旧链与重建新链同一原子，避免中间态被审批推进读到。
  if (!trx) {
    return ApprovalTasks.transaction(async (client) =>
      rebuildApprovalChain({ ...params, trx: client }))
  }

  // 现有 task 全部置 done
  // 判据必须是**排除式**（只跳 cc），不能写成 kind='approval' 等值：
  // 本列值域按 canon 是 approval / withdraw / reopen / cc，而存量里存在「建单未显式写 kind」的行
  // ——它们落到的是列默认值「审批处理」（不回填存量行），
  // 等值口径会把这类行与 NULL 行永久漏在 pending。
  // cc（抄送）行不属于审批链节点，无过滤时被一并改 done 且不重建 → 抄送语义永久丢失。
  const oldUpdate = trx ? ApprovalTasks.query({ client: trx }) : ApprovalTasks.query()
  await oldUpdate.where('business_type', businessType).where('business_id', businessId)
    .where((q) => q.whereNull('kind').orWhere('kind', '<>', 'cc'))
    .update({ status: 'done' })

  // 重建（透传 businessType 给 resolveApprover，让 supervisor 类型节点正确解析）
  const payloads = await buildApprovalTasks(definition, instance, teamId, { ...opts, businessType })
  const created: ApprovalTasks[] = []
  for (const p of payloads) {
    const task = await ApprovalTasks.create({
      team_id: teamId, business_type: businessType, business_id: businessId,
      node_seq: p.nodeSeq, node_key: p.nodeKey, node_name: p.nodeName,
      approver_id: p.approverId, status: p.status,
      comment: null, review_at: null, transferred_to: null, kind: 'approval',
    }, trx ? { client: trx } : undefined)
    created.push(task)
  }
  return created
}
