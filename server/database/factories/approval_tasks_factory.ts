// database/factories/approval_tasks_factory.ts — 统一审批任务 factory（Phase D 新轨道）
//  Phase D：旧 leave/expense/change_request/shift_swap approvals 四表轨道下线后，
//   全部审批任务落统一 approval_tasks。本 factory 为唯一审批任务造数入口，
//   替代被删除的 leave_approvals_factory / expense_approvals_factory /
//   change_request_approvals_factory / shift_swap_approvals_factory。
//
// 【字段对齐】（ApprovalTasks 为自动生成 Model，snake_case —— 勿混用 camelCase）
//   team_id / business_type / business_id / node_seq / node_key / node_name /
//   approver_id / status / comment / review_at / transferred_to / kind
//
// 【节点语义与生产代码对齐】（实测，勿改）：
//   leave   : n1 {node_seq:1, node_key:'manager', node_name:'店长审批'}
//             n2 {node_seq:2, node_key:'supervisor', node_name:'区域负责人审批'}
//             withdraw {node_seq:999, node_key:'withdraw', node_name:'撤销确认', kind:'withdraw'}
//   expense : {node_seq:1, node_key:'finance_owner', node_name:'老板审批'}
//   stock   : {node_seq:1..n, node_key: roleKey(manager|supervisor), node_name:'店长审批'|'区域主管复核'}
//   swap    : {node_seq:1, node_key:'manager', node_name:'店长审批'}
//             {node_seq:2, node_key:'counterparty', node_name:'换班对象确认'}
//             {node_seq:3, node_key:'supervisor', node_name:'区域主管复核'}
//   status / kind 语义：pending/approved/rejected/transferred/done/cancelled/withdrawn/skipped；cc（kind='cc'）
import ApprovalTasks from '../../app/models/ApprovalTasks.js'
import factory from '@adonisjs/lucid/factories'
import { fakerZH_CN as faker } from '@faker-js/faker'
import { DateTime } from 'luxon'

/** 驳回备注池（驳回必填 comment） */
const REJECT_COMMENTS = [
  '发票不清晰，请重新上传',
  '事由不充分，请补充说明',
  '与团队大促排班冲突，暂不批准',
  '月假额度已用完',
  '需补充现场照片',
]

export const ApprovalTasksFactory = factory.define(ApprovalTasks, () => {
  return {
    // —— NOT NULL（factory 必须填）——
    team_id: 0,                 // 占位；由 seeder/测试 merge 注入（NOT NULL + FK→teams.id）
    business_type: 'leave' as const,
    business_id: 0,              // 占位；seeder merge 注入（leaves/expenses/change_requests/shift_swaps.id）
    // —— 节点（默认 n1 店长节点，对齐生产）——
    node_seq: 1,
    node_key: 'manager',
    node_name: '店长审批',
    // —— nullable ——
    approver_id: null,           // 由 seeder merge 注入
    status: 'pending',
    comment: null,
    review_at: null,
    transferred_to: null,
    kind: null,                 // 'approval' / 'withdraw' / 'cc'
    reminded_at: null,
    // —— NOT NULL with default ——
    remind_count: 0,
  }
})
  // —— CUSTOM 业务状态（gen 不覆盖）——
  .state('pending', (row) => {
    row.status = 'pending'
    row.comment = null
    row.review_at = null
    row.transferred_to = null
  })
  .state('approved', (row) => {
    const at = DateTime.now()
    row.status = 'approved'
    row.comment = null
    row.review_at = at.toISO()
  })
  .state('rejected', (row) => {
    const at = DateTime.now()
    row.status = 'rejected'
    row.comment = faker.helpers.arrayElement(REJECT_COMMENTS)   // 驳回必填备注
    row.review_at = at.toISO()
  })
  .state('transferred', (row) => {
    const at = DateTime.now()
    row.status = 'transferred'
    row.transferred_to = 0     // 占位；由 seeder merge 注入（转交目标审批人 users.id）
    row.review_at = at.toISO()
  })
  .state('withdrawn', (row) => {
    const at = DateTime.now()
    row.status = 'withdrawn'
    row.review_at = at.toISO()
  })
  .state('skipped', (row) => {
    row.status = 'skipped'
  })
  .state('cc', (row) => {
    row.status = 'cc'
    row.kind = 'cc'
  })
  // —— 业务域便捷节点（对齐生产 node_seq/node_key）——
  .state('leave', (row) => {
    row.business_type = 'leave'
    row.node_seq = 1
    row.node_key = 'manager'
    row.node_name = '店长审批'
  })
  .state('leaveN2', (row) => {
    row.business_type = 'leave'
    row.node_seq = 2
    row.node_key = 'supervisor'
    row.node_name = '区域负责人审批'
  })
  .state('leaveWithdraw', (row) => {
    row.business_type = 'leave'
    row.node_seq = 999
    row.node_key = 'withdraw'
    row.node_name = '撤销确认'
    row.kind = 'withdraw'
  })
  .state('expense', (row) => {
    row.business_type = 'expense'
    row.node_seq = 1
    row.node_key = 'finance_owner'
    row.node_name = '老板审批'
  })
  .state('stock', (row) => {
    row.business_type = 'stock'
    row.node_seq = 1
    row.node_key = 'manager'
    row.node_name = '店长审批'
  })
  .state('stockSupervisor', (row) => {
    row.business_type = 'stock'
    row.node_seq = 2
    row.node_key = 'supervisor'
    row.node_name = '区域主管复核'
  })
  .state('swap', (row) => {
    row.business_type = 'swap'
    row.node_seq = 1
    row.node_key = 'manager'
    row.node_name = '店长审批'
  })
  .state('swapCounterparty', (row) => {
    row.business_type = 'swap'
    row.node_seq = 2
    row.node_key = 'counterparty'
    row.node_name = '换班对象确认'
  })
  .state('swapSupervisor', (row) => {
    row.business_type = 'swap'
    row.node_seq = 3
    row.node_key = 'supervisor'
    row.node_name = '区域主管复核'
  })
  .build()