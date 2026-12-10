// database/factories/task_instances_factory.ts — 任务实例 factory
// 文档：docs/方案/-测试数据全量重构方案.md
// NOT NULL：team_id / template_id / name / status
//
// 【占位策略：看物理外键，不看 nullable（团队裁决 ）】
//   NOT NULL 且 seeder 必 merge → 0 占位（本文件 team_id / template_id 属于此类）。
//   nullable → 一律 null：0 在 SQL 里是真实整数，会被 `WHERE x = 0` 命中，
//     与「无」的语义不符（LocationsController:63-67 把入参 0 翻译成 whereNull，
//     说明存储层真值从来是 NULL，0 只是协议层语义）。
//   本文件物理外键：role_id / team_id / task_list_id / template_id / creator_id；
//   parent_id 与 assignee_id 无物理外键，同为 nullable → null。
import TaskInstances from '../../app/models/TaskInstances.js'
import factory from '@adonisjs/lucid/factories'
import { fakerZH_CN as faker } from '@faker-js/faker'

/**
 * 会签 / 或签（canon.d/data.enums.yaml `task_instance_mode`）。
 * 物理列是 integer、模型声明 `mode: number | null`，故直接写数字字面量：
 * canon YAML 里枚举值写作 "1"/"2" 只是元数据描述形态，不影响落库；
 * TaskService 的 `Number(inst.mode) === 1` 对数字输入同样成立。
 */
const MODE_COUNTERSIGN = 1 // 会签：全部负责人签署才完成
const MODE_OR_SIGN = 2 // 或签：任一负责人完成即完成

/** 相对当前时间的小时偏移（正=未来 / 负=过去），datetime 列统一 ISO 字符串 */
function hoursFromNow(h: number): string {
  return new Date(Date.now() + h * 3600 * 1000).toISOString()
}

