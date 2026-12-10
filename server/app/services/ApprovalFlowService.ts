// ApprovalFlowService.ts — 审批流程管理业务逻辑
// admin-only：owner 或有 approval.flow_manage 权限
// 原 ApprovalFlowsController 349 行全部下沉至此；Controller 仅做参数提取 + response 包装
import ApprovalFlows from '../models/ApprovalFlows.js'
import ApprovalFlowVersions from '../models/ApprovalFlowVersions.js'
import Teams from '../models/Teams.js'
import db from '@adonisjs/lucid/services/db'
import { normalizeDateTime } from '@app/common'
import { DateTime } from 'luxon'
import { resolveApprover, resolveNodes, FlowDefinition, FlowNode, CONDITION_OPS, APPROVER_TYPES, VALUE_TYPES } from './lib/FlowEngine.js'
import { getMessage } from './lib/safe-error.js'
import { now as nowStr } from './util.js'
import { assertUpdated, optimisticLock } from './lib/concurrent-write-guard.js'
import { isAnyTeamOwner, isTeamOwner } from './lib/owner-guard.js'
import { sessionActorMemberRows } from './lib/member-identity.js'
import type { SessionActor } from './lib/member-identity.js'
import { permContainsPredicate } from './lib/grant-rows.js'
import { ApprovalFlowTransformer, ApprovalFlowVersionTransformer } from '../transformers/approval-flow.js'
import type { ApprovalFlowDetailDTO } from '../transformers/approval-flow.js'
import type { RawRow, WriteResult } from './lib/query-rows.js'
import { CAP } from './lib/limits.js'

// ── 共享类型 ──
/** FlowEngine 的解析契约（`resolveApprover` 的 actor 形），语义与本文件的判据 actor 无关。 */
export type Actor = { id: number; openid: string }

/**
 * 本域**权限判据**的操作人入参——会话 actor（`ctx.auth_user` 原样传），禁退化成裸 `auth_user.id`。
 *
 * 为什么不是 `number`：`ctx.auth_user` 的 `.id` 按会话来源分属 users.id /
 * platform_admins.id / members.id 三个空间，只有 **openid** 是跨域稳定锚。
  * 把 users.id 当 members.id 用，会取到同号的别人的成员行——该人若是 active 老板，
  * 非老板即获得审批流读写权（越权风险）。故本形只给 `{ id, openid }`：
 * 判据一律走 `sessionActorMemberRows(actor)` 按 openid 取行，缺 openid 即无权（fail-closed）。
 * `id` 仅用于审计列的落库值（`updated_by` / `created_by`），与判据无关。
 */
export type FlowActor = SessionActor

/** FlowActor → 判据用身份锚；缺 openid 返回 null（禁按 id 猜，fail-closed）。 */
function flowSeatOf(actor: FlowActor | null | undefined): SessionActor | null {
  const openid = actor?.openid == null ? '' : String(actor.openid).trim()
  if (!openid) return null
  const id = Number(actor?.id ?? 0)
  return { id: Number.isFinite(id) && id > 0 ? id : null, openid }
}

/** FlowActor → 审计列取值（`updated_by` / `created_by` 沿用调用方给的 id，语义不变）。 */
function actorIdOf(actor: FlowActor | null | undefined): number {
  const id = Number(actor?.id ?? 0)
  return Number.isFinite(id) && id > 0 ? id : 0
}

type DbTrx = Awaited<ReturnType<typeof db.transaction>>

/**
 * 店铺流程写入串行化锁（AUD2-P0-3 批 2）——锚点是 **teams 行**。
 *
  * 与 `schedule-write.ts::lockTeamForScheduleWrite` 同款范式，理由在同一族：
 * `createCustomFlow` 是「幂等读 → INSERT」，两读之间无互斥。本表**已有**唯一索引
 * `uk_active_per_team`（`business_type + team_id + is_active`，见 canon 与 init 迁移），
 * 所以并发双插不会真的落两行——后到者撞键，而 raw INSERT 的报错一路冒到 Controller，
 * 前端收到的是 **500**（生产文案收敛为「服务内部错误」，裸 SQL 只在 dev/test 回显），不是幂等成功。
 * 补行锁的意义是「撞键不再可达 +
 * 后到者读到前者已提交的行并按『已存在』返回」；唯一索引继续作最后一道兜底，不替换锁。
 */
