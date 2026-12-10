// database/factories/team_factory.ts — 店铺 factory
// 文档：docs/方案/-P2-17-测试数据基建方案.md
//
// 【FK 自洽】`teams.created_by` 是人员列（NOT NULL，物理外键 → members.id）。
// definition 先造一行 owner user 供 created_by 取值，使裸 create() 亦 FK-safe；
// lucid 支持异步 definition（factory.d.ts:24 DefineCallback 返回 Promise），且 merge 在
// define 之后应用（factory_builder.js:109-111），故调用方 .merge({ created_by }) 仍可显式覆盖。
// 租户表没有承载老板的单人列——「谁是老板」读成员行，建店后的老板身份行由调用方播种。
import Teams from '../../app/models/Teams.js'
import factory from '@adonisjs/lucid/factories'
import { fakerZH_CN as faker } from '@faker-js/faker'
import { UserFactory } from './user_factory.js'

export const TeamFactory = factory.define(Teams, async (ctx) => {
  const now = new Date().toISOString()
  // 先造 owner user（共享 ctx → 同一事务；create 路径随父提交/回滚）
  const owner = await UserFactory.useCtx(ctx).create()
  return {
    // —— NOT NULL（factory 必须填）——
    name: `${faker.location.city()}店`,
    status: 'active',
    version: 0,
    settings_perf_review_enabled: true, // 缺省＝考核开启；关掉走 .state('perfReviewOff')
    settings_perf_review_min: 1000, // 日业绩最低标准（元）；0＝不考核最低
    settings_perf_review_reward: 3000, // 日业绩奖励标准（元）；0＝不考核奖励
    created_by: owner.id, // 人员列取值域＝members.id；随 owner 保持一致
    // —— nullable ——
    //   「Cannot define region_id on Teams model」）。
    address: faker.location.streetAddress(),
    description: null,
    logo_url: null,
    deleted_at: null,
    remind_log: null,
    sort_order: 0,
    created_at: now,
    updated_at: now,
  }
})
  // —— CUSTOM 业务状态（gen 不覆盖）——
  .state('disabled', (row) => { row.status = 'disabled' })
  // 店级「不参与业绩考核」：整店每晚鹅腿结算跳过、业绩卡不画刻度线
  .state('perfReviewOff', (row) => { row.settings_perf_review_enabled = false })
  .build()