export const TaskInstancesFactory = factory.define(TaskInstances, () => {
  const now = new Date().toISOString()
  return {
    // —— NOT NULL（factory 必须填；team_id / template_id 有物理 FK，seeder 必 merge 真实值）——
    team_id: 0,      // 0 占位；由 seeder merge 注入
    template_id: 0,   // 0 占位；由 seeder merge 注入
    name: `${faker.helpers.arrayElement(['收银台巡查', '店铺门口巡查', '货架巡查', '闭店检查', '设备点检', '卫生巡检', '货品盘点'])}-${faker.number.int({ min: 100, max: 999 })}`,
    status: 'pending', // task_instance_status：pending / submitted / verified / rejected / escalated
    rule_text: null,                   // 实例快照列（历史归档只读展示）；模板侧该列已于  退役
    threshold: 80,                     // 模板快照
    description: `faker.string.alphanumeric(6)`,
    assignee_id: null,                 // 兼容字段（权威字段是 assignee_ids）；无物理 FK
    assignee_ids: JSON.stringify([]),  // 负责人 user_id 列表
    due_at: hoursFromNow(4),           // 4 小时后到期（默认 deadline_hours=4）
    available_at: null,                // 最早可完成时刻（；null=不限，punch 类由排班算出）
    allow_early: null,                 // 是否允许提前完成（null=跟随模板）
    early_completed: false,            // 本次完成是否提前（需求 4C）
    early_reason: null,                // 提前完成原因
    reject_count: 0,                   // 计数器而非 ID：0 =「0 次驳回」的合法业务值，勿按 nullable 规则改成 null
    notified: false,
    completed_at: null,
    completed_by: JSON.stringify([]),  // 会签已签署人 user_id 列表
    task_list_id: null,
    parent_id: null,                   // 自引用：根任务为 null（方案 4.3 先建父后建子），子任务由 seeder merge 注入父 id
    mode: MODE_OR_SIGN,                // 1=会签 / 2=或签
    priority: 'P2',                    // priority_level：P0-P3
    origin: 'template',                // task_instance_origin：manual / template
    target: 'fixed',                   // 分配目标快照（继承模板）
    role_id: null,
    checkpoint_photos: JSON.stringify([]), // [{key, file_id}]
    client_token: null,                // 幂等键
    photo_file_id: null,
    image_url: `faker.string.alphanumeric(6)`,
    ai_result: null,                   // 未提交无核验结果；见 .state('submitted')
    verify_history: JSON.stringify([]),
    escalated_at: null,
    note: null,
    creator_id: null,
    deleted_at: null,
    created_at: now,
    updated_at: now,
  }
})
  // —— CUSTOM 业务状态（gen 不覆盖；state 只填"业务自洽的默认值"，merge 显式传的字段优先级更高）——
  // 设计原则：state 里不硬写 new Date() / JSON.stringify([0]) 这种"无业务语义的占位"，
  // 而是尽量依赖 row 里已有的 due_at / assignee_id 计算——让单个 state 产出的实例也自洽；
  // merge 显式传 completed_at / completed_by 时自然覆盖（Lucid factory pipeline: state → merge → create）
  .state('pending', (row) => {
    row.status = 'pending'
    row.reject_count = 0
    row.notified = false
    row.completed_at = null
    row.completed_by = JSON.stringify([])
    row.escalated_at = null
    row.due_at = row.due_at ?? hoursFromNow(4)
  })
  .state('submitted', (row) => {
    row.status = 'submitted'
    row.completed_at = null
    row.completed_by = JSON.stringify([])
    row.escalated_at = null
    row.ai_result = JSON.stringify({ pass: null, reason: '待核验' })
    row.verify_history = JSON.stringify([{
      at: new Date().toISOString(),
      by: 0,
      action: 'submit',
      note: '提交待核验',
    }])
  })
  .state('verified', (row) => {
    row.status = 'verified'
    // 自洽：completed_at = max(due_at, now) + 随机 0~2h（默认"到点后完成"，避免所有实例同一秒）
    const dueMs = new Date((row.due_at as string) || hoursFromNow(4)).getTime()
    const baseMs = Math.max(dueMs, Date.now())
    const completeMs = baseMs + Math.floor(Math.random() * 7200_000)
    row.completed_at = new Date(completeMs).toISOString()
    // 自洽：completed_by 取 row.assignee_id（有则写 [真实 assignee]，无则留 [] 表示单实例不完整，
    //       让测试/seed merge 覆盖；但至少不硬写占位 [0]）
    const actorId = Number(row.assignee_id) || null
    row.completed_by = actorId ? JSON.stringify([actorId]) : JSON.stringify([])
    row.escalated_at = null
    row.verify_history = JSON.stringify([{
      at: row.completed_at,
      by: actorId ?? 0,
      action: 'verify',
      note: 'AI/人工核验通过',
    }])
    row.ai_result = JSON.stringify({ pass: true, reason: '核验通过' })
  })
  .state('rejected', (row) => {
    const actorId = Number(row.assignee_id) || null
    row.status = 'rejected'
    row.reject_count = Math.max(row.reject_count ?? 0, 1 + Math.floor(Math.random() * 2)) // 1~2 次驳回
    row.completed_at = null
    row.completed_by = JSON.stringify([])
    row.escalated_at = null
    const dueMs = new Date((row.due_at as string) || hoursFromNow(4)).getTime()
    const records = []
    for (let k = 0; k < row.reject_count; k++) {
      records.push({
        at: new Date(dueMs + (k + 1) * 3600_000).toISOString(),
        by: actorId ?? 0,
        action: 'reject',
        note: '核验不通过（照片模糊/规格不符）',
      })
    }
    row.verify_history = JSON.stringify(records)
    row.ai_result = JSON.stringify({ pass: false, reason: '核验不通过，请重新提交' })
  })
  .state('escalated', (row) => {
    // R-SCHD-12：reject_count >= 3（MAX_REJECT）或 due_at + 4h 超时 → escalated，且 escalated_at > due_at
    const actorId = Number(row.assignee_id) || null
    row.status = 'escalated'
    row.reject_count = Math.max(row.reject_count ?? 0, 3)
    const dueMs = new Date((row.due_at as string) || hoursFromNow(4)).getTime()
    // due_at - 4~6h（让 escalated_at > due_at，且 reject 发生在 due_at 之前）
    row.due_at = hoursFromNow(-5)
    const records = []
    for (let k = 0; k < 3; k++) {
      records.push({
        at: new Date(dueMs + (k + 1) * 3600_000).toISOString(),
        by: actorId ?? 0,
        action: 'reject',
        note: `第${k + 1}次核验不通过`,
      })
    }
    const escalatedAtMs = dueMs + 5 * 3600_000 // 晚于 due_at（且已超 4h deadline_hours）
    row.escalated_at = new Date(escalatedAtMs).toISOString()
    records.push({ at: row.escalated_at, by: 0, action: 'escalated', note: '连续 3 次不通过/超时 → 升级' })
    row.completed_at = null
    row.verify_history = JSON.stringify(records)
    row.ai_result = JSON.stringify({ pass: false, reason: '连续核验不通过，已升级' })
  })
  .state('manual', (row) => {
    row.origin = 'manual'
    row.template_id = 0  // NOT NULL，手动创建时也应有来源（seeder merge 注入真实模板 id）
  })
  .state('countersign', (row) => {
    row.mode = MODE_COUNTERSIGN // 会签：全部负责人签署才完成
  })
  .state('orSign', (row) => {
    row.mode = MODE_OR_SIGN // 或签：任一负责人完成即完成
  })
  .state('deleted', (row) => {
    row.deleted_at = new Date().toISOString()
  })
  .build()