async function lockTeamForFlowWrite(trx: DbTrx, teamId: number): Promise<void> {
  await Teams.query({ client: trx }).where('id', teamId).forUpdate().first()
}

// ── 内部辅助函数 ────────────────────────────────────────────

/**
 * 是否有权限管理审批流程（owner，或身份行所带角色含 `approval.flow_manage`）。
 *
  * 【身份域】入参是**会话 actor**（openid 锚），不是裸 `auth_user.id`。
  * 把 `auth_user.id` 当 `members.id` 用（owner 腿与角色腿两处）会撞号，
 * 而 `auth_user.id` 按会话来源分属 users.id / platform_admins.id 空间——
  * 非老板即获得读写权（越权风险）。统一先按 openid 取在册身份行，owner 腿与角色腿共用同一批行，
  * 不得额外发「按 members.id 取 role_id」的越权 SQL。
 */
async function canManageFlow(actor: FlowActor | null | undefined, teamId?: number): Promise<boolean> {
  const seat = flowSeatOf(actor)
  // 缺 openid ⇒ 没有可锚定的租户身份，一律无权。禁按 id 猜：猜本身就是越权入口。
  if (!seat) return false
  // 先查 owner（租户内，再全局任一 active 店）
  if (teamId && await isTeamOwner(teamId, seat)) return true
  if (await isAnyTeamOwner(seat)) return true
  // 角色权限：角色长在成员行上，该人的在册身份行带的 role_id 就是权限来源
  const memberRows = await sessionActorMemberRows(seat)
  const roleIds = memberRows
    .filter((row) => row.status === 'active')
    .map((row) => row.role_id)
  if (!roleIds.length) return false
  const [roles] = await db.rawQuery(
    // 谓词单源＝services/lib/grant-rows.ts::permContainsPredicate（TEXT 列上的脏 JSON 会让
    // 裸 JSON_CONTAINS 抛 3141，把全库每一笔权限查询打成 500）
    `SELECT id FROM roles WHERE id IN (?) AND ${permContainsPredicate("JSON_QUOTE('approval.flow_manage')")}`,
    [roleIds],
  )
  return (roles as RawRow[]).length > 0
}

/** 版本历史快照：变更前把当前状态写入 approval_flow_versions */
async function snapshotFlow(row: ApprovalFlows, actorId: number, trx?: unknown): Promise<void> {
  const now = DateTime.now()
  const client = trx ? { client: trx as never } : {}
  await ApprovalFlowVersions.create({
    flow_id: row.id,
    team_id: row.team_id,
    business_type: row.business_type,
    name: row.name,
    version: row.version,
    definition: row.definition,
    created_by: actorId,
    created_at: now.toISO(),
  }, client)
}

/** 前端编辑器契约：把 definition TEXT 解析为对象（Model 无 parsedDefinition getter，内联解析）
 *  出网走 transformers/approval-flow.ts 显式白名单，键集 = serialize 全 11 列 + parsedDefinition；
 *  契约真相 = wire.ts::ApprovalFlowRowDTO。 */
function withParsedDefinition(row: ApprovalFlows): ApprovalFlowDetailDTO {
  return ApprovalFlowTransformer.detail(row)
}

