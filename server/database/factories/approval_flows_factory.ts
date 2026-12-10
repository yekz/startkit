// database/factories/approval_flows_factory.ts — 审批流程模板 factory
// 文档：docs/方案/-P2-17-测试数据基建方案.md
// 单一事实源 = canon.d/data.collections.yaml 的 `approval_flows` 集合定义。
import ApprovalFlows from '../../app/models/ApprovalFlows.js'
import factory from '@adonisjs/lucid/factories'

export const ApprovalFlowsFactory = factory.define(ApprovalFlows, () => {
  return {
    // —— NOT NULL（factory 必须填）——
    business_type: 'leave' as const,
    name: '默认请假审批流程',
    version: 1,
    is_active: true,
    definition: '{"nodes":[{"seq":1,"key":"manager","name":"店长审批"}],"policies":{},"rules":{}}',
    // —— nullable ——
    team_id: null,          // null = 全局模板；非 null = 店级自定义覆盖
    created_by: null,
    updated_by: null,
  }
})
  .state('leave', (row) => {
    row.business_type = 'leave'
    row.name = '默认请假审批流程'
    row.definition = '{"nodes":[{"seq":1,"key":"manager","name":"店长审批"},{"seq":2,"key":"supervisor","name":"区域负责人审批"}],"policies":{"short_seq":1,"long_seq":2},"rules":{}}'
  })
  .state('expense', (row) => {
    row.business_type = 'expense'
    row.name = '默认报销审批流程'
    row.definition = '{"nodes":[{"seq":1,"key":"finance_owner","name":"老板审批"}],"policies":{},"rules":{}}'
  })
  .state('stock', (row) => {
    row.business_type = 'stock'
    row.name = '默认库存变更审批流程'
    row.definition = '{"nodes":[{"seq":1,"key":"manager","name":"店长审批"},{"seq":2,"key":"supervisor","name":"区域主管复核"}],"policies":{"high_risk_seq":2,"normal_seq":1},"rules":{}}'
  })
  .state('swap', (row) => {
    row.business_type = 'swap'
    row.name = '默认换班审批流程'
    row.definition = '{"nodes":[{"seq":1,"key":"manager","name":"店长审批"},{"seq":2,"key":"counterparty","name":"换班对象确认"},{"seq":3,"key":"supervisor","name":"区域主管复核"}],"policies":{},"rules":{}}'
  })
  .state('inactive', (row) => {
    row.is_active = false
  })
  .state('teamScoped', (row) => {
    row.team_id = 0
  })
  .build()
