// database/factories/global_config_factory.ts — 全局配置 factory
// 文档：docs/方案/-测试数据全量重构方案.md
// NOT NULL：无（全列可空）
//
// key 为业务键（唯一索引语义）；value 为 text 列，统一存 JSON 串。
// ⚠️ 全代码库**唯一真实消费的 key 是 `finance_approver_openid`**
//   （ExpensesController.ts:20 定义常量、:55 查询）——报销单提交时以此定位财务审批人，
//   查不到再回退 process.env.FINANCE_APPROVER_OPENID，最后回退 teams.owner_id（:50-63）。
//   value 存的是**财务审批人的 openid 字符串**（非整数 id，也非对象）。
//   造随机的 `cfg_xxx` key 无任何消费方，等于噪声数据。
import GlobalConfig from '../../app/models/GlobalConfig.js'
import factory from '@adonisjs/lucid/factories'
import { fakerZH_CN as faker } from '@faker-js/faker'

/** 东八区裸串 YYYY-MM-DD HH:mm:ss（对齐 normalizeDateTime 落库形态） */
const east8 = (offsetMs = 0): string =>
  new Date(Date.now() + offsetMs + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')

/** 微信 openid 形态（28 位左右字母数字，以 o 开头） */
const genOpenid = (): string => `o${faker.string.alphanumeric(27)}`

export const GlobalConfigFactory = factory.define(GlobalConfig, () => {
  return {
    // —— 业务列 ——
    key: 'finance_approver_openid',
    // value 落库为 JSON 串，内容 = 财务审批人 openid 字符串
    value: JSON.stringify(genOpenid()),
    // —— 更新人（nullable：按全队裁决填 null，由 seeder merge 注入真实 ID）——
    updated_by: null,  // nullable；由 seeder merge 注入
    // —— nullable ——
    updated_at: east8(),
  }
})
  // —— CUSTOM 业务状态（gen 不覆盖）——
  .state('financeApprover', (row) => {
    row.key = 'finance_approver_openid'
    row.value = JSON.stringify(genOpenid())
  })
  .state('unconfigured', (row) => {
    // 未配置态：ExpensesController 检测到含 'REPLACE_WITH' 即视为未配置而回退 owner（:56）
    row.key = 'finance_approver_openid'
    row.value = JSON.stringify('REPLACE_WITH_FINANCE_OPENID')
  })
  .build()