function validateNode(node: FlowNode, prefix: string): string | null {
  if (!node || typeof node !== 'object') return `${prefix}: 节点必须是对象`
  if (typeof node.key !== 'string' || !node.key.trim()) return `${prefix}: key（节点内部标识）必填`
  if (typeof node.name !== 'string' || !node.name.trim()) return `${prefix}: name（节点名称）必填`
  if (!APPROVER_TYPES.includes(node.approver_type)) {
    return `${prefix}: approver_type 非法（${String(node.approver_type)}），允许：${APPROVER_TYPES.join('/')}`
  }
  if ((VALUE_TYPES as readonly string[]).includes(node.approver_type) && node.approver_value == null) {
    return `${prefix}: approver_type=${node.approver_type} 时 approver_value 必填`
  }
  if (node.auto_approve_when != null) {
    const a = node.auto_approve_when
    if (!a || typeof a !== 'object') return `${prefix}: auto_approve_when 必须是对象`
    if (typeof a.field !== 'string' || !a.field) return `${prefix}: auto_approve_when.field 必填`
    if (!CONDITION_OPS.includes(a.op)) {
      return `${prefix}: auto_approve_when.op 非法（${String(a.op)}），允许：${CONDITION_OPS.join('/')}`
    }
    if (a.value === undefined && !a.value_from) return `${prefix}: auto_approve_when.value 或 value_from 必填`
  }
  return null
}

function validateFlowDefinition(def: FlowDefinition, businessType?: string): string | null {
  if (!def || typeof def !== 'object') return 'definition 必须是对象'
  if (!Array.isArray(def.nodes) || !def.nodes.length) return 'nodes 必须为非空数组'
  // N-23 fail-closed：expense 审批执行侧（reviewExpense）按单节点链实现，多级配置必卡死，
  if (businessType === 'expense') {
    if (def.nodes.length !== 1) return 'expense 报销链仅老板单节点审批，nodes 必须恰好 1 个'
    if (def.branches !== undefined && def.branches.length > 0) return 'expense 报销链不允许 branches（条件分支会替换为多节点链导致审批卡死）'
  }
  for (const [i, node] of def.nodes.entries()) {
    const e = validateNode(node, `nodes[${i}]`)
    if (e) return e
  }
  if (def.cc_nodes !== undefined) {
    // P2-3 抄送节点：与主链节点同构（无审批流转语义），走同一 validateNode 白名单
    if (!Array.isArray(def.cc_nodes)) return 'cc_nodes 必须是数组'
    for (const [i, node] of def.cc_nodes.entries()) {
      const e = validateNode(node, `cc_nodes[${i}]`)
      if (e) return e
    }
  }
  if (def.branches !== undefined) {
    if (!Array.isArray(def.branches)) return 'branches 必须是数组'
    for (let i = 0; i < def.branches.length; i++) {
      const b = def.branches[i]
      if (!b || typeof b !== 'object') return `branches[${i}]: 分支必须是对象`
      const c = b.condition
      if (!c || typeof c !== 'object') return `branches[${i}]: condition（条件表达式）必填`
      if (typeof c.field !== 'string' || !c.field) return `branches[${i}]: condition.field 必填`
      if (!CONDITION_OPS.includes(c.op)) {
        return `branches[${i}]: condition.op 非法（${String(c.op)}），允许：${CONDITION_OPS.join('/')}`
      }
      if (c.value === undefined) return `branches[${i}]: condition.value 必填`
      if (!Array.isArray(b.branch_nodes) || !b.branch_nodes.length) {
        return `branches[${i}]: branch_nodes 必须为非空数组（命中分支时替换主链）`
      }
      for (const [j, node] of b.branch_nodes.entries()) {
        const e = validateNode(node, `branches[${i}].branch_nodes[${j}]`)
        if (e) return e
      }
    }
  }
  return null
}

// ── 业务方法 ──────────────────────────────────────────────

