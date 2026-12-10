// transformers/task-row.ts — TaskInstances 裸模型 serialize 面 → 显式白名单（已接线＋已裁列）
//
// 服务对象 = `task.escalate.list`
//   （controllers/TasksController.ts `escalateList` → `data: { escalated: TaskInstanceRowTransformer.collection(r) }`，
//    r = services/TaskService.ts:1873-1882 `listEscalations` 的
//    `alive(TaskInstances.query()...).orderBy('escalated_at','desc') + 具名上限`
//    ⇒ 该族未经 decorateInstance，出网为 Lucid 裸模型 serialize() 全列面）。
//
// 【本 DTO 是「已接线＋已裁列」的真契约，不是描述性投影】
//   键集合＝AppBaseModel.serialize() 出网 43 键（= models/TaskInstances.ts 列声明 = canon `task_instances` 43 字段，顺序一致）
//   **减去三列**：`client_token`（幂等键）／`ai_result`（AI 核验原始 JSON 串）／`verify_history`（核验留痕全量）＝ **40 键**。
//   剔列依据＝三列属内部敏感面；接线证据＝`listEscalations` 全仓唯一调用点即本 controller。
//   消费面＝两端**零调用点**（admin-web／miniprogram 无任何路径取 `task.escalate.list`；
//   VerifyView 那块「升级任务」面板 `escalatedList` 走的是 `task.list`＋`utils/verify-fetch.ts`，与本 action 无关），
//   故既无读点也无「整行回发服务端」的往返；该三列在两端只被 **别的** action 读（`task.detail` 的 verify_history
//   ai_result、以及小程序 `pages/task/index/index.ts:696` 自造的 client_token）⇒ 本处剔列对它们零影响。
//   注：`verify_history` 在 **本 action** 无读点，故可剔；它在 `task.detail` 的出网属另一条契约，禁据此反推本列「全站必留」。
//
// 三条硬约束（base.ts）：
//   1. 纯函数：零 DB 查询、零 HttpContext；本投影无任何派生键，故 ctx 未使用
//   2. 白名单显式声明：40 键逐个手写，无 ...rest 展开（漏列/加列会被
//      tests/transformers_bundle.spec.ts 的键集合断言当场拦下）
//   3. 配套测试：tests/transformers_bundle.spec.ts 断言键集合 == 本契约（含三列缺席的反向断言）
//
//   Lucid 为每个 @column 在实例上定义访问器，故生产路径（模型实例）与测试路径（同 shape
//   ⇒ 入参 `TaskInstanceRow` 仍含被剔三列（那是模型的读取面，不是出网面），只有 `TaskInstanceRowDTO` 是白名单。
import { BaseTransformer, type TransformCtx } from './base.js'
import { toJsonArray } from '../models/AppBaseModel.js'

/** JSON 数组列的读取面：库里是 TEXT（JSON 串），尚未还原 ⇒ `string | 数组 | null` */
type JsonArrayCell = string | Array<unknown> | null

/**
 * `task_instances` 行的读取面（与 models/TaskInstances.ts 列声明同构）。
 * 数组列写成 `string | 数组`、boolean 列写成 `boolean | number`，
 * 以覆盖「模型实例（钩子已归一）」与「裸 SQL/plain mock（未归一）」两种来源。
 */
export type TaskInstanceRow = {
  id: number
  team_id: number
  template_id: number | null
  business_type: string | null
  business_id: number | null
  name: string
  rule_text: string | null
  threshold: number | null
  description: string | null
  assignee_id: number | null
  assignee_ids: JsonArrayCell
  available_at: string | null
  allow_early: boolean | number | null
  early_completed: boolean | number
  early_reason: string | null
  completion_nature: string | null
  due_at: string | null
  status: string
  closed_at: string | null
  closed_by: number | null
  reject_count: number
  notified: boolean | number
  completed_at: string | null
  completed_by: JsonArrayCell
  task_list_id: number | null
  parent_id: number | null
  mode: number
  priority: string
  origin: string
  target: string | null
  role_id: number | null
  checkpoint_photos: JsonArrayCell
  client_token: string | null
  photo_file_id: number | null
  image_url: string | null
  ai_result: string | null
  verify_history: JsonArrayCell
  escalated_at: string | null
  note: string | null
  creator_id: number | null
  deleted_at: string | null
  created_at: string
  updated_at: string
}

