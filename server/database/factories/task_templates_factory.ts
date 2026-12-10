// database/factories/task_templates_factory.ts — 任务模板 factory
// 文档：docs/方案/-测试数据全量重构方案.md
// NOT NULL：team_id / name / type
//
// 【占位策略：看物理外键，不看 nullable（团队裁决 ）】
//   NOT NULL 且 seeder 必 merge → 0 占位（本文件只有 team_id 属于此类）。
//   nullable → 一律 null：0 在 SQL 里是真实整数，会被 `WHERE x = 0` 命中，
//     与「无」的语义不符（LocationsController:63-67 把入参 0 翻译成 whereNull，
//     说明存储层真值从来是 NULL，0 只是协议层语义）。
//   本文件物理外键：role_id / team_id / task_list_id；created_by 无物理外键，同为 nullable → null。
//
// 【team_id = 0 / null 的两种含义，勿混淆/勿「修」】
//   普通单店模板：0 = 占位，由 seeder merge 注入真实 team_id。
//   scope='global' 全局模板：team_id 列 NOT NULL 时落 0（与 team-service.ensurePresetInspectionTemplates 同口径）；
//      canon team_id 为 nullable，系统模板（is_system=true）落 null。
import TaskTemplates from '../../app/models/TaskTemplates.js'
import factory from '@adonisjs/lucid/factories'
import { fakerZH_CN as faker } from '@faker-js/faker'

/**
 * 会签 / 或签（canon.d/data.enums.yaml `task_instance_mode`）。
 * 物理列是 integer、模型声明 `mode: number | null`，故直接写数字字面量：
 * canon YAML 里枚举值写作 "1"/"2" 只是元数据描述形态，不影响落库；
 * TaskService 的 `Number(data.mode) === 1 ? 1 : 2` / `Number(inst.mode) === 1` 对数字输入同样成立。
 */
const MODE_COUNTERSIGN = 1 // 会签：全部负责人签署才完成
const MODE_OR_SIGN = 2 // 或签：任一负责人完成即完成

export const TaskTemplatesFactory = factory.define(TaskTemplates, () => {
  const now = new Date().toISOString()
  return {
    // —— NOT NULL（factory 必须填；team_id 有物理 FK，seeder 必 merge 真实值）——
    team_id: 0,      // 0 占位；由 seeder merge 注入（scope=global 旧口径同落 0；系统模板见 .state('system') 落 null）
    code: null,       // 系统模板定位键（普通模板 null）
    is_system: false, // 系统模板标记（防删防改名）
    allow_early: false, // 模板默认是否允许提前完成（需求 4C）
    name: `${faker.helpers.arrayElement(['收银台巡查', '店铺门口巡查', '货架巡查', '闭店检查', '设备点检', '卫生巡检', '货品盘点'])}-${faker.number.int({ min: 100, max: 999 })}`,
    type: 'simple',   // task_template_type：inspection（核验型）/ simple（简单）
    // —— nullable（一律 null，勿用 0 占位；由 seeder merge 注入真实值）——
    cycle_type: 'daily',                 // task_template_cycle_type：daily / weekly / monthly
    cycle_days: JSON.stringify([]),      // weekly 存 1-7，monthly 存 1-31；daily 为空数组
    due_time: '18:00',                   // HH:mm
    assignee_ids: JSON.stringify([]),    // target=fixed 时的 user_id 列表；空数组=未指派（target=team 亦为空，运行时按排班解析）
    target: 'fixed',                     // task_template_target：role / team / fixed
    role_id: null,
    scope: 'store',                      // task_template_scope：global（对所有店）/ team（单店）
    // 模板不再承载核验配置；核验改由挂载 task_complete 表单表达（form_mounts + form_schemas）。
    deadline_hours: 4,                   // R-SCHD-12：超时小时数（默认 4）
    advance_days: 0,                     // R-SCHD-13：提前创建天数（默认 0；weekly 周一 + 3 → 周五生成）
    remark: null,
    enabled: true,
    task_list_id: null,
    mode: MODE_OR_SIGN,                  // 1=会签 / 2=或签
    priority: 'P2',                      // priority_level：P0-P3
    origin: 'template',                  // task_template_origin
    created_by: null,                    // 无物理外键，nullable → null（勿填 0）
    created_at: now,
    updated_at: now,
    description: null,
  }
})
  .state('daily', (row) => {
    row.cycle_type = 'daily'
    row.cycle_days = JSON.stringify([])
  })
  .state('weekly', (row) => {
    row.cycle_type = 'weekly'
    row.cycle_days = JSON.stringify([1, 3, 5]) // 周一 / 周三 / 周五
  })
  .state('monthly', (row) => {
    row.cycle_type = 'monthly'
    row.cycle_days = JSON.stringify([1, 15]) // 每月 1 号 / 15 号
  })
  .state('global', (row) => {
    row.scope = 'global'
    row.team_id = 0 // team_id NOT NULL：全局模板落 0 占位（同 team-service.ensurePresetInspectionTemplates）
  })
  .state('system', (row) => {
    // 系统模板（D1）：is_system=true + scope=global + team_id null（canon 已改 nullable）
    row.is_system = true
    row.scope = 'global'
    row.team_id = null
    row.enabled = false // 躲 task_gen cron（punch_gen/countersign 自行生成，不走任务 cron）
    row.origin = 'template'
  })
  .state('disabled', (row) => {
    row.enabled = false
  })
  .state('countersign', (row) => {
    row.mode = MODE_COUNTERSIGN // 会签：全部负责人签署才完成
  })
  .state('orSign', (row) => {
    row.mode = MODE_OR_SIGN // 或签：任一负责人完成即完成
  })
  .build()