/** list — 获取所有 Flow Definition（全局默认 + 店铺自定义） */
export async function listFlows(actor: FlowActor, teamId?: number) {
  const isOwner = await canManageFlow(actor, teamId)
  if (!isOwner) return { code: 403, msg: '无权管理审批流程' }

  let query = ApprovalFlows.query()
  if (teamId != null) query = query.where(q => q.where('team_id', teamId).orWhereNull('team_id'))
  const rows = await query.orderBy('business_type').orderBy('team_id').exec()
  // 批I·裸模型出网收口：原 `data: rows` 直返模型行数组 → Transformer 显式白名单
  //（ApprovalFlowRowDTO 11 列，list 行不带 parsedDefinition 键——前端自回退解析 definition，键集逐字不变）
  return { code: 0, msg: 'ok', data: ApprovalFlowTransformer.collection(rows) }
}

/** show — 单条（含 parsedDefinition） */
export async function showFlow(actor: FlowActor, flowId: number) {
  const row = await ApprovalFlows.find(flowId)
  if (!row) return { code: 404, msg: '流程不存在' }
  const isOwner = await canManageFlow(actor, row.team_id ?? undefined)
  if (!isOwner) return { code: 403, msg: '无权查看' }
  return { code: 0, msg: 'ok', data: withParsedDefinition(row) }
}

/** update — 更新 definition JSON；变更前自动留版本快照（事务原子） */
export async function updateFlow(actor: FlowActor, flowId: number, definition: FlowDefinition) {
  if (!definition || typeof definition !== 'object') {
    return { code: 400, msg: 'definition 必须是对象' }
  }
  // JSON 合法性校验
  const defStr = JSON.stringify(definition)
  try { JSON.parse(defStr) } catch {
    return { code: 400, msg: 'definition JSON 格式非法' }
  }

  const row = await ApprovalFlows.find(flowId)
  if (!row) return { code: 404, msg: '流程不存在' }
  const isOwner = await canManageFlow(actor, row.team_id ?? undefined)
  if (!isOwner) return { code: 403, msg: '无权修改' }

  // P0-2：语义校验（结构 + 枚举白名单对齐引擎）；域相关约束（如 expense 单节点）
  // 依赖 row.business_type，故须在定位行之后执行。
  const vErr = validateFlowDefinition(definition, row.business_type)
  if (vErr) return { code: 400, msg: `流程定义校验失败：${vErr}` }

  // 变更前快照 + 覆写 + bump — 事务原子
  // 乐观锁基准是本次读到的版本：model.save() 只按主键定位，两次并发编辑会各自
  // 基于同一份旧定义互相覆盖，故改用带 version 条件的条件更新并校验命中行数。
  const prevVersion = row.version
  await db.transaction(async (trx) => {
    await snapshotFlow(row, actorIdOf(actor), trx)
    await assertUpdated(
      await optimisticLock(ApprovalFlows.query({ client: trx }).where('id', flowId), prevVersion).update({
        definition: defStr,
        updated_by: actorIdOf(actor),
        // query builder 不走 Lucid prepare 归一化，必须写 util.now() 的东八区字符串，
        // 否则 'Z' 结尾的 UTC 值会触发严格模式报错或时区偏移。
        updated_at: nowStr(),
        version: prevVersion + 1,
      }),
      '审批流程已被他人修改，请刷新后重试'
    )
  })

  const fresh = await ApprovalFlows.find(flowId)
  return { code: 0, msg: 'ok', data: withParsedDefinition(fresh ?? row) }
}

/** preview — 流程模拟（沙盒，不落库）
 *  按 mock_form 实例跑 resolveNodes（分支求值）→ 逐节点 resolveApprover，
 *  返回命中的节点链路与各节点审批人/是否自动通过。 */