/**
 * `task_instances` 行的出网白名单（40 键＝AppBaseModel.serialize() 的 43 键减 `client_token`／`ai_result`／`verify_history`，
 * 余键仍与 serialize() 逐列同构、顺序一致）。
 *
 * 类型口径（不是随手写的，逐条有出处）：
 *   · datetime 列：`@column({ prepare: normalizeDateTime, consume: (v)=>v })`
 *     ⇒ 读侧直通库内东八区裸串 `YYYY-MM-DD HH:mm:ss`（models/TaskInstances.ts:72 等），故是 `string` 而非 Luxon；
 *   · boolean 列（allow_early / early_completed / notified，models/TaskInstances.ts:24）：
 *     AppBaseModel after:find/fetch 钩子把 mysql2 回读的 0/1 cast 成 true/false（AppBaseModel.ts:224-236），
 *     `allow_early` 是三态（null=跟随模板）⇒ 仅在非 null 时归一，禁把 null 变成 false；
 *   · jsonArrayColumns（assignee_ids / completed_by / checkpoint_photos，models/TaskInstances.ts:23）：
 *     serialize() 经 `toJsonArray()` 还原成数组（AppBaseModel.ts:245-257）；
 *     严格说 toJsonArray 在「解析失败或解析结果非数组」时原样返字符串（AppBaseModel.ts:16-25），
 *     实践中这些列的写入侧恒为 JSON 数组串（TaskService.ts:710 `JSON.stringify([])` 等），故取数组形态；
 *   · 第四个数组列 `verify_history` 与字符串列 `ai_result`（canon 标 `object`、wire 实为 JSON 串的那枚形态分叉）
 *     自批L-5 起**不在本出网面**（④），本契约不再描述其形态。
 */
export interface TaskInstanceRowDTO {
  id: number
  team_id: number
  /** canon integer?；模型列声明 number | null（models/TaskInstances.ts:37） */
  template_id: number | null
  business_type: string | null
  business_id: number | null
  name: string
  rule_text: string | null
  threshold: number | null
  description: string | null
  /** 单值责任人，与 assignee_ids 并存 */
  assignee_id: number | null
  /** JSON 数组列：出网为数组（元素为 user_id，实际落库是数字，canon 标 string[]） */
  assignee_ids: Array<number | string> | null
  available_at: string | null
  allow_early: boolean | null
  early_completed: boolean
  early_reason: string | null
  completion_nature: string | null
  due_at: string | null
  status: string
  closed_at: string | null
  closed_by: number | null
  reject_count: number
  notified: boolean
  completed_at: string | null
  /** JSON 数组列：会签已签署人 user_id */
  completed_by: Array<number | string> | null
  task_list_id: number | null
  parent_id: number | null
  mode: number
  priority: string
  origin: string
  target: string | null
  role_id: number | null
  /** JSON 数组列：各点位照片快照（canon array；写入侧既有字符串也有对象，故元素二选一） */
  checkpoint_photos: Array<string | Record<string, unknown>> | null
  photo_file_id: number | null
  image_url: string | null
  escalated_at: string | null
  note: string | null
  creator_id: number | null
  /** 软删标记列；listEscalations 走 alive() ⇒ 出网恒 null，但键在 wire 上存在 */
  deleted_at: string | null
  created_at: string
  updated_at: string
}

/**
 * 出网白名单投影器：40 键逐个显式取值，JSON 数组列按 serialize() 同样经 toJsonArray 还原。
 * 输入既可是 TaskInstances 实例（生产路径），也可是同构 plain object（测试路径）；
 * 入参带 `client_token`／`ai_result`／`verify_history` 三列（模型读取面），本投影**不取它们**。
 */
