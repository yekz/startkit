// database/factories/task_lists_factory.ts — 任务清单 factory
// 文档：docs/方案/-测试数据全量重构方案.md
// NOT NULL：team_id / scope / name / created_by
//
// 【占位策略：看物理外键，不看 nullable（团队裁决 ）】
//   本文件只有 team_id / created_by 是 NOT NULL → 0 占位，seeder 必 merge 真实值。
//   其余 nullable 列一律 null（0 在 SQL 里是真实整数，会被 `WHERE x = 0` 命中，与「无」语义不符）。
import TaskLists from '../../app/models/TaskLists.js'
import factory from '@adonisjs/lucid/factories'
import { fakerZH_CN as faker } from '@faker-js/faker'

export const TaskListsFactory = factory.define(TaskLists, () => {
  const now = new Date().toISOString()
  return {
    // —— NOT NULL（factory 必须填；team_id 有物理 FK，seeder 必 merge 真实值）——
    team_id: 0,        // 0 占位；由 seeder merge 注入
    scope: 'store',     // NOT NULL 枚举 task_list_scope（global=对所有店生效，用 global state）
    name: `${faker.helpers.arrayElement(['日常运营', '开店检查', '闭店检查', '卫生巡检', '陈列维护', '设备点检'])}清单-${faker.number.int({ min: 100, max: 999 })}`,
    created_by: 0,      // 0 占位；由 seeder merge 注入（NOT NULL，无物理外键）
    // —— nullable（一律 null，勿用 0 占位）——
    icon: 'list-checks',   // lucide 风格短名（默认图标；需要多样性时 merge 覆盖）
    // object[]：{user_id, role: owner/editor/viewer}，创建人强制 owner。
    // 空数组不写占位 0（0 是悬空 user_id）；若需清单对成员可见，seeder 必须 merge 真实 members：
    // 否则 TaskService:337 listRole() 返回 null → 非管理员在 listLists 里看不到该清单（:327）。
    members: JSON.stringify([]),
    // object[]：{key, type: single_select/multi_select/member/datetime/number/text, options?}
    custom_fields: JSON.stringify([]),
    deleted_at: null,
    created_at: now,
    updated_at: now,
  }
})
  // —— CUSTOM 业务状态（gen 不覆盖）——
  .state('deleted', (row) => {
    row.deleted_at = new Date().toISOString()
  })
  .state('global', (row) => {
    // 全局清单：对所有店可见可挑，team_id 为空（scope=global 与 team_id 空是同一条语义的两面）
    row.scope = 'global'
    row.team_id = null
  })
  .state('withCustomFields', (row) => {
    row.custom_fields = JSON.stringify([
      { key: 'check_result', type: 'single_select', options: ['合格', '不合格', '待整改'] },
      { key: 'remark', type: 'text' },
    ])
  })
  .build()