export async function previewFlow(actor: FlowActor, flowId: number, teamId: number | undefined, mockForm: unknown) {
  const row = await ApprovalFlows.find(flowId)
  if (!row) return { code: 404, msg: '流程不存在' }
  const isOwner = await canManageFlow(actor, row.team_id ?? teamId)
  if (!isOwner) return { code: 403, msg: '无权查看' }

  let def: FlowDefinition
  try { def = JSON.parse(row.definition) } catch {
    return { code: 400, msg: '流程定义非法' }
  }
  const instance: Record<string, unknown> = mockForm && typeof mockForm === 'object' ? (mockForm as Record<string, unknown>) : {}
  const scopeTeamId = row.team_id ?? teamId
  if (scopeTeamId == null) return { code: 400, msg: '全局流程需传入 team_id 以解析审批人' }

  // FlowEngine 的解析契约仍收 `{ id, openid }`：这里按本次会话 actor 派生（openid 是同一枚，
  // id 保留调用方的值）。`resolveApprover` 当前不使用该形参，改动不影响模拟结果。
  const seat = flowSeatOf(actor)
  const engineActor: Actor = { id: actorIdOf(actor), openid: seat?.openid ?? '' }
  const nodes = resolveNodes(def, instance)
  const steps: Record<string, unknown>[] = []
  for (const node of nodes) {
    try {
      const r = await resolveApprover(node, instance, scopeTeamId, engineActor)
      steps.push({
        node_key: node.key,
        node_name: node.name,
        approver_type: node.approver_type,
        approver_user_id: r.userId,
        auto_approve: r.autoApprove,
        resolved_by: r.resolvedBy || null,
      })
    } catch (e: unknown) {
      steps.push({ node_key: node.key, node_name: node.name, approver_type: node.approver_type, error: getMessage(e) })
    }
  }
  // P2-3：抄送节点沙盒解析（不落库）
  const ccSteps: Record<string, unknown>[] = []
  if (Array.isArray(def.cc_nodes)) {
    for (const node of def.cc_nodes) {
      try {
        const r = await resolveApprover(node, instance, scopeTeamId, engineActor)
        ccSteps.push({
          node_key: node.key, node_name: node.name,
          approver_type: node.approver_type,
          approver_user_id: r.userId,
          resolved_by: r.resolvedBy || null,
        })
      } catch (e: unknown) {
        ccSteps.push({ node_key: node.key, node_name: node.name, approver_type: node.approver_type, error: getMessage(e) })
      }
    }
  }
  return { code: 0, msg: 'ok', data: { node_count: nodes.length, steps, cc_steps: ccSteps } }
}

/** history — 版本历史列表（倒序） */
export async function historyFlow(actor: FlowActor, flowId: number) {
  const row = await ApprovalFlows.find(flowId)
  if (!row) return { code: 404, msg: '流程不存在' }
  const isOwner = await canManageFlow(actor, row.team_id ?? undefined)
  if (!isOwner) return { code: 403, msg: '无权查看' }
  const versions = await ApprovalFlowVersions.query()
    .where('flow_id', flowId)
    .orderBy('version', 'desc').orderBy('id', 'desc')
    .limit(CAP.FLOW_LIST)
  // versions 走 ApprovalFlowVersionTransformer（5 键白名单）
  return { code: 0, msg: 'ok', data: ApprovalFlowVersionTransformer.collection(versions) }
}