class _TaskInstanceRowTransformer extends BaseTransformer<TaskInstanceRow, TaskInstanceRowDTO> {
  item(src: TaskInstanceRow, _ctx?: TransformCtx): TaskInstanceRowDTO {
    return {
      id: src.id,
      team_id: src.team_id,
      template_id: src.template_id ?? null,
      business_type: src.business_type ?? null,
      business_id: src.business_id ?? null,
      name: src.name,
      rule_text: src.rule_text ?? null,
      threshold: src.threshold ?? null,
      description: src.description ?? null,
      assignee_id: src.assignee_id ?? null,
      assignee_ids: src.assignee_ids == null ? null : (toJsonArray(src.assignee_ids) as Array<number | string>),
      available_at: src.available_at ?? null,
      allow_early: src.allow_early == null ? null : Boolean(src.allow_early),
      early_completed: Boolean(src.early_completed),
      early_reason: src.early_reason ?? null,
      completion_nature: src.completion_nature ?? null,
      due_at: src.due_at ?? null,
      status: src.status,
      closed_at: src.closed_at ?? null,
      closed_by: src.closed_by ?? null,
      reject_count: src.reject_count,
      notified: Boolean(src.notified),
      completed_at: src.completed_at ?? null,
      completed_by: src.completed_by == null ? null : (toJsonArray(src.completed_by) as Array<number | string>),
      task_list_id: src.task_list_id ?? null,
      parent_id: src.parent_id ?? null,
      mode: src.mode,
      priority: src.priority,
      origin: src.origin,
      target: src.target ?? null,
      role_id: src.role_id ?? null,
      checkpoint_photos: src.checkpoint_photos == null
        ? null
        : (toJsonArray(src.checkpoint_photos) as Array<string | Record<string, unknown>>),
      photo_file_id: src.photo_file_id ?? null,
      image_url: src.image_url ?? null,
      escalated_at: src.escalated_at ?? null,
      note: src.note ?? null,
      creator_id: src.creator_id ?? null,
      deleted_at: src.deleted_at ?? null,
      created_at: src.created_at,
      updated_at: src.updated_at,
    }
  }
}

export const TaskInstanceRowTransformer = new _TaskInstanceRowTransformer()
export type TaskInstanceRowTransformerType = typeof TaskInstanceRowTransformer

/**
 * 【敏感/内部列备忘（批L-5＝ ④「接生产＋剔敏感列同批一起做」落地：本文件已接线，三列已剔）】
 * 以下三列不在 `task.escalate.list` 的出网面（`TaskInstanceRow` 读取面仍含它们，本投影不取）：
 *   · client_token —— 幂等键（models/TaskInstances.ts:157），把客户端重复提交令牌外漏；
 *   · ai_result —— AI 核验原始 JSON 串（含逐点位判定），体积大且属服务端判定证据；
 *   · verify_history —— 核验留痕全量（含操作人 id 与文案），后台审计面。
 * 剔列的消费面证据＝本 action 两端零调用点（无读点、亦无整行回发），且这三列在两端的既有读点全属**别的** action：
 * verify_history → `task.detail`（小程序核验历史卡 pages/task-detail/index.wxml:147、admin
 * components/TaskDetailPanel.vue:222-229）、ai_result → `task.list`（pages/VerifyView.vue:36-39）／
 * 批L-2 已让 `task.list` 家族（`TaskService.decorateInstance`）改走 `TaskInstanceTransformer.item` 白名单；
 * 本族（`task.escalate.*`）走的是本文件这张 40 键白名单。
 * 另：`escalate` 系列出网未经 `decorateInstance / attachFollowers / attachTaskFeed`，与
 * `task.list` 家族（TaskService.ts:885-889）是**两套不同形状**，故本行不能复用
 * `TaskInstanceWireDTO`（后者带 follower_ids/overdue/completed/_creator_name 等派生键，
 * 且把 template_id 写成非空）。
 */