/** rollback — 回滚到指定历史版本（快照当前 → 覆写 → bump，事务原子） */
export async function rollbackFlow(actor: FlowActor, flowId: number, versionId: number) {
  const row = await ApprovalFlows.find(flowId)
  if (!row) return { code: 404, msg: '流程不存在' }
  const isOwner = await canManageFlow(actor, row.team_id ?? undefined)
  if (!isOwner) return { code: 403, msg: '无权操作' }

  const v = await ApprovalFlowVersions.find(versionId)
  if (!v || v.flow_id !== row.id) return { code: 404, msg: '历史版本不存在' }

  let defObj: FlowDefinition
  try { defObj = JSON.parse(v.definition) } catch {
    return { code: 400, msg: '历史版本 definition 非法' }
  }
  const vErr = validateFlowDefinition(defObj, row.business_type)
  if (vErr) return { code: 400, msg: `历史版本校验失败：${vErr}` }

  // 回滚同样以本次读到的版本为基准，避免并发的回滚与编辑互相覆盖。
  const prevVersion = row.version
  await db.transaction(async (trx) => {
    await snapshotFlow(row, actorIdOf(actor), trx)
    await assertUpdated(
      await optimisticLock(ApprovalFlows.query({ client: trx }).where('id', flowId), prevVersion).update({
        definition: v.definition,
        name: v.name,
        updated_by: actorIdOf(actor),
        // query builder 不走 Lucid prepare 归一化，必须写 util.now() 的东八区字符串，
        // 否则 'Z' 结尾的 UTC 值会触发严格模式报错或时区偏移。
        updated_at: nowStr(),
        version: prevVersion + 1,
      }),
      '审批流程已被他人修改，请刷新后重试'
    )
  })

  const fresh = await ApprovalFlows.find(flowId)
  return { code: 0, msg: 'ok', data: withParsedDefinition(fresh ?? row) }
}

/** createCustom — 创建店铺自定义流程（基于全局默认 copy；本店有已回退的旧行时复活复用，不插第二条）
  *  四个出口（pre / existing / revived / created）走 `ApprovalFlowTransformer.item()`＝
 *  `ApprovalFlowTransformer.item()`＝approval_flow.create_custom 的 ②b 全列镜像面自此真收口
 *  （出网键集＝白名单 7 键，与 approval_flow.list 同形；admin 侧本就不读该响应体，创建后重拉 list）。 */
export async function createCustomFlow(actor: FlowActor, teamId: number, businessType: string) {
  // 入参缺失必须 400 而非 404/500。
  //   `Number(undefined)=NaN` 是 falsy，team_id 缺失能被 `!teamId` 拦住；但
  //   `String(undefined)='undefined'` 是 **truthy**，business_type 缺失会绕过本判断，
  //   拿着字面量 'undefined' 去查全局默认 → 返回 404「全局默认流程不存在」，语义错误。
  //   故 businessType 额外按 'undefined'/空串兜底（Controller 侧也用 `?? ''`）。
  if (!teamId || !businessType || businessType === 'undefined') {
    return { code: 400, msg: 'team_id + business_type 必填' }
  }
  const isOwner = await canManageFlow(actor, teamId)
  if (!isOwner) return { code: 403, msg: '无权创建' }
  // 审计列（created_by / updated_by / 版本快照 created_by）沿用调用方给的 id，语义不变
  const actorId = actorIdOf(actor)

  // 幂等：已有 active 的店铺自定义 → 返回它（无锁快路径，命中即不必排队拿锁；
  // 也保住「全局默认已被停用、但本店自定义仍在」时按已存在返回的原语义）
  const pre = await ApprovalFlows.query()
    .where('team_id', teamId).where('business_type', businessType).where('is_active', true).first()
  if (pre) return { code: 0, msg: '已存在', data: ApprovalFlowTransformer.item(pre) }

  // 从全局默认 copy（只读预检放事务外：不存在要 404 快速返回，不该在持锁期间查）
  const global = await ApprovalFlows.query()
    .whereNull('team_id').where('business_type', businessType).where('is_active', true).first()
  if (!global) return { code: 404, msg: '全局默认流程不存在' }

  // 东八墙钟裸串（normalizeDateTime(util.now())）：raw 查询**不走模型的 prepare 钩子**，
  // 直接塞 `new Date()` 会让 mysql2 按连接时区格式化、塞 `util.now()` 的 `...+08:00` 也会被
  // MySQL 按会话时区再换算 → 会话 TZ≠东八时 created_at/updated_at 整体偏移（同族风险）。
  const now = normalizeDateTime(nowStr()) as string

  return await db.transaction(async (trx) => {
    await lockTeamForFlowWrite(trx, teamId)

    // 锁内复检幂等（锁等待期间前者可能已提交同一条）
    const existing = await ApprovalFlows.query({ client: trx })
      .where('team_id', teamId).where('business_type', businessType).where('is_active', true).first()
    if (existing) return { code: 0, msg: '已存在', data: ApprovalFlowTransformer.item(existing) }

    // 命中已回退的旧行 → **复活**，绝不插新行。唯一索引 `uk_active_per_team` 的键含
    // `is_active`，同店同类型只容一行 inactive：插第二条后再回退必撞键 → 该操作在生产上直接 500。
    // 复活内容＝等同全新自定义（重取全局当前 definition/name），不是把 is_active 翻回来——
    // 翻回会让本店停在回退期间已被总部改过的过期流程。
    const retired = await ApprovalFlows.query({ client: trx })
      .where('team_id', teamId).where('business_type', businessType).where('is_active', false).first()
    if (retired) {
      const prevVersion = retired.version
      await snapshotFlow(retired, actorId, trx)
      await assertUpdated(
        await optimisticLock(ApprovalFlows.query({ client: trx }).where('id', retired.id), prevVersion).update({
          is_active: true,
          name: `${global.name}（店铺自定义）`,
          definition: global.definition,
          updated_by: actorId,
          // 同 reset/update：query builder 不走 Lucid prepare 归一化，一律 util.now() 东八区裸串
          updated_at: nowStr(),
          version: prevVersion + 1,
        }),
        '审批流程已被他人修改，请刷新后重试'
      )
      const revived = await ApprovalFlows.query({ client: trx }).where('id', retired.id).first()
      return { code: 0, msg: 'ok', data: revived ? ApprovalFlowTransformer.item(revived) : null }
    }

    const [rows] = await trx.rawQuery(
      `INSERT INTO approval_flows (team_id, business_type, name, version, is_active, definition, created_by, updated_by, created_at, updated_at)
       VALUES (?, ?, ?, 1, 1, ?, ?, ?, ?, ?)`,
      [teamId, businessType, `${global.name}（店铺自定义）`, global.definition, actorId, actorId, now, now],
    )
    const newId = (rows as WriteResult).insertId
    // 必须走同一 client：本事务内刚插的行对其他连接不可见，Model.find 会读到 null
    const created = await ApprovalFlows.query({ client: trx }).where('id', newId).first()
    return { code: 0, msg: 'ok', data: created ? ApprovalFlowTransformer.item(created) : null }
  })
}

/** resetToGlobal — 店铺自定义流程失效，回退到全局默认 */
export async function resetFlowToGlobal(actor: FlowActor, flowId: number) {
  const row = await ApprovalFlows.find(flowId)
  if (!row || !row.team_id) return { code: 400, msg: '非店铺自定义流程' }
  const isOwner = await canManageFlow(actor, row.team_id)
  if (!isOwner) return { code: 403, msg: '无权操作' }

  // 回退是一次**变更**，与 update/rollback 同链：变更前快照 + version 递增 + 乐观锁条件。
  // 裸 save() 不留 approval_flow_versions 快照也不 bump version → 本域审计链在
  // is_active 上断裂（谁在何时把店流程退回全局无从追溯），且 version 基准失真让后续
  // update/rollback 的乐观锁形同虚设。
  const prevVersion = row.version
  await db.transaction(async (trx) => {
    await snapshotFlow(row, actorIdOf(actor), trx)
    await assertUpdated(
      await optimisticLock(ApprovalFlows.query({ client: trx }).where('id', flowId), prevVersion).update({
        is_active: false,
        updated_by: actorIdOf(actor),
        // query builder 不走 Lucid prepare 归一化，必须写 util.now() 的东八区字符串，
        // 否则 'Z' 结尾的 UTC 值会触发严格模式报错或时区偏移。
        updated_at: nowStr(),
        version: prevVersion + 1,
      }),
      '审批流程已被他人修改，请刷新后重试'
    )
  })
  return { code: 0, msg: 'ok' }
}
